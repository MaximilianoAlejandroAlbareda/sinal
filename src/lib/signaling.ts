// live: a pessoa está transmitindo agora (cada participante pode transmitir).
// client: identificador estável do participante, não da conexão. O id muda a cada
// reconexão e o nome é escolhido por quem entra (duas pessoas podem escolher o mesmo),
// então é o client que serve de chave para o volume de cada transmissão. Servidor
// antigo não manda o campo: quem usa precisa cair no nome.
export type Peer = { id: string; client?: string; name: string; live: boolean }

export type ServerMessage =
  | { type: 'joined'; self: Peer; room: { code: string; ownerId: string | null; locked: boolean }; peers: Peer[] }
  | { type: 'peer-joined'; peer: Peer }
  | { type: 'peer-left'; id: string }
  | { type: 'chat'; from: string; name: string; text: string; ts: number }
  | { type: 'signal'; from: string; data: unknown }
  | { type: 'live'; live: boolean; from: string; name: string }
  | { type: 'lock'; locked: boolean; ownerId: string | null; reason?: 'owner-left' }
  // Aviso que não derruba a sala (diferente de error): transmissão recusada pelo
  // cadeado, limite de transmissões simultâneas etc.
  | { type: 'notice'; code?: 'publish-denied' | 'limit'; message: string }
  | { type: 'error'; message: string }

export type ConnStatus = 'open' | 'closed'

const CLIENT_KEY = 'sinal:cliente'

function freshClientId() {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Identificador do participante (não da conexão), guardado no localStorage para
 * seguir a mesma pessoa entre reconexões e trocas de nome. Sem storage (modo privado
 * restrito) ele vale só para esta conexão — o volume continua certo, mas por sessão.
 */
export function localClientId(): string {
  try {
    const saved = localStorage.getItem(CLIENT_KEY)
    if (saved) return saved
    const made = freshClientId()
    localStorage.setItem(CLIENT_KEY, made)
    return made
  } catch {
    return freshClientId()
  }
}

/**
 * Endereço da página publicada, deduzido de VITE_SIGNALING_URL
 * (ex.: wss://sinal.onrender.com/ws → https://sinal.onrender.com). É o link que o
 * anfitrião no app desktop manda para os convidados; sem a variável, null.
 */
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
      this.onStatus('open')
    }
    ws.onmessage = (event) => {
      try {
        this.onMessage(JSON.parse(event.data) as ServerMessage)
      } catch {
        /* mensagem inválida — ignora */
      }
    }
    // Erro não reconecta sozinho: o navegador sempre fecha o socket em seguida.
    ws.onclose = () => this.reconnect()
  }

  // O servidor pode reiniciar (deploy, hibernação, queda) e derruba todo mundo.
  // Sem isto quem já estava na sala ficava fora para sempre, e a sala — que só
  // existe enquanto alguém está nela — sumia para os convidados seguintes.
  private reconnect() {
    this.ws = null
    if (this.closed) {
      this.onStatus('closed')
      return
    }
    this.onStatus('closed')
    const delay = Math.min(1000 * 2 ** this.retry, 15_000)
    this.retry += 1
    this.timer = window.setTimeout(() => {
      this.timer = null
      this.open()
    }, delay)
  }

  send(message: Record<string, unknown>) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message))
  }

  close() {
    this.closed = true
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
