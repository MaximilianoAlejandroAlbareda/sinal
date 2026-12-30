import { afterEach, describe, expect, it } from 'bun:test'
import { gunzipSync } from 'node:zlib'
import WebSocket from 'ws'
import { rooms, startServer } from '../server/signaling.js'
import { createTelemetry, freshTelemetry, telemetryFromEnv } from '../server/telemetry.js'
import { createTelemetryBuffer, TELEMETRY_MAX_SAMPLES } from '../src/lib/telemetry'
import type { PeerStat, ViewerStat } from '../src/lib/useRoom'

const closers: (() => unknown)[] = []

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
})

function collector(options: Record<string, unknown> = {}, statuses: number[] = []) {
  const requests: { url: string; headers: Record<string, string>; body: any; raw: string }[] = []
  const telemetry = createTelemetry({
    url: 'https://logs.exemplo.net',
    user: '42',
    token: 'segredo',
    flushMs: 60_000,
    fetch: async (url: string, init: any) => {
      const raw = gunzipSync(init.body).toString()
      requests.push({ url, headers: init.headers, body: JSON.parse(raw), raw })
      return new Response(null, { status: statuses.shift() ?? 204 })
    },
    ...options,
  } as any)
  closers.push(() => telemetry.close())
  return { telemetry, requests }
}

function roomWith(...ids: string[]) {
  const telemetry = freshTelemetry()
  for (const id of ids) telemetry.peers.add(id)
  return { code: 'SECRETA', telemetry }
}

const received = (extra: Record<string, unknown> = {}) => ({
  kind: 'receive',
  at: 1_000,
  peer: 'p1',
  role: 'screen',
  fps: 58,
  freezes: 1,
  ...extra,
})

describe('medidas no servidor', () => {
  it('envia para o Loki com o horário do servidor e sem o código da sala', async () => {
    const { telemetry, requests } = collector({ now: () => 900_000 })
    const room = roomWith('p1', 'p2')
    telemetry.accept({ id: 'p2' }, room, { sentAt: 4_000, version: '0.14.0', samples: [received()] })
    await telemetry.flush()

    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe('https://logs.exemplo.net/loki/api/v1/push')
    expect(requests[0].headers.authorization).toBe(`Basic ${btoa('42:segredo')}`)
    const [stream] = requests[0].body.streams
    expect(stream.stream).toEqual({ app: 'sinal', tipo: 'recepcao' })
    expect(stream.values[0][0]).toBe('897000000000')
    expect(JSON.parse(stream.values[0][1])).toMatchObject({
      sala: room.telemetry.id,
      pessoa: 'p2',
      outro: 'p1',
      papel: 'tela',
      fps: 58,
      freezes: 1,
    })
    expect(requests[0].raw).not.toContain('SECRETA')
  })

  it('descarta campos fora da lista', async () => {
    const { telemetry, requests } = collector()
    telemetry.accept({ id: 'p2' }, roomWith('p1', 'p2'), {
      sentAt: 1_000,
      name: 'Ana',
      samples: [
        received({ name: 'Ana', label: 'Janela privada', fps: 'Ana', decoder: 'x'.repeat(90) }),
        { kind: 'constructor', peer: 'p1' },
        null,
      ],
    })
    await telemetry.flush()
    expect(requests[0].raw).not.toContain('Ana')
    expect(requests[0].raw).not.toContain('Janela')
    expect(requests[0].body.streams[0].values).toHaveLength(1)
    expect(JSON.parse(requests[0].body.streams[0].values[0][1]).decoder).toHaveLength(48)
  })

  it('não guarda medida de quem desligou nem sobre quem desligou', () => {
    const { telemetry } = collector()
    const message = { sentAt: 1_000, samples: [received()] }
    expect(telemetry.accept({ id: 'p2' }, roomWith('p1'), message)).toBe(0)
    expect(telemetry.accept({ id: 'p2' }, roomWith('p2'), message)).toBe(0)
    expect(telemetry.accept({ id: 'p2' }, roomWith('p1', 'p2'), message)).toBe(1)
  })

  it('segura quem manda rápido demais', () => {
    const { telemetry } = collector()
    const ws = { id: 'p2' }
    const room = roomWith('p1', 'p2')
    const message = { sentAt: 1_000, samples: Array.from({ length: 900 }, () => received()) }
    expect(telemetry.accept(ws, room, message)).toBe(400)
    expect(telemetry.accept(ws, room, message)).toBe(0)
  })

  it('tenta de novo depois de erro do Grafana e desiste quando o pedido é recusado', async () => {
    const { telemetry, requests } = collector({}, [503, 204, 400])
    const room = roomWith('p1', 'p2')
    telemetry.accept({ id: 'p2' }, room, { sentAt: 1_000, samples: [received()] })
    await telemetry.flush()
    await telemetry.flush()
    await telemetry.flush()
    expect(requests).toHaveLength(2)
    telemetry.accept({ id: 'p2' }, room, { sentAt: 1_000, samples: [received()] })
    await telemetry.flush()
    await telemetry.flush()
    expect(requests).toHaveLength(3)
  })

  it('para no limite diário', async () => {
    const { telemetry, requests } = collector({ dailyBytes: 10 })
    telemetry.accept({ id: 'p2' }, roomWith('p1', 'p2'), { sentAt: 1_000, samples: [received()] })
    await telemetry.flush()
    expect(requests).toHaveLength(0)
  })

  it('fica desligado sem as três variáveis ou com endereço sem https', () => {
    expect(telemetryFromEnv({})).toBeNull()
    expect(telemetryFromEnv({ GRAFANA_LOKI_URL: 'https://x.net', GRAFANA_LOKI_USER: '1' })).toBeNull()
    expect(
      telemetryFromEnv({ GRAFANA_LOKI_URL: 'http://x.net', GRAFANA_LOKI_USER: '1', GRAFANA_LOKI_TOKEN: 't' }),
    ).toBeNull()
  })
})

async function client(port: number, room: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  const messages: any[] = []
  ws.on('message', (raw) => messages.push(JSON.parse(String(raw))))
  await new Promise((resolve, reject) => {
    ws.once('open', resolve)
    ws.once('error', reject)
  })
  const send = (message: Record<string, unknown>) => ws.send(JSON.stringify(message))
  const wait = async (type: string) => {
    const limit = Date.now() + 3_000
    while (Date.now() < limit) {
      const index = messages.findIndex((message) => message.type === type)
      if (index >= 0) return messages.splice(index, 1)[0]
      await Bun.sleep(5)
    }
    throw new Error(`sem ${type}`)
  }
  send({ type: 'join', room, name: 'Ana' })
  const joined = await wait('joined')
  const settle = async () => {
    send({ type: 'ping' })
    await wait('pong')
  }
  return { ws, send, settle, joined }
}

describe('medidas pela sala', () => {
  it('só anuncia a coleta quando ela está configurada', async () => {
    const server = await startServer({ port: 19871, host: '127.0.0.1' })
    closers.push(() => server.close())
    const ana = await client(server.port, 'MEDE1')
    expect(ana.joined.telemetry).toBeUndefined()
    ana.send({ type: 'telemetry-consent', on: true })
    ana.send({ type: 'telemetry', sentAt: 1, samples: [received()] })
    await ana.settle()
  })

  it('exige o aceite dos dois lados e troca o código quando a sala esvazia', async () => {
    const { telemetry, requests } = collector()
    const server = await startServer({
      port: 19872,
      host: '127.0.0.1',
      telemetry,
      fixedRooms: new Set(['MEDE2']),
    })
    closers.push(() => server.close())
    const ana = await client(server.port, 'MEDE2')
    const beto = await client(server.port, 'MEDE2')
    expect(ana.joined.telemetry).toBe(true)

    const about = received({ peer: ana.joined.self.id })
    beto.send({ type: 'telemetry-consent', on: true })
    beto.send({ type: 'telemetry', sentAt: 1_000, samples: [about] })
    await beto.settle()
    await telemetry.flush()
    expect(requests).toHaveLength(0)

    ana.send({ type: 'telemetry-consent', on: true })
    await ana.settle()
    await Bun.sleep(1_010)
    beto.send({ type: 'telemetry', sentAt: 1_000, samples: [about] })
    await beto.settle()
    await telemetry.flush()
    expect(requests).toHaveLength(1)

    const first = rooms.get('MEDE2').telemetry.id
    ana.ws.close()
    beto.ws.close()
    while (rooms.get('MEDE2').peers.size) await Bun.sleep(5)
    await client(server.port, 'MEDE2')
    expect(rooms.get('MEDE2').telemetry.id).not.toBe(first)
  })
})

describe('medidas no app', () => {
  const viewer = (extra: Partial<ViewerStat>) => ({ id: 'p1', role: 'screen', ...extra }) as ViewerStat

  it('manda o que aumentou desde a medida anterior', () => {
    const buffer = createTelemetryBuffer()
    buffer.addReceive(viewer({ freezes: 4, freezeMs: 900, nack: 1, pli: 0 }), 1)
    buffer.addReceive(viewer({ freezes: 5, freezeMs: 1_150, nack: 1, pli: 2 }), 2)
    buffer.addReceive(viewer({ freezes: 1, freezeMs: 80, nack: 0, pli: 0 }), 3)
    expect(buffer.take().map(({ freezes, freezeMs, pli }) => [freezes, freezeMs, pli])).toEqual([
      [0, 0, 0],
      [1, 250, 2],
      [1, 80, 0],
    ])
    buffer.addReceive(viewer({ role: 'camera', width: 0 }), 4)
    expect(buffer.take()).toEqual([])
  })

  it('leva o tamanho da fonte só na tela e limita a fila', () => {
    const buffer = createTelemetryBuffer()
    const capture = { width: 1920, height: 1079, fps: 60 }
    const row = { id: 'p1', nack: 0, pli: 0, fir: 0, captureFps: 60 } as PeerStat
    buffer.addSend({ ...row, role: 'screen' }, capture, 1)
    buffer.addSend({ ...row, role: 'camera' }, capture, 1)
    expect(buffer.take().map((sample) => sample.sourceHeight)).toEqual([1079, null])
    for (let index = 0; index < TELEMETRY_MAX_SAMPLES + 5; index += 1) {
      buffer.addSend({ ...row, role: 'screen' }, capture, index)
    }
    const taken = buffer.take()
    expect(taken).toHaveLength(TELEMETRY_MAX_SAMPLES)
    expect(taken[0].at).toBe(5)
  })
})
