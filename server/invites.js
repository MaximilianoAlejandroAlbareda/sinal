'use strict'

const { toPublicUser } = require('./store')
const { pushSnapshot } = require('./friends')

// O convite de sala vale 24 horas, como o pedido de amizade: quem estava offline
// ainda encontra o convite no dia seguinte, e o código da sala continua o mesmo.
const INVITE_TTL_MS = 24 * 60 * 60 * 1000

// O teto por hora existe porque o convite vale para qualquer amigo: sem ele, quem tem
// a lista cheia enche a fila dos outros. Conta envios, e não convites na fila, para
// renovar o mesmo convite também gastar a cota.
const ROOM_INVITES_PER_HOUR = 20
const INVITE_WINDOW_MS = 60 * 60 * 1000

const clean = (value, max) => String(value ?? '').trim().slice(0, max)

function send(ws, payload) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload))
}

function result(ws, msg, ok, message, extra = {}) {
  send(ws, { type: 'invite-result', id: typeof msg.id === 'string' ? msg.id : '', ok, message, ...extra })
}

/** Todas as conexões da conta, menos a que mandou a mensagem. */
function sendOthers(presence, userId, ws, payload) {
  for (const socket of presence.socketsOf(userId)) if (socket !== ws) send(socket, payload)
}

/**
 * Nome que o convite leva. Vem da sala, e não da conta: é o nome que os outros já
 * veem na transmissão, e o convite tem que casar com ele. A conta só diz que essa
 * conexão é daquela pessoa — o nome em si é lido da sala, então não há como mandar
 * um nome inventado.
 */
function roomNameOf(rooms, presence, userId) {
  const current = presence.currentRoom(userId)
  if (!current) return null
  const room = rooms.get(current.code)
  if (!room) return null
  for (const peer of room.peers.values()) {
    if (peer.client === current.client) return { room: room.code, name: peer.name }
  }
  return null
}

async function sendInvite(ws, msg, me, { store, presence, rooms }) {
  const roomCode = clean(msg.room, 8).toUpperCase()
  const targetId = clean(msg.to, 40)
  if (!targetId) {
    result(ws, msg, false, 'Escolha um amigo para convidar.')
    return
  }

  const target = await store.userById(targetId)
  if (!target) {
    result(ws, msg, false, 'Conta não encontrada.')
    return
  }
  if (String(target.id) === String(me.id)) {
    result(ws, msg, false, 'Você já está na sala.')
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

  // Convite só sai de dentro da sala: o servidor confere pelo canal da conta que
  // esta pessoa está mesmo naquela sala agora, e não confia no código que o app mandou.
  const inside = roomNameOf(rooms, presence, me.id)
  if (!inside) {
    result(ws, msg, false, 'Entre na sala para convidar.')
    return
  }
  if (roomCode && roomCode !== inside.room) {
    result(ws, msg, false, 'Você não está nessa sala.')
    return
  }

  // Quem já está na sala não precisa de convite: o pedido só criaria um cartão
  // repetido na mão de quem já está lá. A sala vem do canal da conta, a mesma
  // fonte que confirma de onde o convite sai.
  if (presence.currentRoom(target.id)?.code === inside.room) {
    result(ws, msg, false, `${target.name} já está nesta sala.`)
    return
  }

  const now = Date.now()
  const sent = await store.countRoomInvites(me.id, now - INVITE_WINDOW_MS)
  if (sent >= ROOM_INVITES_PER_HOUR) {
    result(ws, msg, false, `Limite de ${ROOM_INVITES_PER_HOUR} convites por hora. Tente de novo mais tarde.`)
    return
  }

  const invite = await store.createRoomInvite({
    fromId: me.id,
    toId: target.id,
    fromName: inside.name,
    roomCode: inside.room,
    createdAt: new Date(now),
    expiresAt: new Date(now + INVITE_TTL_MS),
  })

  await store.recordRoomInvite(me.id, new Date(now))
  result(ws, msg, true, `Convite enviado para ${target.name}.`, { room: inside.room })

  // Ao vivo, para o som e o aviso chegarem na hora; a lista vem no retrato abaixo,
  // que é o que sobrevive a uma conexão caída.
  for (const socket of presence.socketsOf(target.id)) {
    send(socket, {
      type: 'invite',
      invite: {
        id: String(invite.id),
        room: inside.room,
        fromName: inside.name,
        expiresAt: invite.expiresAt,
        from: toPublicUser(me),
      },
    })
  }

  await pushSnapshot(store, presence, me.id, now)
  await pushSnapshot(store, presence, target.id, now)
}

async function acceptInvite(ws, msg, me, { store, presence, rooms }) {
  const now = Date.now()
  const invite = await store.roomInviteById(clean(msg.id, 40))
  if (!invite || String(invite.toId) !== String(me.id)) {
    result(ws, msg, false, 'Convite não existe mais.')
    return
  }
  if (invite.expiresAt <= now) {
    await store.deleteRoomInvite(invite.id)
    result(ws, msg, false, 'O convite venceu depois de 24 horas.')
    await pushSnapshot(store, presence, me.id, now)
    return
  }
  if (await store.isFriendBlocked(me.id, invite.fromId)) {
    await store.deleteRoomInvite(invite.id)
    result(ws, msg, false, 'Não é possível aceitar esse convite.')
    await pushSnapshot(store, presence, me.id, now)
    return
  }

  // Sala vazia morre (o servidor apaga quando o último sai), e a memória some no
  // restart. Recriar a sala com o mesmo código por causa de um convite velho seria
  // pior: o anfitrião não está lá. O convite vira "sala encerrada" e sai da fila.
  const room = rooms.get(invite.roomCode)
  await store.deleteRoomInvite(invite.id)
  if (!room) {
    result(ws, msg, false, 'A sala já foi encerrada.', { expired: true })
    await pushSnapshot(store, presence, me.id, now)
    return
  }

  result(ws, msg, true, `Entrando na sala de ${invite.fromName}.`, { room: invite.roomCode })
  // As outras janelas da mesma conta têm o mesmo cartão aberto: aceitar numa o fecha
  // nas demais, para não entrar duas vezes na mesma sala.
  sendOthers(presence, me.id, ws, { type: 'invite-gone', id: String(invite.id) })
  await pushSnapshot(store, presence, me.id, now)
}

async function declineInvite(ws, msg, me, { store, presence }) {
  const invite = await store.roomInviteById(clean(msg.id, 40))
  if (!invite || String(invite.toId) !== String(me.id)) {
    result(ws, msg, false, 'Convite não existe mais.')
    return
  }
  await store.deleteRoomInvite(invite.id)
  result(ws, msg, true, 'Convite recusado.')
  sendOthers(presence, me.id, ws, { type: 'invite-gone', id: String(invite.id) })
  await pushSnapshot(store, presence, me.id)
}

/**
 * Convites de sala no canal da conta. Seguem as mesmas regras dos amigos: só valem
 * com conta confirmada, e o bloqueio vale para os dois sentidos.
 */
async function handleInviteMessage(ws, msg, context) {
  const { store, presence } = context
  if (!store) {
    result(ws, msg, false, 'Conta não está configurada neste servidor.')
    return
  }
  if (!ws.userId) {
    result(ws, msg, false, 'Entre na sua conta para convidar amigos.')
    return
  }

  const me = await store.userById(ws.userId)
  if (!me) {
    result(ws, msg, false, 'Entre novamente na sua conta.')
    return
  }

  switch (msg.type) {
    case 'invite-send':
      return sendInvite(ws, msg, me, context)
    case 'invite-accept':
      return acceptInvite(ws, msg, me, context)
    case 'invite-decline':
      return declineInvite(ws, msg, me, context)
  }
}

module.exports = { INVITE_TTL_MS, ROOM_INVITES_PER_HOUR, handleInviteMessage }
