import { debugLog, incrementMetric, warnLog } from './diagnostics'

export type Peer = { id: string; client?: string; name: string; live: boolean; video?: boolean; screen?: boolean }

export function rolesFromLive(message: { live: boolean; video?: boolean; screen?: boolean }): {
  video: boolean
  screen: boolean | undefined
} {
  if (!message.live) return { video: false, screen: false }
  return {
    video: typeof message.video === 'boolean' ? message.video : true,
    screen: typeof message.screen === 'boolean' ? message.screen : undefined,
  }
}

export type ServerMessage =
  | { type: 'joined'; self: Peer; room: { code: string; ownerId: string | null; locked: boolean }; peers: Peer[]; telemetry?: boolean }
  | { type: 'peer-joined'; peer: Peer }
  | { type: 'peer-left'; id: string }
  | { type: 'chat'; from: string; name: string; text: string; ts: number }
  | { type: 'signal'; from: string; data: unknown }
  | { type: 'live'; live: boolean; video?: boolean; screen?: boolean; from: string; name: string }
  | { type: 'lock'; locked: boolean; ownerId: string | null; reason?: 'owner-left' }
  | { type: 'notice'; code?: 'publish-denied' | 'limit'; message: string }
  | { type: 'pong' }
  | { type: 'error'; message: string }

export type ConnStatus = 'open' | 'closed'

const CLIENT_KEY = 'sinal:cliente'

function freshClientId() {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

export function localClientId(): string {
  const desktop = typeof window !== 'undefined' && Boolean(window.sinal?.isDesktop)
  try {
    const storage = desktop ? localStorage : sessionStorage
    const saved = storage.getItem(CLIENT_KEY)
    if (saved) return saved
    const made = freshClientId()
    storage.setItem(CLIENT_KEY, made)
    return made
  } catch {
    return freshClientId()
  }
}

export function publicAppUrl(): string | null {
  const explicit = import.meta.env.VITE_SIGNALING_URL as string | undefined
  if (!explicit) return null
  try {
    const url = new URL(explicit)
    url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
    url.pathname = '/'
    url.search = ''
    url.hash = ''
    return url.origin
  } catch {
    return null
  }
}

export function signalingUrl(): string {
  const dev = window.sinal?.devSignalingUrl
  if (dev) return dev

  const explicit = import.meta.env.VITE_SIGNALING_URL as string | undefined
  if (explicit) return explicit

  const secure = location.protocol === 'https:'
  const servedByApp = location.port === '' || location.port === '8787'
  const hostPart = servedByApp ? location.host : `${location.hostname}:8787`
  return `${secure ? 'wss' : 'ws'}://${hostPart}/ws`
}

export class Signaling {
  private ws: WebSocket | null = null
  private retry = 0
  private timer: number | null = null
  private beat: number | null = null
  private closed = false

  constructor(
    private url: string,
    private onMessage: (message: ServerMessage) => void,
    private onStatus: (status: ConnStatus) => void,
  ) {
    this.open()
  }

  private open() {
    if (this.closed) return
    const ws = new WebSocket(this.url)
    this.ws = ws
    ws.onopen = () => {
      this.retry = 0
      debugLog('signaling', 'conectado', { url: this.url })
      this.onStatus('open')
      this.keepAlive()
    }
    ws.onmessage = (event) => {
      try {
        this.onMessage(JSON.parse(event.data) as ServerMessage)
      } catch {
        warnLog('signaling', 'mensagem inválida recebida do servidor', { size: String(event.data).length })
      }
    }
    ws.onclose = () => this.reconnect()
  }

  private keepAlive() {
    this.stopBeat()
    this.beat = window.setInterval(() => this.send({ type: 'ping' }), 20_000)
  }

  private stopBeat() {
    if (this.beat !== null) window.clearInterval(this.beat)
    this.beat = null
  }

  private reconnect() {
    this.ws = null
    this.stopBeat()
    if (this.closed) {
      this.onStatus('closed')
      return
    }
    this.onStatus('closed')
    const delay = Math.min(1000 * 2 ** this.retry, 15_000)
    this.retry += 1
    incrementMetric('rtc.signalingReconnects')
    warnLog('signaling', 'conexão caiu; reconectando', { attempt: this.retry, delay })
    this.timer = window.setTimeout(() => {
      this.timer = null
      this.open()
    }, delay)
  }

  send(message: Record<string, unknown>) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message))
      return
    }
    if (message.type !== 'ping') debugLog('signaling', 'mensagem descartada: socket fechado', { type: message.type })
  }

  close() {
    this.closed = true
    this.stopBeat()
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = null
    const ws = this.ws
    this.ws = null
    if (ws) {
      ws.onclose = null
      ws.close()
    }
  }
}
