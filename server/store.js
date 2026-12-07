'use strict'

const { randomBytes } = require('node:crypto')

/**
 * Interface do banco. As duas implementações (store-memory e store-pg) são
 * intercambiáveis, e o servidor não sabe qual está em uso:
 *
 *   upsertUser({ googleSub, email, name }) -> Promise<user>
 *   userByCode(code), userById(id) -> Promise<user | null>
 *   createSession(userId, tokenHash, expiresAt) -> Promise<void>
 *   sessionUser(tokenHash) -> Promise<user | null>   (só sessão ainda válida)
 *   deleteSession(tokenHash) -> Promise<void>
 *   close() -> Promise<void>
 *
 * Amizade (as regras ficam em server/friends.js, não aqui):
 *
 *   areFriends(a, b), addFriendship(a, b), removeFriendship(a, b)
 *   listFriendIds(userId) -> Promise<string[]>
 *   createFriendRequest(fromId, toId, expiresAt, createdAt)
 *   friendRequestBetween(fromId, toId, now), friendRequestById(id)
 *   deleteFriendRequest(id), deleteFriendRequestsBetween(a, b)
 *   incomingFriendRequests(userId, now), outgoingFriendRequests(userId, now)
 *   pruneFriendRequests(now)
 *   countFriendInvites(userId, since), recordFriendInvite(userId, at)
 *   isFriendBlocked(a, b), addFriendBlock(a, b), removeFriendBlock(a, b), listBlockedIds(userId)
 *
 * Convite de sala (a fila de 24 horas que o app mostra como cartão de aceitar/recusar):
 *
 *   createRoomInvite({fromId, toId, fromName, roomCode, createdAt, expiresAt})
 *   roomInviteById(id), deleteRoomInvite(id), deleteRoomInvitesBetween(a, b)
 *   incomingRoomInvites(userId, now) -> Promise<[{id, roomCode, fromName, expiresAt, from}]>
 *   pruneRoomInvites(now)
 *   countRoomInvites(userId, since), recordRoomInvite(userId, at)
 *
 * Pedido de amigo é { id, fromId, toId, createdAt, expiresAt } com as datas em
 * milissegundos nos dois stores. Convite de sala é o mesmo acrescido de `fromName` e
 * `roomCode`; `fromName` é o nome que a pessoa tinha na sala na hora do convite.
 *
 * user = { id, code, name, email }. O `id` pode vir número (bigint do Postgres)
 * ou texto (memória); quem compara usa String() dos dois lados.
 */

// Alfabeto sem 0/O/1/I: o código é lido em voz alta e digitado à mão.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
// Sala = 4 caracteres (efêmera); código de amigo = 8, porque é permanente e
// precisa de espaço para não colidir entre contas.
const ROOM_CODE_LENGTH = 4
const FRIEND_CODE_LENGTH = 8

// 256 / 32 dá resto zero, então o `%` não favorece nenhuma letra.
function randomCode(length) {
  const size = Math.max(1, Number(length) || ROOM_CODE_LENGTH)
  return [...randomBytes(size)].map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('')
}

/** Tira hífen, espaço e minúscula: é o que chega colado de um link ou digitado. */
function normalizeCode(value) {
  let out = ''
  for (const char of String(value ?? '').toUpperCase()) {
    if (CODE_ALPHABET.includes(char)) out += char
  }
  return out
}

/** O que vai para o cliente: nada de e-mail nem de id interno cru. */
function toPublicUser(user) {
  return {
    id: String(user.id),
    code: String(user.code || ''),
    name: String(user.name || ''),
  }
}

module.exports = {
  CODE_ALPHABET,
  FRIEND_CODE_LENGTH,
  ROOM_CODE_LENGTH,
  normalizeCode,
  randomCode,
  toPublicUser,
}
