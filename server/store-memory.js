'use strict'

const { FRIEND_CODE_LENGTH, randomCode } = require('./store')

/**
 * Banco em memória: o padrão de desenvolvimento e dos testes (bun test não pode
 * depender de Postgres) e o que sobe quando o banco de verdade está fora do ar.
 * As contas somem no restart, mas as salas continuam funcionando.
 */
function createMemoryStore() {
  /** @type {Map<string, any>} */
  const bySub = new Map()
  /** @type {Map<string, any>} */
  const byId = new Map()
  /** @type {Set<string>} */
  const codes = new Set()
  /** @type {Map<string, {userId: string, expiresAt: number}>} */
  const sessions = new Map()

  function freshCode() {
    for (;;) {
      const code = randomCode(FRIEND_CODE_LENGTH)
      if (!codes.has(code)) {
        codes.add(code)
        return code
      }
    }
  }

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
      return user
    },

    async createSession(userId, tokenHash, expiresAt) {
      sessions.set(String(tokenHash), { userId: String(userId), expiresAt: new Date(expiresAt).getTime() })
    },

    async sessionUser(tokenHash) {
      const key = String(tokenHash)
      const session = sessions.get(key)
      if (!session) return null
      if (session.expiresAt <= Date.now()) {
        sessions.delete(key)
        return null
      }
      return byId.get(session.userId) ?? null
    },

    async deleteSession(tokenHash) {
      sessions.delete(String(tokenHash))
    },

    async close() {
      // Nada aberto: a memória vai embora com o processo.
    },
  }
}

module.exports = { createMemoryStore }
