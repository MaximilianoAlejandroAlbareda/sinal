'use strict'

const { FRIEND_CODE_LENGTH, randomCode } = require('./store')

/**
 * Banco em memória: o padrão de desenvolvimento e dos testes (bun test não pode
 * depender de Postgres) e o que sobe quando o banco de verdade está fora do ar.
 * As contas somem no restart, mas as salas continuam funcionando.
 *
 * As amizades seguem aqui o mesmo contrato do Postgres (ver server/store.js): pedido
 * de amigo é um objeto com `expiresAt` em milissegundos, e amizade são duas linhas,
 * uma para cada lado.
 */
function createMemoryStore() {
  /** @type {Map<string, any>} */
  const bySub = new Map()
  /** @type {Map<string, any>} */
  const byId = new Map()
  /** @type {Map<string, any>} */
  const byCode = new Map()
  /** @type {Set<string>} */
  const codes = new Set()
  /** @type {Map<string, {userId: string, expiresAt: number}>} */
  const sessions = new Map()
  /** @type {Map<string, Set<string>>} */
  const friendships = new Map()
  /** @type {Map<string, Set<string>>} */
  const blocks = new Map()
  /** @type {Map<string, {id: string, fromId: string, toId: string, createdAt: number, expiresAt: number}>} */
  const requests = new Map()
  /** @type {Map<string, number[]>} */
  const invites = new Map()
  /** @type {Map<string, number[]>} */
  const roomInviteSends = new Map()
  /** @type {Map<string, {id: string, fromId: string, toId: string, fromName: string, roomCode: string, createdAt: number, expiresAt: number}>} */
  const roomInvites = new Map()
  let requestSeq = 0
  let roomInviteSeq = 0

  function freshCode() {
    for (;;) {
      const code = randomCode(FRIEND_CODE_LENGTH)
      if (!codes.has(code)) {
        codes.add(code)
        return code
      }
    }
  }

  const key = (value) => String(value)

  return {
    async upsertUser({ googleSub, email, name }) {
      const existing = bySub.get(String(googleSub))
      if (existing) {
        existing.email = email
        existing.name = name
        return existing
      }
      const user = { id: `u${byId.size + 1}`, code: freshCode(), name, email }
      bySub.set(String(googleSub), user)
      byId.set(user.id, user)
      byCode.set(user.code, user)
      return user
    },

    async userByCode(code) {
      return byCode.get(String(code)) ?? null
    },

    async userById(id) {
      return byId.get(key(id)) ?? null
    },

    async createSession(userId, tokenHash, expiresAt) {
      sessions.set(String(tokenHash), { userId: key(userId), expiresAt: new Date(expiresAt).getTime() })
    },

    async sessionUser(tokenHash) {
      const hashed = String(tokenHash)
      const session = sessions.get(hashed)
      if (!session) return null
      if (session.expiresAt <= Date.now()) {
        sessions.delete(hashed)
        return null
      }
      return byId.get(session.userId) ?? null
    },

    async deleteSession(tokenHash) {
      sessions.delete(String(tokenHash))
    },

    async areFriends(a, b) {
      return friendships.get(key(a))?.has(key(b)) ?? false
    },

    async addFriendship(a, b) {
      if (key(a) === key(b)) return
      for (const [from, to] of [[a, b], [b, a]]) {
        const list = friendships.get(key(from)) ?? new Set()
        list.add(key(to))
        friendships.set(key(from), list)
      }
    },

    async removeFriendship(a, b) {
      friendships.get(key(a))?.delete(key(b))
      friendships.get(key(b))?.delete(key(a))
    },

    async listFriendIds(userId) {
      return [...(friendships.get(key(userId)) ?? [])]
    },

    async createFriendRequest(fromId, toId, expiresAt, createdAt = new Date()) {
      const request = {
        id: `r${++requestSeq}`,
        fromId: key(fromId),
        toId: key(toId),
        createdAt: new Date(createdAt).getTime(),
        expiresAt: new Date(expiresAt).getTime(),
      }
      requests.set(request.id, request)
      return request
    },

    async friendRequestBetween(fromId, toId, now = Date.now()) {
      for (const request of requests.values()) {
        if (request.fromId === key(fromId) && request.toId === key(toId) && request.expiresAt > now) return request
      }
      return null
    },

    async friendRequestById(id) {
      return requests.get(String(id)) ?? null
    },

    async deleteFriendRequest(id) {
      requests.delete(String(id))
    },

    async deleteFriendRequestsBetween(a, b) {
      for (const [id, request] of requests) {
        const pair =
          (request.fromId === key(a) && request.toId === key(b)) ||
          (request.fromId === key(b) && request.toId === key(a))
        if (pair) requests.delete(id)
      }
    },

    async incomingFriendRequests(userId, now = Date.now()) {
      const list = []
      for (const request of requests.values()) {
        if (request.toId !== key(userId) || request.expiresAt <= now) continue
        const from = byId.get(request.fromId)
        if (from) list.push({ id: request.id, expiresAt: request.expiresAt, from })
      }
      return list
    },

    async outgoingFriendRequests(userId, now = Date.now()) {
      const list = []
      for (const request of requests.values()) {
        if (request.fromId !== key(userId) || request.expiresAt <= now) continue
        const to = byId.get(request.toId)
        if (to) list.push({ id: request.id, expiresAt: request.expiresAt, to })
      }
      return list
    },

    async pruneFriendRequests(now = Date.now()) {
      for (const [id, request] of requests) if (request.expiresAt <= now) requests.delete(id)
    },

    async countFriendInvites(userId, since) {
      const sentAt = invites.get(key(userId)) ?? []
      return sentAt.filter((at) => at > Number(since)).length
    },

    async recordFriendInvite(userId, at = new Date()) {
      // Guarda o envio com a data que veio: a janela de uma hora é aplicada na
      // contagem, e não no registro, para o teste poder olhar o limite de fora.
      const sentAt = invites.get(key(userId)) ?? []
      sentAt.push(new Date(at).getTime())
      invites.set(key(userId), sentAt)
    },

    async countRoomInvites(userId, since) {
      const sentAt = roomInviteSends.get(key(userId)) ?? []
      return sentAt.filter((at) => at > Number(since)).length
    },

    async recordRoomInvite(userId, at = new Date()) {
      // Mesma regra do convite de amigo: guarda o envio cru, e a janela é aplicada
      // na contagem.
      const sentAt = roomInviteSends.get(key(userId)) ?? []
      sentAt.push(new Date(at).getTime())
      roomInviteSends.set(key(userId), sentAt)
    },

    async createRoomInvite({ fromId, toId, fromName, roomCode, createdAt, expiresAt }) {
      const created = new Date(createdAt ?? Date.now()).getTime()
      const expires = new Date(expiresAt).getTime()
      // Um convite por dupla e sala: convidar de novo renova o prazo em vez de empilhar
      // dois cartões iguais na tela de quem recebe.
      for (const existing of roomInvites.values()) {
        if (
          existing.fromId === key(fromId) &&
          existing.toId === key(toId) &&
          existing.roomCode === String(roomCode)
        ) {
          existing.fromName = String(fromName)
          existing.createdAt = created
          existing.expiresAt = expires
          return existing
        }
      }
      const invite = {
        id: `i${++roomInviteSeq}`,
        fromId: key(fromId),
        toId: key(toId),
        fromName: String(fromName),
        roomCode: String(roomCode),
        createdAt: created,
        expiresAt: expires,
      }
      roomInvites.set(invite.id, invite)
      return invite
    },

    async roomInviteById(id) {
      return roomInvites.get(String(id)) ?? null
    },

    async deleteRoomInvite(id) {
      roomInvites.delete(String(id))
    },

    async deleteRoomInvitesBetween(a, b) {
      for (const [id, invite] of roomInvites) {
        const pair =
          (invite.fromId === key(a) && invite.toId === key(b)) ||
          (invite.fromId === key(b) && invite.toId === key(a))
        if (pair) roomInvites.delete(id)
      }
    },

    async incomingRoomInvites(userId, now = Date.now()) {
      const list = []
      for (const invite of roomInvites.values()) {
        if (invite.toId !== key(userId) || invite.expiresAt <= now) continue
        const from = byId.get(invite.fromId)
        if (from) {
          list.push({
            id: invite.id,
            roomCode: invite.roomCode,
            fromName: invite.fromName,
            expiresAt: invite.expiresAt,
            from,
          })
        }
      }
      return list
    },

    async pruneRoomInvites(now = Date.now()) {
      for (const [id, invite] of roomInvites) if (invite.expiresAt <= now) roomInvites.delete(id)
    },

    async isFriendBlocked(a, b) {
      return (blocks.get(key(a))?.has(key(b)) ?? false) || (blocks.get(key(b))?.has(key(a)) ?? false)
    },

    async addFriendBlock(userId, blockedId) {
      const list = blocks.get(key(userId)) ?? new Set()
      list.add(key(blockedId))
      blocks.set(key(userId), list)
    },

    async removeFriendBlock(userId, blockedId) {
      blocks.get(key(userId))?.delete(key(blockedId))
    },

    async listBlockedIds(userId) {
      return [...(blocks.get(key(userId)) ?? [])]
    },

    async close() {
      // Nada aberto: a memória vai embora com o processo.
    },
  }
}

module.exports = { createMemoryStore }
