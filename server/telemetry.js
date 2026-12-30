'use strict'

const { randomUUID } = require('node:crypto')
const { promisify } = require('node:util')
const gzip = promisify(require('node:zlib').gzip)

const FLUSH_MS = 5_000
const MIN_INTERVAL_MS = 1_000
const MAX_SAMPLES = 400
const MAX_PENDING = 20_000
const MAX_AGE_MS = 60_000
const DAY_MS = 24 * 60 * 60 * 1000
const DAILY_BYTES = 30 * 1024 * 1024
const PUSH_TIMEOUT_MS = 10_000

const SHARED_NUMBERS = ['kbps', 'fps', 'width', 'height', 'rtt', 'lossPct', 'nack', 'pli']

const KINDS = {
  send: {
    label: 'envio',
    numbers: [
      ...SHARED_NUMBERS,
      'fir',
      'targetKbps',
      'availableKbps',
      'qp',
      'encodeMs',
      'sendDelayMs',
      'captureFps',
      'maxBitrateKbps',
      'maxFramerate',
      'scale',
      'sourceWidth',
      'sourceHeight',
    ],
    words: ['limiter', 'encoder', 'codec', 'route'],
    flags: ['hardware'],
  },
  receive: {
    label: 'recepcao',
    numbers: [
      ...SHARED_NUMBERS,
      'jitterMs',
      'audioKbps',
      'audioJitterMs',
      'droppedFrames',
      'freezes',
      'freezeMs',
      'jitterBufferMs',
    ],
    words: ['decoder', 'route'],
    flags: [],
  },
}

const word = (value) =>
  typeof value === 'string'
    ? value
        .replace(/[^\p{L}\p{N} .,:()/_→+-]/gu, '')
        .trim()
        .slice(0, 48)
    : ''

const freshTelemetry = () => ({ id: randomUUID().slice(0, 13), peers: new Set() })

function cleanSample(sample, allowedPeers) {
  if (!sample || typeof sample !== 'object') return null
  const kind = Object.hasOwn(KINDS, sample.kind) ? KINDS[sample.kind] : null
  if (!kind || !allowedPeers.has(sample.peer)) return null
  const fields = { outro: sample.peer, papel: sample.role === 'camera' ? 'camera' : 'tela' }
  for (const name of kind.numbers) {
    const value = sample[name]
    if (typeof value === 'number' && Number.isFinite(value)) fields[name] = Math.round(value * 100) / 100
  }
  for (const name of kind.words) {
    const value = word(sample[name])
    if (value) fields[name] = value
  }
  for (const name of kind.flags) {
    if (typeof sample[name] === 'boolean') fields[name] = sample[name]
  }
  return { label: kind.label, fields }
}

function createTelemetry({
  url,
  user,
  token,
  fetch: request = globalThis.fetch,
  now = Date.now,
  flushMs = FLUSH_MS,
  dailyBytes = DAILY_BYTES,
}) {
  const endpoint = new URL('/loki/api/v1/push', url).href
  const authorization = `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`
  let pending = []
  let flushing = null
  let day = 0
  let used = 0
  let lastProblem = ''

  function report(problem) {
    if (problem === lastProblem) return
    lastProblem = problem
    if (problem) console.error('Falha ao enviar medidas:', problem)
  }

  function accept(ws, room, message) {
    if (!room.telemetry?.peers.has(ws.id) || !Array.isArray(message.samples)) return 0
    const at = now()
    if (at - (ws.telemetryAt ?? 0) < MIN_INTERVAL_MS) return 0
    ws.telemetryAt = at

    const sentAt = Number(message.sentAt)
    const base = {
      sala: room.telemetry.id,
      pessoa: ws.id,
      versao: word(message.version),
      app: message.desktop === true ? 'desktop' : 'navegador',
      qualidade: word(message.quality),
      captura: message.native === true ? 'nativa' : 'chromium',
    }
    let accepted = 0
    for (const sample of message.samples.slice(0, MAX_SAMPLES)) {
      if (pending.length >= MAX_PENDING) break
      const clean = cleanSample(sample, room.telemetry.peers)
      if (!clean) continue
      const age = sentAt - Number(sample.at)
      const time = Math.round(at - Math.min(MAX_AGE_MS, Math.max(0, Number.isFinite(age) ? age : 0)))
      pending.push({ label: clean.label, time, line: JSON.stringify({ ...base, ...clean.fields }) })
      accepted += 1
    }
    return accepted
  }

  async function push(batch) {
    const streams = new Map()
    for (const entry of batch) {
      const values = streams.get(entry.label) ?? []
      values.push([`${entry.time}000000`, entry.line])
      streams.set(entry.label, values)
    }
    const body = await gzip(
      JSON.stringify({
        streams: [...streams].map(([tipo, values]) => ({ stream: { app: 'sinal', tipo }, values })),
      }),
    )

    const today = Math.floor(now() / DAY_MS)
    if (today !== day) {
      day = today
      used = 0
    }
    if (used + body.length > dailyBytes) {
      report('limite diário atingido')
      return
    }
    used += body.length

    try {
      const response = await request(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-encoding': 'gzip', authorization },
        body,
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
      })
      await response.body?.cancel()
      if (response.ok) {
        report('')
        return
      }
      report(`resposta ${response.status}`)
      if (response.status !== 429 && response.status < 500) return
    } catch (err) {
      report(err.name === 'TimeoutError' ? 'tempo esgotado' : 'sem conexão')
    }
    pending = [...batch, ...pending].slice(-MAX_PENDING)
  }

  function flush() {
    if (flushing) return flushing
    if (!pending.length) return Promise.resolve()
    const batch = pending
    pending = []
    flushing = push(batch).finally(() => {
      flushing = null
    })
    return flushing
  }

  const timer = setInterval(() => void flush(), flushMs)
  timer.unref?.()

  return {
    accept,
    flush,
    close: async () => {
      clearInterval(timer)
      await flushing
      await flush()
    },
  }
}

function telemetryFromEnv(env = process.env) {
  const url = env.GRAFANA_LOKI_URL
  const user = env.GRAFANA_LOKI_USER
  const token = env.GRAFANA_LOKI_TOKEN
  if (!url || !user || !token) return null
  try {
    if (new URL(url).protocol !== 'https:') throw new Error()
    return createTelemetry({ url, user, token })
  } catch {
    console.error('GRAFANA_LOKI_URL inválida: medidas desligadas.')
    return null
  }
}

module.exports = { createTelemetry, freshTelemetry, telemetryFromEnv }
