import { debugLog, warnLog } from './diagnostics'
import { clearSession, googleIdToken, readSession, saveSession, type Account } from './identity'
import { signalingUrl } from './signaling'

/**
 * Presença (conta) numa conexão própria, separada da sala: entrar na conta não
 * pode derrubar a transmissão, e cair da sala não pode apagar quem está online.
 *
 * O servidor responde `auth` com a conta e, no login, com a sessão opaca. O
 * cliente reenvia a sessão a cada reconexão; `auth-denied` de uma sessão guardada
 * significa sessão vencida e ela é apagada do disco (no login não: ali o pedido
 * é do usuário e a mensagem aparece na tela).
 */

export type PresenceState = { status: 'open' | 'closed'; account: Account | null }

/** Amigo na lista: `online` é a presença na hora em que o retrato foi montado. */
export type Friend = { id: string; name: string; code: string; online: boolean }

/** Convite na fila de 24 horas: o retrato já traz o nome de quem pediu/espera. */
export type FriendRequestView = { id: string; expiresAt: number; user: Friend }

export type FriendsState = {
  friends: Friend[]
  incoming: FriendRequestView[]
  outgoing: FriendRequestView[]
  blocked: Friend[]
}

export const EMPTY_FRIENDS: FriendsState = { friends: [], incoming: [], outgoing: [], blocked: [] }

type PresenceMessage =
  | { type: 'auth'; user: Account; session?: string }
  | { type: 'auth-denied'; message: string }
  | {
      type: 'friends'
      friends: Friend[]
      incoming: FriendRequestView[]
      outgoing: FriendRequestView[]
      blocked: Friend[]
    }
  | { type: 'friend-result'; id: string; ok: boolean; message: string }
  | { type: 'pong' }

/** Mesma origem do servidor da sala, no canal separado da conta. */
export function presenceUrl(): string {
  const base = signalingUrl()
  if (base.endsWith('/ws')) return `${base.slice(0, -3)}/presence`
  return `${base.replace(/\/+$/, '')}/presence`
}

export class Presence {
  private ws: WebSocket | null = null
  private token: string | null = null
  private account: Account | null = null
  private retry = 0
  private timer: number | null = null
  private beat: number | null = null
  private closed = false
  private pending: { resolve: (account: Account) => void; reject: (error: Error) => void } | null = null
  private friends: FriendsState = EMPTY_FRIENDS
  private friendListeners = new Set<(state: FriendsState) => void>()
  private actions = new Map<string, { resolve: (message: string) => void; reject: (error: Error) => void; timer: number }>()
  private actionSeq = 0

  constructor(private onChange: (state: PresenceState) => void) {
    void this.boot()
  }

  private async boot() {
    const stored = await readSession()
    if (this.closed) return
    this.token = stored?.token ?? null
    this.account = stored?.user ?? null
    if (this.account) this.onChange({ status: 'closed', account: this.account })
    this.open()
  }

  private emit(status: 'open' | 'closed') {
    this.onChange({ status, account: this.account })
  }

  private open() {
    if (this.closed) return
    let ws: WebSocket
    try {
      ws = new WebSocket(presenceUrl())
    } catch (err) {
      warnLog('presence', 'endereço inválido', { error: String(err) })
      this.reconnect()
      return
    }
    this.ws = ws
    ws.onopen = () => {
      this.retry = 0
      debugLog('presence', 'conectado', { url: presenceUrl() })
      this.emit('open')
      this.keepAlive()
      // A sessão guardada volta sozinha: a pessoa não entra de novo a cada
      // abertura do app nem a cada queda de rede.
      if (this.token) this.send({ type: 'auth', session: this.token })
    }
    ws.onmessage = (event) => {
      let message: PresenceMessage
      try {
        message = JSON.parse(event.data) as PresenceMessage
      } catch {
        warnLog('presence', 'mensagem inválida recebida do servidor')
        return
      }
      this.receive(message)
    }
    ws.onclose = () => this.reconnect()
  }

  private receive(message: PresenceMessage) {
    if (message.type === 'friends') {
      this.setFriends({
        friends: message.friends ?? [],
        incoming: message.incoming ?? [],
        outgoing: message.outgoing ?? [],
        blocked: message.blocked ?? [],
      })
      return
    }
    if (message.type === 'friend-result') {
      const waiting = this.actions.get(message.id)
      if (!waiting) return
      this.actions.delete(message.id)
      window.clearTimeout(waiting.timer)
      if (message.ok) waiting.resolve(message.message)
      else waiting.reject(new Error(message.message))
      return
    }
    if (message.type === 'auth') {
      this.account = message.user
      if (message.session) {
        this.token = message.session
        void saveSession(message.session, message.user)
      }
      this.emit('open')
      this.settle(message.user, null)
      return
    }
    if (message.type === 'auth-denied') {
      // A recusa de um login feito agora é do usuário (a mensagem aparece); a de
      // uma sessão guardada é sessão vencida, e a guardada sai do disco.
      if (this.pending) {
        this.settle(null, new Error(message.message))
        return
      }
      this.token = null
      this.account = null
      void clearSession()
      this.setFriends(EMPTY_FRIENDS)
      this.emit(this.ws?.readyState === WebSocket.OPEN ? 'open' : 'closed')
      warnLog('presence', 'sessão recusada', { message: message.message })
    }
  }

  private settle(account: Account | null, error: Error | null) {
    const waiting = this.pending
    this.pending = null
    if (!waiting) return
    if (account) waiting.resolve(account)
    else waiting.reject(error ?? new Error('Não foi possível entrar.'))
  }

  private keepAlive() {
    this.stopBeat()
    this.beat = window.setInterval(() => this.send({ type: 'ping' }), 20_000)
  }

  private stopBeat() {
    if (this.beat !== null) window.clearInterval(this.beat)
    this.beat = null
  }

  // Mesmo backoff do sinal da sala (1 s dobrando até 15 s): o servidor pode
  // reiniciar (deploy, hibernação do Render) e derrubar a conta junto.
  private reconnect() {
    this.ws = null
    this.stopBeat()
    this.emit('closed')
    if (this.closed) return
    const delay = Math.min(1000 * 2 ** this.retry, 15_000)
    this.retry += 1
    warnLog('presence', 'conexão caiu; reconectando', { attempt: this.retry, delay })
    this.timer = window.setTimeout(() => {
      this.timer = null
      this.open()
    }, delay)
  }

  private setFriends(state: FriendsState) {
    this.friends = state
    for (const listener of this.friendListeners) listener(state)
  }

  /** Lista de amigos: entrega o retrato atual e cada mudança; devolve como cancelar. */
  onFriends(listener: (state: FriendsState) => void): () => void {
    this.friendListeners.add(listener)
    listener(this.friends)
    return () => {
      this.friendListeners.delete(listener)
    }
  }

  /**
   * Ação de amizade com resposta do servidor: cada pedido leva um id e o servidor
   * responde no mesmo id, então uma recusa aparece na tela em vez de sumir calada.
   */
  private action(type: string, payload: Record<string, unknown>): Promise<string> {
    if (this.ws?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Sem conexão com o servidor da conta.'))
    if (!this.token) return Promise.reject(new Error('Entre na sua conta para usar os amigos.'))
    const id = `a${(this.actionSeq += 1)}`
    return new Promise<string>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.actions.delete(id)
        reject(new Error('O servidor não respondeu ao pedido de amizade.'))
      }, 10_000)
      this.actions.set(id, { resolve, reject, timer })
      this.send({ ...payload, type, id })
    })
  }

  /** Convite pelo código do amigo; resolve com a mensagem do servidor. */
  requestFriend(code: string): Promise<string> {
    return this.action('friend-add', { code })
  }

  acceptFriend(id: string): Promise<string> {
    return this.action('friend-accept', { id })
  }

  declineFriend(id: string): Promise<string> {
    return this.action('friend-decline', { id })
  }

  /** Tira a pessoa dos amigos sem bloquear: dá para convidar de novo depois. */
  removeFriend(id: string): Promise<string> {
    return this.action('friend-remove', { id })
  }

  blockFriend(id: string): Promise<string> {
    return this.action('friend-block', { id })
  }

  unblockFriend(id: string): Promise<string> {
    return this.action('friend-unblock', { id })
  }

  private send(message: Record<string, unknown>) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message))
      return
    }
    if (message.type !== 'ping') debugLog('presence', 'mensagem descartada: socket fechado', { type: message.type })
  }

  /** Login pelo navegador do sistema; resolve com a conta que o servidor confirmou. */
  async login(): Promise<Account> {
    if (this.ws?.readyState !== WebSocket.OPEN) throw new Error('Sem conexão com o servidor da conta.')
    if (this.pending) throw new Error('Já existe um login em andamento.')
    const idToken = await googleIdToken()

    const attempt = new Promise<Account>((resolve, reject) => {
      this.pending = { resolve, reject }
      this.send({ type: 'auth', idToken })
      window.setTimeout(() => {
        if (this.pending?.reject === reject) this.settle(null, new Error('O servidor não respondeu ao login.'))
      }, 10_000)
    })
    return attempt
  }

  /** Sai da conta e apaga a sessão do disco (o servidor também a encerra). */
  async logout(): Promise<void> {
    const token = this.token
    this.token = null
    this.account = null
    if (token) this.send({ type: 'logout', session: token })
    await clearSession()
    this.setFriends(EMPTY_FRIENDS)
    this.emit(this.ws?.readyState === WebSocket.OPEN ? 'open' : 'closed')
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
