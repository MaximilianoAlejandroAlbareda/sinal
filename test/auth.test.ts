import { describe, expect, it } from 'bun:test'
import { generateKeyPairSync, sign as signPayload } from 'node:crypto'
import { createVerifier, newSessionToken, SESSION_TTL_MS, sessionExpiry, sessionHash } from '../server/auth.js'
import { Presence } from '../server/presence.js'
import { createMemoryStore } from '../server/store-memory.js'
import { FRIEND_CODE_LENGTH, normalizeCode, randomCode } from '../server/store.js'

// Chave de teste no lugar da do Google: o verificador só vê o JWKS que recebe,
// então dá para assinar um token de mentira com a mesma forma do de verdade.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const kid = 'chave-de-teste'
const CLIENT = 'cliente-de-teste'
const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' }] }

function tokenFor(claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}) {
  const head = Buffer.from(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT', ...header })).toString('base64url')
  const body = Buffer.from(
    JSON.stringify({
      iss: 'https://accounts.google.com',
      aud: CLIENT,
      sub: 'google-1',
      email: 'ana@exemplo.com',
      email_verified: true,
      name: 'Ana',
      exp: Math.floor(Date.now() / 1000) + 60,
      iat: Math.floor(Date.now() / 1000),
      ...claims,
    }),
  ).toString('base64url')
  const signature = signPayload('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url')
  return `${head}.${body}.${signature}`
}

describe('ID token do Google', () => {
  it('confere a assinatura e devolve a identidade', async () => {
    let fetches = 0
    const verify = createVerifier({
      clientId: CLIENT,
      fetchJson: async () => {
        fetches += 1
        return jwks
      },
    })

    expect(await verify(tokenFor())).toMatchObject({ sub: 'google-1', email: 'ana@exemplo.com', name: 'Ana' })
    // A segunda vez usa a chave em cache: sem busca nova no JWKS a cada login.
    expect(await verify(tokenFor())).toMatchObject({ sub: 'google-1' })
    expect(fetches).toBe(1)
  })

  it('recusa token de outro app, emissor errado, vencido e assinatura trocada', async () => {
    const verify = createVerifier({ clientId: CLIENT, fetchJson: async () => jwks })

    await expect(verify(tokenFor({ aud: 'outro-app' }))).rejects.toThrow('Token de outro app')
    await expect(verify(tokenFor({ iss: 'https://exemplo.com' }))).rejects.toThrow('Emissor inesperado')
    await expect(verify(tokenFor({ exp: Math.floor(Date.now() / 1000) - 120 }))).rejects.toThrow('Token vencido')
    await expect(verify('sem-formato')).rejects.toThrow()

    const [head, body] = tokenFor().split('.')
    const forged = signPayload('RSA-SHA256', Buffer.from('outro-token'), privateKey).toString('base64url')
    await expect(verify(`${head}.${body}.${forged}`)).rejects.toThrow('Assinatura inválida')
  })

  it('recusa token com chave que não está no JWKS', async () => {
    const verify = createVerifier({ clientId: CLIENT, fetchJson: async () => jwks })
    await expect(verify(tokenFor({}, { kid: 'outra-chave' }))).rejects.toThrow('Chave do token desconhecida')
  })
})

describe('sessão opaca', () => {
  it('guarda só o hash, respeita a validade e o logout', async () => {
    const store = createMemoryStore()
    const user = await store.upsertUser({ googleSub: 'g1', email: 'ana@exemplo.com', name: 'Ana' })
    expect(user.code).toHaveLength(FRIEND_CODE_LENGTH)

    const token = newSessionToken()
    await store.createSession(user.id, sessionHash(token), sessionExpiry())
    expect(await store.sessionUser(sessionHash(token))).toMatchObject({ id: user.id })
    expect(await store.sessionUser(sessionHash('outro-token'))).toBeNull()

    await store.deleteSession(sessionHash(token))
    expect(await store.sessionUser(sessionHash(token))).toBeNull()

    // Vencida some sozinha na leitura, em vez de ficar para sempre na tabela.
    await store.createSession(user.id, sessionHash(token), new Date(Date.now() - 1000))
    expect(await store.sessionUser(sessionHash(token))).toBeNull()

    expect(newSessionToken()).not.toBe(token)
    expect(sessionHash(token)).not.toBe(token)
    expect(sessionExpiry().getTime()).toBeGreaterThan(Date.now() + SESSION_TTL_MS - 5000)
  })

  it('a mesma conta do Google mantém o id e o código de amigo', async () => {
    const store = createMemoryStore()
    const first = await store.upsertUser({ googleSub: 'g2', email: 'bia@exemplo.com', name: 'Bia' })
    const second = await store.upsertUser({ googleSub: 'g2', email: 'bia@exemplo.com', name: 'Bia nova' })
    expect(second.id).toBe(first.id)
    expect(second.code).toBe(first.code)
    expect(second.name).toBe('Bia nova')
  })
})

describe('códigos', () => {
  it('usa o alfabeto sem 0/O/1/I e normaliza o que foi digitado', () => {
    const code = randomCode(FRIEND_CODE_LENGTH)
    expect(code).toHaveLength(FRIEND_CODE_LENGTH)
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]+$/)
    expect(normalizeCode(' abcd-efgh ')).toBe('ABCDEFGH')
    expect(normalizeCode('a0o1i')).toBe('A')
  })
})

describe('presença', () => {
  it('conta por pessoa e sobrevive a duas janelas', () => {
    const presence = new Presence()
    const first = {}
    const second = {}
    presence.add('u1', first)
    presence.add('u1', second)
    expect(presence.isOnline('u1')).toBe(true)

    presence.remove('u1', first)
    expect(presence.isOnline('u1')).toBe(true)

    presence.remove('u1', second)
    expect(presence.isOnline('u1')).toBe(false)
    expect(presence.onlineAmong(['u1', 'u2'])).toEqual([])
  })
})
