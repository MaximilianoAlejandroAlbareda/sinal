'use strict'

const { randomBytes } = require('node:crypto')

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const ROOM_CODE_LENGTH = 4
const FRIEND_CODE_LENGTH = 8

function randomCode(length) {
  const size = Math.max(1, Number(length) || ROOM_CODE_LENGTH)
  return [...randomBytes(size)].map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('')
}

function normalizeCode(value) {
  let out = ''
  for (const char of String(value ?? '').toUpperCase()) {
    if (CODE_ALPHABET.includes(char)) out += char
  }
  return out
}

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
