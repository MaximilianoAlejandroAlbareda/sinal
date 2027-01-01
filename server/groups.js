'use strict'

const { randomCode, toPublicUser } = require('./store')

const GROUP_LIMIT = 5
const ROOM_LIMIT = 10
const GROUP_INVITE_TTL_MS = 24 * 60 * 60 * 1000
const ROOM_CODE_LENGTH = 5
const GROUP_NAME_MAX = 24
const ROOM_NAME_MAX = 20
const COLORS = ['#5865f2', '#3ba55d', '#faa61a', '#eb459e', '#ed4245']

const clean = (value, max) => String(value ?? '').trim().slice(0, max)

function send(ws, payload) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload))
}

function result(ws, msg, ok, message, extra = {}) {
  send(ws, { type: 'group-result', id: typeof msg.id === 'string' ? msg.id : '', ok, message, ...extra })
}

function publicUser(user, presence) {
  return { ...toPublicUser(user), online: presence ? presence.isOnline(user.id) : false }
}

async function roomView(store, presence, room) {
  const ids = presence.occupants(room.code)
  const inside = []
  for (const id of ids) {
    const user = await store.userById(id)
    if (user) inside.push({ id: String(user.id), name: user.name, live: presence.streamingRoom(id) === room.code })
  }
  return { ...room, people: ids.length, inside }
}

async function groupsSnapshot(store, presence, userId, now = Date.now()) {
  if (!store) return { type: 'groups', groups: [], incoming: [] }
  await store.pruneGroupInvites(now)

  const groups = []
  for (const id of await store.listGroupIds(userId)) {
    const group = await store.groupById(id)
    if (!group) continue
    const rooms = await store.listGroupRooms(group.id)
    const owner = String(group.ownerId) === String(userId)
    const pending = []
    if (owner) {
      for (const invite of await store.outgoingGroupInvites(group.id, now)) {
        const to = await store.userById(invite.toId)
        if (!to) continue
        pending.push({ id: String(invite.id), to: publicUser(to, presence), expiresAt: invite.expiresAt })
      }
    }
    groups.push({
      id: String(group.id),
      name: group.name,
      color: group.color,
      owner,
      members: await store.listGroupMemberIds(group.id),
      rooms: await Promise.all(rooms.map((room) => roomView(store, presence, room))),
      pending,
    })
  }

  const incoming = []
  for (const invite of await store.incomingGroupInvites(userId, now)) {
    const from = await store.userById(invite.fromId)
    if (!from) continue
    incoming.push({
      id: String(invite.id),
      group: String(invite.group.id),
      groupName: invite.group.name,
      expiresAt: invite.expiresAt,
      from: publicUser(from, presence),
    })
  }

  return { type: 'groups', groups, incoming }
}

async function pushGroups(store, presence, userId, now = Date.now()) {
  const sockets = presence.socketsOf(userId)
  if (!sockets.length) return
  const payload = await groupsSnapshot(store, presence, userId, now)
  for (const ws of sockets) send(ws, payload)
}

async function pushMembers(store, presence, group, now = Date.now()) {
  for (const id of await store.listGroupMemberIds(group.id)) await pushGroups(store, presence, id, now)
}

async function refreshRoomPresence(store, presence, code) {
  if (!store || !presence || !code) return
  const room = await store.groupRoomByCode(code)
  if (!room) return
  const group = await store.groupById(room.groupId)
  if (!group) return
  await pushMembers(store, presence, group)
}

async function freshRoomCode(store) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const code = randomCode(ROOM_CODE_LENGTH)
    if (!(await store.groupRoomByCode(code))) return code
  }
  return null
}

async function createGroup(ws, msg, me, { store, presence, fixedRooms }) {
  const name = clean(msg.name, GROUP_NAME_MAX)
  if (!name) {
    result(ws, msg, false, 'Dê um nome ao grupo.')
    return
  }

  const mine = await store.listGroupIds(me.id)
  if (mine.length >= GROUP_LIMIT) {
    result(ws, msg, false, `Você já está em ${GROUP_LIMIT} grupos.`)
    return
  }

  const roomCode = await freshRoomCode(store)
  if (!roomCode) {
    result(ws, msg, false, 'Não foi possível reservar o código da sala. Tente de novo.')
    return
  }

  const group = await store.createGroup({
    ownerId: me.id,
    name,
    color: COLORS[mine.length % COLORS.length],
    roomCode,
  })
  fixedRooms?.add(roomCode)

  result(ws, msg, true, `Grupo ${group.name} criado.`, { group: String(group.id) })
  await pushGroups(store, presence, me.id)
}

async function loadOwned(ws, msg, me, { store }) {
  const group = await store.groupById(clean(msg.group, 40))
  if (!group) {
    result(ws, msg, false, 'Grupo não encontrado.')
    return null
  }
  if (String(group.ownerId) !== String(me.id)) {
    result(ws, msg, false, 'Só o dono do grupo pode mudar as salas.')
    return null
  }
  return group
}

async function createRoom(ws, msg, me, context) {
  const { store, presence, fixedRooms } = context
  const group = await loadOwned(ws, msg, me, context)
  if (!group) return

  const name = clean(msg.name, ROOM_NAME_MAX)
  if (!name) {
    result(ws, msg, false, 'Dê um nome à sala.')
    return
  }

  const rooms = await store.listGroupRooms(group.id)
  if (rooms.length >= ROOM_LIMIT) {
    result(ws, msg, false, `O grupo já tem ${ROOM_LIMIT} salas.`)
    return
  }

  const code = await freshRoomCode(store)
  if (!code) {
    result(ws, msg, false, 'Não foi possível reservar o código da sala. Tente de novo.')
    return
  }

  await store.createGroupRoom(group.id, code, name)
  fixedRooms?.add(code)
  result(ws, msg, true, `Sala ${name} criada.`, { room: code })
  await pushMembers(store, presence, group)
}

async function deleteRoom(ws, msg, me, context) {
  const { store, presence, fixedRooms } = context
  const group = await loadOwned(ws, msg, me, context)
  if (!group) return

  const room = await store.groupRoomByCode(clean(msg.room, 8).toUpperCase())
  if (!room || room.groupId !== String(group.id)) {
    result(ws, msg, false, 'Essa sala não é do grupo.')
    return
  }

  const rooms = await store.listGroupRooms(group.id)
  if (rooms.length <= 1) {
    result(ws, msg, false, 'O grupo precisa de pelo menos uma sala.')
    return
  }

  await store.deleteGroupRoom(group.id, room.code)
  fixedRooms?.delete(room.code)
  result(ws, msg, true, `Sala ${room.name} apagada.`)
  await pushMembers(store, presence, group)
}

async function invite(ws, msg, me, context) {
  const { store, presence } = context
  const group = await loadOwned(ws, msg, me, context)
  if (!group) return

  const target = await store.userById(clean(msg.to, 40))
  if (!target || String(target.id) === String(me.id)) {
    result(ws, msg, false, 'Escolha um amigo para convidar.')
    return
  }
  if (await store.isGroupMember(group.id, target.id)) {
    result(ws, msg, false, `${target.name} já está no grupo.`)
    return
  }
  if (await store.isFriendBlocked(me.id, target.id)) {
    result(ws, msg, false, 'Não é possível convidar essa pessoa.')
    return
  }
  if (!(await store.areFriends(me.id, target.id))) {
    result(ws, msg, false, 'Só dá para convidar quem está na sua lista de amigos.')
    return
  }

  const now = Date.now()
  await store.createGroupInvite({
    groupId: group.id,
    fromId: me.id,
    toId: target.id,
    createdAt: new Date(now),
    expiresAt: new Date(now + GROUP_INVITE_TTL_MS),
  })

  result(ws, msg, true, `Convite enviado para ${target.name}.`)
  await pushGroups(store, presence, target.id, now)
  await pushGroups(store, presence, me.id, now)
}

async function acceptInvite(ws, msg, me, { store, presence }) {
  const now = Date.now()
  const inv = await store.groupInviteById(clean(msg.id, 40))
  if (!inv || String(inv.toId) !== String(me.id)) {
    result(ws, msg, false, 'Convite não existe mais.')
    return
  }
  if (inv.expiresAt <= now) {
    await store.deleteGroupInvite(inv.id)
    result(ws, msg, false, 'O convite venceu depois de 24 horas.')
    await pushGroups(store, presence, me.id, now)
    return
  }

  const group = await store.groupById(inv.groupId)
  await store.deleteGroupInvite(inv.id)
  if (!group) {
    result(ws, msg, false, 'O grupo não existe mais.')
    await pushGroups(store, presence, me.id, now)
    return
  }

  if (!(await store.isGroupMember(group.id, me.id))) {
    if ((await store.listGroupIds(me.id)).length >= GROUP_LIMIT) {
      result(ws, msg, false, `Você já está em ${GROUP_LIMIT} grupos.`)
      await pushGroups(store, presence, me.id, now)
      return
    }
    await store.addGroupMember(group.id, me.id)
  }

  result(ws, msg, true, `Você entrou no grupo ${group.name}.`, { group: String(group.id) })
  await pushGroups(store, presence, me.id, now)
  await pushMembers(store, presence, group, now)
}

async function declineInvite(ws, msg, me, { store, presence }) {
  const inv = await store.groupInviteById(clean(msg.id, 40))
  if (!inv || String(inv.toId) !== String(me.id)) {
    result(ws, msg, false, 'Convite não existe mais.')
    return
  }
  await store.deleteGroupInvite(inv.id)
  result(ws, msg, true, 'Convite recusado.')
  await pushGroups(store, presence, me.id)
}

async function handleGroupMessage(ws, msg, context) {
  const { store, presence } = context
  if (!store) {
    result(ws, msg, false, 'Conta não está configurada neste servidor.')
    return
  }
  if (!ws.userId) {
    result(ws, msg, false, 'Entre na sua conta para usar grupos.')
    return
  }
  if (msg.type === 'groups') {
    send(ws, await groupsSnapshot(store, presence, ws.userId))
    return
  }

  const me = await store.userById(ws.userId)
  if (!me) {
    result(ws, msg, false, 'Entre novamente na sua conta.')
    return
  }

  switch (msg.type) {
    case 'group-create':
      return createGroup(ws, msg, me, context)
    case 'group-room-create':
      return createRoom(ws, msg, me, context)
    case 'group-room-delete':
      return deleteRoom(ws, msg, me, context)
    case 'group-invite':
      return invite(ws, msg, me, context)
    case 'group-invite-accept':
      return acceptInvite(ws, msg, me, context)
    case 'group-invite-decline':
      return declineInvite(ws, msg, me, context)
  }
}

module.exports = {
  COLORS,
  GROUP_INVITE_TTL_MS,
  GROUP_LIMIT,
  ROOM_CODE_LENGTH,
  ROOM_LIMIT,
  groupsSnapshot,
  handleGroupMessage,
  pushGroups,
  refreshRoomPresence,
}
