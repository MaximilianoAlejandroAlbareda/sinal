'use strict'

const { FRIEND_CODE_LENGTH, normalizeCode, toPublicUser } = require('./store')

const INVITES_PER_HOUR = 20
const INVITE_WINDOW_MS = 60 * 60 * 1000
const REQUEST_TTL_MS = 24 * 60 * 60 * 1000

const clean = (value, max) => String(value ?? '').trim().slice(0, max)

function send(ws, payload) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload))
}

function result(ws, msg, ok, message) {
  send(ws, { type: 'friend-result', id: typeof msg.id === 'string' ? msg.id : '', ok, message })
}

function publicFriend(user, presence) {
  return {
    ...toPublicUser(user),
    online: presence ? presence.isOnline(user.id) : false,
    streaming: presence ? presence.streamingRoom(user.id) : null,
  }
}

async function friendsSnapshot(store, presence, userId, now = Date.now()) {
  await store.pruneFriendRequests(now)
  await store.pruneRoomInvites(now)

  const friends = []
  for (const id of await store.listFriendIds(userId)) {
    const user = await store.userById(id)
    if (user) friends.push(publicFriend(user, presence))
  }

  const incoming = (await store.incomingFriendRequests(userId, now)).map((request) => ({
    id: String(request.id),
    expiresAt: request.expiresAt,
    user: publicFriend(request.from, presence),
  }))
  const outgoing = (await store.outgoingFriendRequests(userId, now)).map((request) => ({
    id: String(request.id),
    expiresAt: request.expiresAt,
    user: publicFriend(request.to, presence),
  }))

  const blocked = []
  for (const id of await store.listBlockedIds(userId)) {
    const user = await store.userById(id)
    if (user) blocked.push(publicFriend(user, presence))
  }

  const invites = (await store.incomingRoomInvites(userId, now)).map((invite) => ({
    id: String(invite.id),
    room: String(invite.roomCode),
    fromName: invite.fromName,
    expiresAt: invite.expiresAt,
    from: publicFriend(invite.from, presence),
  }))

  return { type: 'friends', friends, incoming, outgoing, blocked, invites }
}

async function pushSnapshot(store, presence, userId, now = Date.now()) {
  const sockets = presence.socketsOf(userId)
  if (!sockets.length) return
  const payload = await friendsSnapshot(store, presence, userId, now)
  for (const ws of sockets) send(ws, payload)
}

async function pushToFriends(store, presence, userId) {
  if (!store) return
  for (const id of await store.listFriendIds(userId)) await pushSnapshot(store, presence, id)
}

async function addFriend(ws, msg, me, { store, presence }) {
  const code = normalizeCode(msg.code).slice(0, FRIEND_CODE_LENGTH)
  const target = code ? await store.userByCode(code) : null
  if (!target) {
    result(ws, msg, false, 'Código de amigo não encontrado.')
    return
  }
  if (String(target.id) === String(me.id)) {
    result(ws, msg, false, 'Esse é o seu próprio código.')
    return
  }
  if (await store.isFriendBlocked(me.id, target.id)) {
    result(ws, msg, false, 'Não é possível convidar essa pessoa.')
    return
  }
  if (await store.areFriends(me.id, target.id)) {
    result(ws, msg, false, `${target.name} já está na sua lista de amigos.`)
    return
  }

  const now = Date.now()
  if (await store.friendRequestBetween(me.id, target.id, now)) {
    result(ws, msg, false, 'Convite já enviado — ele vale por 24 horas.')
    return
  }
  if (await store.friendRequestBetween(target.id, me.id, now)) {
    result(ws, msg, false, `${target.name} já mandou um convite para você.`)
    return
  }

  const sent = await store.countFriendInvites(me.id, now - INVITE_WINDOW_MS)
  if (sent >= INVITES_PER_HOUR) {
    result(ws, msg, false, `Limite de ${INVITES_PER_HOUR} convites por hora. Tente de novo mais tarde.`)
    return
  }

  await store.createFriendRequest(me.id, target.id, new Date(now + REQUEST_TTL_MS), new Date(now))
  await store.recordFriendInvite(me.id, new Date(now))
  result(ws, msg, true, `Convite enviado para ${target.name}.`)

  await pushSnapshot(store, presence, me.id, now)
  await pushSnapshot(store, presence, target.id, now)
}

async function acceptFriend(ws, msg, me, { store, presence }) {
  const now = Date.now()
  await store.pruneFriendRequests(now)
  const request = await store.friendRequestById(clean(msg.id, 40))
  if (!request || String(request.toId) !== String(me.id)) {
    result(ws, msg, false, 'Convite não existe mais.')
    return
  }
  if (request.expiresAt <= now) {
    result(ws, msg, false, 'O convite venceu depois de 24 horas. Peça outro.')
    return
  }
  if (await store.isFriendBlocked(me.id, request.fromId)) {
    await store.deleteFriendRequest(request.id)
    result(ws, msg, false, 'Não é possível aceitar esse convite.')
    return
  }

  await store.addFriendship(me.id, request.fromId)
  await store.deleteFriendRequest(request.id)
  result(ws, msg, true, 'Agora vocês são amigos.')

  await pushSnapshot(store, presence, me.id, now)
  await pushSnapshot(store, presence, request.fromId, now)
}

async function declineFriend(ws, msg, me, { store, presence }) {
  const request = await store.friendRequestById(clean(msg.id, 40))
  if (!request || String(request.toId) !== String(me.id)) {
    result(ws, msg, false, 'Convite não existe mais.')
    return
  }
  await store.deleteFriendRequest(request.id)
  result(ws, msg, true, 'Convite recusado.')
  await pushSnapshot(store, presence, me.id)
  await pushSnapshot(store, presence, request.fromId)
}

async function removeFriend(ws, msg, me, { store, presence }) {
  const target = await store.userById(clean(msg.id, 40))
  if (!target || String(target.id) === String(me.id)) {
    result(ws, msg, false, 'Não foi possível remover essa pessoa.')
    return
  }
  if (!(await store.areFriends(me.id, target.id))) {
    result(ws, msg, true, `${target.name} não está mais na sua lista de amigos.`)
    return
  }

  await store.removeFriendship(me.id, target.id)
  result(ws, msg, true, `${target.name} saiu da sua lista de amigos.`)
  await pushSnapshot(store, presence, me.id)
  await pushSnapshot(store, presence, target.id)
}

async function blockUser(ws, msg, me, { store, presence }) {
  const target = await store.userById(clean(msg.id, 40))
  if (!target || String(target.id) === String(me.id)) {
    result(ws, msg, false, 'Não foi possível bloquear essa pessoa.')
    return
  }
  if (await store.isFriendBlocked(me.id, target.id)) {
    result(ws, msg, true, `${target.name} já estava bloqueado.`)
    return
  }

  await store.addFriendBlock(me.id, target.id)
  await store.removeFriendship(me.id, target.id)
  await store.deleteFriendRequestsBetween(me.id, target.id)
  await store.deleteRoomInvitesBetween(me.id, target.id)
  result(ws, msg, true, `${target.name} foi bloqueado.`)
  await pushSnapshot(store, presence, me.id)
  await pushSnapshot(store, presence, target.id)
}

async function unblockUser(ws, msg, me, { store, presence }) {
  const target = await store.userById(clean(msg.id, 40))
  if (!target) {
    result(ws, msg, false, 'Conta não encontrada.')
    return
  }
  await store.removeFriendBlock(me.id, target.id)
  result(ws, msg, true, `${target.name} não está mais bloqueado.`)
  await pushSnapshot(store, presence, me.id)
}

async function handleFriendMessage(ws, msg, context) {
  const { store, presence } = context
  if (!store) {
    result(ws, msg, false, 'Conta não está configurada neste servidor.')
    return
  }
  if (!ws.userId) {
    result(ws, msg, false, 'Entre na sua conta para usar os amigos.')
    return
  }
  if (msg.type === 'friends') {
    send(ws, await friendsSnapshot(store, presence, ws.userId))
    return
  }

  const me = await store.userById(ws.userId)
  if (!me) {
    result(ws, msg, false, 'Entre novamente na sua conta.')
    return
  }

  switch (msg.type) {
    case 'friend-add':
      return addFriend(ws, msg, me, context)
    case 'friend-accept':
      return acceptFriend(ws, msg, me, context)
    case 'friend-decline':
      return declineFriend(ws, msg, me, context)
    case 'friend-remove':
      return removeFriend(ws, msg, me, context)
    case 'friend-block':
      return blockUser(ws, msg, me, context)
    case 'friend-unblock':
      return unblockUser(ws, msg, me, context)
  }
}

module.exports = {
  INVITES_PER_HOUR,
  INVITE_WINDOW_MS,
  REQUEST_TTL_MS,
  friendsSnapshot,
  handleFriendMessage,
  pushSnapshot,
  pushToFriends,
}
