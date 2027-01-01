import { debugLog, warnLog } from './diagnostics'
import { clearSession, googleIdToken, readSession, saveSession, type Account } from './identity'
import { signalingUrl } from './signaling'

export type PresenceState = { status: 'open' | 'closed'; account: Account | null }

export type Friend = { id: string; name: string; code: string; online: boolean; streaming?: string | null }

export type FriendRequestView = { id: string; expiresAt: number; user: Friend }

export type RoomInvite = { id: string; room: string; fromName: string; expiresAt: number; from: Friend }

export type InviteResult = { message: string; room?: string; expired?: boolean }

export type FriendsState = {
  friends: Friend[]
  incoming: FriendRequestView[]
  outgoing: FriendRequestView[]
  blocked: Friend[]
  invites: RoomInvite[]
}

export const EMPTY_FRIENDS: FriendsState = { friends: [], incoming: [], outgoing: [], blocked: [], invites: [] }

export type GroupRoomPerson = { id: string; name: string; live: boolean }

export type GroupRoom = { code: string; name: string; people: number; inside?: GroupRoomPerson[] }

export type GroupPendingInvite = { id: string; to: Friend; expiresAt: number }

export type Group = {
  id: string
  name: string
  color: string
  owner: boolean
  members: string[]
  rooms: GroupRoom[]
  pending: GroupPendingInvite[]
}

export type GroupInviteView = {
  id: string
  group: string
  groupName: string
  expiresAt: number
  from: Friend
}

export type GroupsState = { groups: Group[]; incoming: GroupInviteView[] }

export const EMPTY_GROUPS: GroupsState = { groups: [], incoming: [] }

export type GroupResult = { message: string; group?: string; room?: string }

type PresenceMessage =
  | { type: 'auth'; user: Account; session?: string }
  | { type: 'auth-denied'; message: string }
  | {
      type: 'friends'
      friends: Friend[]
      incoming: FriendRequestView[]
      outgoing: FriendRequestView[]
      blocked: Friend[]
      invites?: RoomInvite[]
    }
  | { type: 'friend-result'; id: string; ok: boolean; message: string }
  | { type: 'groups'; groups: Group[]; incoming: GroupInviteView[] }
  | { type: 'group-result'; id: string; ok: boolean; message: string; group?: string; room?: string }
  | { type: 'invite'; invite: RoomInvite }
  | { type: 'invite-gone'; id: string }
  | { type: 'invite-result'; id: string; ok: boolean; message: string; room?: string; expired?: boolean }
  | { type: 'pong' }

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
  private inviteActions = new Map<string, { resolve: (result: InviteResult) => void; reject: (error: Error) => void; timer: number }>()
  private inviteSeq = 0
  private inviteListeners = new Set<(invite: RoomInvite) => void>()
  private room: { code: string; client: string; streaming: boolean } | null = null
  private groups: GroupsState = EMPTY_GROUPS
  private groupListeners = new Set<(state: GroupsState) => void>()
  private groupActions = new Map<string, { resolve: (result: GroupResult) => void; reject: (error: Error) => void; timer: number }>()
  private groupSeq = 0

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
      if (this.token) this.send({ type: 'auth', session: this.token })
      this.sendRoom()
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
        invites: message.invites ?? [],
      })
      return
    }
    if (message.type === 'groups') {
      const groups = (message.groups ?? []).map((group) => ({
        ...group,
        members: group.members ?? [],
        pending: group.pending ?? [],
      }))
      this.setGroups({ groups, incoming: message.incoming ?? [] })
      return
    }
    if (message.type === 'group-result') {
      const waiting = this.groupActions.get(message.id)
      if (!waiting) return
      this.groupActions.delete(message.id)
      window.clearTimeout(waiting.timer)
      const result = { message: message.message, group: message.group, room: message.room }
      if (message.ok) waiting.resolve(result)
      else waiting.reject(new Error(message.message))
      return
    }
    if (message.type === 'invite') {
      for (const listener of this.inviteListeners) listener(message.invite)
      return
    }
    if (message.type === 'invite-result') {
      const waiting = this.inviteActions.get(message.id)
      if (!waiting) return
      this.inviteActions.delete(message.id)
      window.clearTimeout(waiting.timer)
      const result = { message: message.message, room: message.room, expired: message.expired }
      if (message.ok) waiting.resolve(result)
      else waiting.reject(new Error(message.message))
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
      this.sendRoom()
      return
    }
    if (message.type === 'auth-denied') {
      if (this.pending) {
        this.settle(null, new Error(message.message))
        return
      }
      this.token = null
      this.account = null
      void clearSession()
      this.setFriends(EMPTY_FRIENDS)
      this.setGroups(EMPTY_GROUPS)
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

  onFriends(listener: (state: FriendsState) => void): () => void {
    this.friendListeners.add(listener)
    listener(this.friends)
    return () => {
      this.friendListeners.delete(listener)
    }
  }

  private setGroups(state: GroupsState) {
    this.groups = state
    for (const listener of this.groupListeners) listener(state)
  }

  onGroups(listener: (state: GroupsState) => void): () => void {
    this.groupListeners.add(listener)
    listener(this.groups)
    return () => {
      this.groupListeners.delete(listener)
    }
  }

  createGroup(name: string): Promise<GroupResult> {
    return this.groupAction('group-create', { name })
  }

  createGroupRoom(groupId: string, name: string): Promise<GroupResult> {
    return this.groupAction('group-room-create', { group: groupId, name })
  }

  deleteGroupRoom(groupId: string, room: string): Promise<GroupResult> {
    return this.groupAction('group-room-delete', { group: groupId, room })
  }

  inviteToGroup(groupId: string, to: string): Promise<GroupResult> {
    return this.groupAction('group-invite', { group: groupId, to })
  }

  acceptGroupInvite(id: string): Promise<GroupResult> {
    return this.groupAction('group-invite-accept', { id })
  }

  declineGroupInvite(id: string): Promise<GroupResult> {
    return this.groupAction('group-invite-decline', { id })
  }

  private groupAction(type: string, payload: Record<string, unknown>): Promise<GroupResult> {
    if (this.ws?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Sem conexão com o servidor da conta.'))
    if (!this.token) return Promise.reject(new Error('Entre na sua conta para usar grupos.'))
    const id = typeof payload.id === 'string' && payload.id ? payload.id : `g${(this.groupSeq += 1)}`
    return new Promise<GroupResult>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.groupActions.delete(id)
        reject(new Error('O servidor não respondeu ao pedido do grupo.'))
      }, 10_000)
      this.groupActions.set(id, { resolve, reject, timer })
      this.send({ ...payload, type, id })
    })
  }

  private action(type: string, payload: Record<string, unknown>): Promise<string> {
    if (this.ws?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Sem conexão com o servidor da conta.'))
    if (!this.token) return Promise.reject(new Error('Entre na sua conta para usar os amigos.'))
    const id = typeof payload.id === 'string' && payload.id ? payload.id : `a${(this.actionSeq += 1)}`
    return new Promise<string>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.actions.delete(id)
        reject(new Error('O servidor não respondeu ao pedido de amizade.'))
      }, 10_000)
      this.actions.set(id, { resolve, reject, timer })
      this.send({ ...payload, type, id })
    })
  }

  requestFriend(code: string): Promise<string> {
    return this.action('friend-add', { code })
  }

  acceptFriend(id: string): Promise<string> {
    return this.action('friend-accept', { id })
  }

  declineFriend(id: string): Promise<string> {
    return this.action('friend-decline', { id })
  }

  removeFriend(id: string): Promise<string> {
    return this.action('friend-remove', { id })
  }

  blockFriend(id: string): Promise<string> {
    return this.action('friend-block', { id })
  }

  unblockFriend(id: string): Promise<string> {
    return this.action('friend-unblock', { id })
  }

  setRoom(code: string | null, client: string) {
    this.room = code ? { code: code.toUpperCase(), client, streaming: false } : null
    this.sendRoom()
  }

  setStreaming(on: boolean) {
    const streaming = Boolean(on && this.room)
    if (!this.room || this.room.streaming === streaming) return
    this.room = { ...this.room, streaming }
    this.sendRoom()
  }

  private sendRoom() {
    if (!this.room) {
      this.send({ type: 'room', code: '', client: '', streaming: false })
      return
    }
    this.send({
      type: 'room',
      code: this.room.code,
      client: this.room.client,
      streaming: this.room.streaming,
    })
  }

  onInvite(listener: (invite: RoomInvite) => void): () => void {
    this.inviteListeners.add(listener)
    return () => {
      this.inviteListeners.delete(listener)
    }
  }

  inviteFriend(to: string): Promise<InviteResult> {
    return this.inviteAction('invite-send', { to })
  }

  acceptInvite(id: string): Promise<InviteResult> {
    return this.inviteAction('invite-accept', { id })
  }

  declineInvite(id: string): Promise<InviteResult> {
    return this.inviteAction('invite-decline', { id })
  }

  private inviteAction(type: string, payload: Record<string, unknown>): Promise<InviteResult> {
    if (this.ws?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Sem conexão com o servidor da conta.'))
    if (!this.token) return Promise.reject(new Error('Entre na sua conta para convidar amigos.'))
    const id = typeof payload.id === 'string' && payload.id ? payload.id : `c${(this.inviteSeq += 1)}`
    return new Promise<InviteResult>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.inviteActions.delete(id)
        reject(new Error('O servidor não respondeu ao convite.'))
      }, 10_000)
      this.inviteActions.set(id, { resolve, reject, timer })
      this.send({ ...payload, type, id })
    })
  }

  private send(message: Record<string, unknown>) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message))
      return
    }
    if (message.type !== 'ping') debugLog('presence', 'mensagem descartada: socket fechado', { type: message.type })
  }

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

  async logout(): Promise<void> {
    const token = this.token
    this.token = null
    this.account = null
    if (token) this.send({ type: 'logout', session: token })
    await clearSession()
    this.setFriends(EMPTY_FRIENDS)
    this.setGroups(EMPTY_GROUPS)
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
