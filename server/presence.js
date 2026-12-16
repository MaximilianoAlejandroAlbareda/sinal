'use strict'

const { newSessionToken, sessionExpiry, sessionHash } = require('./auth')
const { friendsSnapshot, handleFriendMessage, pushToFriends } = require('./friends')
const { groupsSnapshot, handleGroupMessage } = require('./groups')
const { handleInviteMessage } = require('./invites')
const { toPublicUser } = require('./store')

class Presence {
  constructor() {
    this.byUser = new Map()
    this.rooms = new Map()
    this.onRoomChange = null
    this.onLiveChange = null
  }

  setRoom(userId, code, client, streaming = false) {
    const key = String(userId)
    const before = this.rooms.get(key) ?? null
    const beforeCode = before?.code ?? null
    const beforeStreaming = Boolean(before?.streaming)
    const nextCode = code ? String(code).toUpperCase() : null
    const nextStreaming = Boolean(nextCode && streaming)
    if (!nextCode) {
      this.rooms.delete(key)
    } else {
      this.rooms.set(key, { code: nextCode, client: String(client || ''), streaming: nextStreaming })
    }
    this.notifyRoom(beforeCode, nextCode)
    if ((beforeCode !== nextCode || beforeStreaming !== nextStreaming) && (beforeStreaming || nextStreaming)) {
      this.notifyLive(key)
    }
  }

  notifyLive(userId) {
    if (!this.onLiveChange) return
    try {
      this.onLiveChange(userId)
    } catch (err) {
      console.error('Falha ao avisar quem está transmitindo:', err.message)
    }
  }

  notifyRoom(from, to) {
    if (from === to || !this.onRoomChange) return
    try {
      this.onRoomChange(from, to)
    } catch (err) {
      console.error('Falha ao avisar a troca de sala:', err.message)
    }
  }

  occupants(code) {
    const wanted = String(code || '').toUpperCase()
    const users = []
    if (!wanted) return users
    for (const [userId, room] of this.rooms) if (room.code === wanted) users.push(userId)
    return users
  }

  currentRoom(userId) {
    return this.rooms.get(String(userId)) ?? null
  }

  streamingRoom(userId) {
    const room = this.rooms.get(String(userId))
    return room?.streaming ? room.code : null
  }

  add(userId, ws) {
    const key = String(userId)
    let sockets = this.byUser.get(key)
    if (!sockets) {
      sockets = new Set()
      this.byUser.set(key, sockets)
    }
    sockets.add(ws)
  }

  remove(userId, ws) {
    if (!userId) return false
    const key = String(userId)
    const sockets = this.byUser.get(key)
    if (!sockets) return false
    sockets.delete(ws)
    if (sockets.size > 0) return false
    this.byUser.delete(key)
    const before = this.rooms.get(key)?.code ?? null
    this.rooms.delete(key)
    this.notifyRoom(before, null)
    return true
  }

  isOnline(userId) {
    return (this.byUser.get(String(userId))?.size ?? 0) > 0
  }

  socketsOf(userId) {
    return [...(this.byUser.get(String(userId)) ?? [])]
  }

  onlineAmong(userIds) {
    const online = []
    for (const id of userIds) if (this.isOnline(id)) online.push(String(id))
    return online
  }
}

function send(ws, payload) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload))
}

function deny(ws, message) {
  send(ws, { type: 'auth-denied', message })
}

function notifyFriends(store, presence, userId) {
  pushToFriends(store, presence, userId).catch((err) =>
    console.warn('Falha ao avisar os amigos:', err.message),
  )
}

async function authenticate(ws, user, token, store, presence) {
  if (ws.userId && ws.userId !== String(user.id)) presence.remove(ws.userId, ws)
  const wasOnline = presence.isOnline(user.id)
  ws.userId = String(user.id)
  presence.add(ws.userId, ws)

  send(ws, token ? { type: 'auth', user: toPublicUser(user), session: token } : { type: 'auth', user: toPublicUser(user) })

  if (store) {
    send(ws, await friendsSnapshot(store, presence, user.id))
    send(ws, await groupsSnapshot(store, presence, user.id))
    if (!wasOnline) notifyFriends(store, presence, user.id)
  }
}

async function handlePresenceMessage(ws, msg, context) {
  if (!msg || typeof msg.type !== 'string') return

  if (msg.type === 'ping') {
    ws.isAlive = true
    send(ws, { type: 'pong' })
    return
  }

  const { store, verifyIdToken, presence } = context

  if (msg.type === 'logout') {
    const token = typeof msg.session === 'string' ? msg.session : ''
    if (token && store) {
      try {
        await store.deleteSession(sessionHash(token))
      } catch (err) {
        console.error('Falha ao encerrar a sessão:', err.message)
      }
    }
    if (ws.userId) {
      const wentOffline = presence.remove(ws.userId, ws)
      if (wentOffline) notifyFriends(store, presence, ws.userId)
    }
    ws.userId = null
    return
  }

  if (msg.type === 'friends' || msg.type.startsWith('friend-')) {
    await handleFriendMessage(ws, msg, context)
    return
  }

  if (msg.type === 'groups' || msg.type.startsWith('group-')) {
    await handleGroupMessage(ws, msg, context)
    return
  }

  if (msg.type.startsWith('invite-')) {
    await handleInviteMessage(ws, msg, context)
    return
  }

  if (msg.type === 'room') {
    if (!ws.userId) return
    presence.setRoom(
      ws.userId,
      typeof msg.code === 'string' ? msg.code : '',
      msg.client,
      msg.streaming === true,
    )
    return
  }

  if (msg.type !== 'auth') return
  if (!store) {
    deny(ws, 'Conta não está configurada neste servidor.')
    return
  }

  if (typeof msg.session === 'string' && msg.session) {
    try {
      const user = await store.sessionUser(sessionHash(msg.session))
      if (!user) {
        deny(ws, 'Sessão expirada. Entre de novo.')
        return
      }
      await authenticate(ws, user, null, store, presence)
      return
    } catch (err) {
      console.error('Falha ao ler a sessão:', err.message)
      deny(ws, 'Não foi possível confirmar sua sessão.')
      return
    }
  }

  if (typeof msg.idToken !== 'string' || !msg.idToken) {
    deny(ws, 'Pedido de login incompleto.')
    return
  }
  if (!verifyIdToken) {
    deny(ws, 'Entrar com o Google não está configurado neste servidor.')
    return
  }

  let identity
  try {
    identity = await verifyIdToken(msg.idToken)
  } catch (err) {
    console.warn('ID token recusado:', err.message)
    deny(ws, 'Não foi possível confirmar sua conta do Google.')
    return
  }

  let user
  try {
    user = await store.upsertUser({ googleSub: identity.sub, email: identity.email, name: identity.name })
  } catch (err) {
    console.error('Falha ao gravar a conta:', err.message)
    deny(ws, 'Não foi possível salvar sua conta.')
    return
  }

  let token = null
  try {
    token = newSessionToken()
    await store.createSession(user.id, sessionHash(token), sessionExpiry())
  } catch (err) {
    console.error('Falha ao criar a sessão:', err.message)
    token = null
  }

  await authenticate(ws, user, token, store, presence)
}

module.exports = { Presence, handlePresenceMessage, notifyFriends }
