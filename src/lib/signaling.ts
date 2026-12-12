import { debugLog, incrementMetric, warnLog } from './diagnostics'

// live: a pessoa está transmitindo agora (cada participante pode transmitir).
// client: identificador estável do participante, não da conexão. O id muda a cada
// reconexão e o nome é escolhido por quem entra (duas pessoas podem escolher o mesmo),
// então é o client que serve de chave para o volume de cada transmissão. Servidor
// antigo não manda o campo: quem usa precisa cair no nome.
// video: diferencia quem transmite tela/câmera de quem só abriu o microfone — só o
// primeiro ocupa vaga no teto da sala. Servidor antigo não manda o campo: quem usa
// precisa cair em `live`.
// screen: a tela é a imagem no ar (false = câmera sozinha, ou só microfone). A track
// remota da tela continua "ao vivo" depois que a captura acaba, então é este campo que
// separa uma tela parada por um instante de uma tela encerrada. Servidor antigo não
// manda o campo: fica `undefined` (desconhecido) e o palco decide pelos quadros.
export type Peer = { id: string; client?: string; name: string; live: boolean; video?: boolean; screen?: boolean }

/**
 * Papéis anunciados num `live`, com as quedas para servidor antigo.
 *
 * `screen` desconhecido (`undefined`) é diferente de `false`: falso é "não tem tela",
 * e o palco nem tenta usar a m-line dela; desconhecido é "não sei", e o palco usa o que
 * chegou de mídia. Guardar o valor anterior em vez de deixar desconhecido grudava o
 * "sem tela" de uma transmissão só de câmera e escondia a tela compartilhada depois dela.
 */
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
  | { type: 'joined'; self: Peer; room: { code: string; ownerId: string | null; locked: boolean }; peers: Peer[] }
  | { type: 'peer-joined'; peer: Peer }
  | { type: 'peer-left'; id: string }
  | { type: 'chat'; from: string; name: string; text: string; ts: number }
  | { type: 'signal'; from: string; data: unknown }
  | { type: 'live'; live: boolean; video?: boolean; screen?: boolean; from: string; name: string }
  | { type: 'lock'; locked: boolean; ownerId: string | null; reason?: 'owner-left' }
  // Aviso que não derruba a sala (diferente de error): transmissão recusada pelo
  // cadeado, limite de transmissões simultâneas etc.
  | { type: 'notice'; code?: 'publish-denied' | 'limit'; message: string }
  // Resposta ao pedido de vida do cliente: só mantém a conexão com tráfego.
  | { type: 'pong' }
  | { type: 'error'; message: string }

export type ConnStatus = 'open' | 'closed'

const CLIENT_KEY = 'sinal:cliente'

function freshClientId() {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Identificador do participante (não da conexão), que segue a mesma pessoa entre
 * reconexões, trocas de nome e aberturas do app.
 *
 * No desktop ele vive no localStorage: o app é uma janela só (instância única) e a
 * identidade precisa sobreviver a fechar o app. Com o sessionStorage, um PC que
 * desliga e volta a abrir entrava com um id novo; o servidor não reconhecia a volta
 * como reconexão e a sala ficava com a pessoa duas vezes até a conexão antiga
 * expirar. No navegador cada aba continua sendo uma pessoa diferente: ali o
 * sessionStorage impede que uma aba tire a outra ao entrar.
 *
 * Sem storage (modo privado restrito) ele vale só para esta conexão — o volume
 * continua certo, mas por sessão.
 */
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
  // Desenvolvimento com contas de teste (scripts/dev-contas.mjs): o processo principal
  // passa o endereço do servidor local que aceita contas de mentira, e assim o teste
  // não precisa de uma build só para apontar para ele.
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
    // Erro não reconecta sozinho: o navegador sempre fecha o socket em seguida.
    ws.onclose = () => this.reconnect()
  }

  // Enquanto ninguém transmite e o chat está quieto não sai nada daqui, e o proxy
  // (ou o servidor hibernando) derruba conexão ociosa — às vezes sem que o socket
  // feche do nosso lado. Era isso que piscava no meio da transmissão: um pedido
  // de vida a cada 20 s mantém a conexão com tráfego nos dois sentidos (a resposta
  // é o `pong`).
  private keepAlive() {
    this.stopBeat()
    this.beat = window.setInterval(() => this.send({ type: 'ping' }), 20_000)
  }

  private stopBeat() {
    if (this.beat !== null) window.clearInterval(this.beat)
    this.beat = null
  }

  // O servidor pode reiniciar (deploy, hibernação, queda) e derruba todo mundo.
  // Sem isto quem já estava na sala ficava fora para sempre, e a sala — que só
  // existe enquanto alguém está nela — sumia para os convidados seguintes.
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
    // O keepalive falha o tempo todo enquanto o socket está caído: só os envios de
    // verdade (sinalização, live) viram evento.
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
