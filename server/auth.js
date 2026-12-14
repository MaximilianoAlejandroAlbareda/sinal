'use strict'

const { createHash, createPublicKey, randomBytes, verify: verifySignature } = require('node:crypto')

const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs'
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com']
const CLOCK_SKEW_MS = 60_000
const JWKS_TTL_MS = 60 * 60 * 1000
const FORCE_REFRESH_MS = 30_000
const SESSION_TTL_MS = 180 * 24 * 60 * 60 * 1000

function decodeBase64Url(value) {
  return Buffer.from(String(value).replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

function encodeBase64Url(buffer) {
  return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function parseJwt(token) {
  const parts = String(token || '').split('.')
  if (parts.length !== 3) throw new Error('Token com formato inválido.')
  let header
  let payload
  try {
    header = JSON.parse(decodeBase64Url(parts[0]).toString('utf8'))
    payload = JSON.parse(decodeBase64Url(parts[1]).toString('utf8'))
  } catch {
    throw new Error('Token com formato inválido.')
  }
  return { header, payload, signed: `${parts[0]}.${parts[1]}`, signature: decodeBase64Url(parts[2]) }
}

async function fetchJson(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`O Google respondeu ${response.status} ao JWKS.`)
  return response.json()
}

function createVerifier(options = {}) {
  const clientId = options.clientId
  if (!clientId) throw new Error('createVerifier precisa do clientId.')
  const jwksUrl = options.jwksUrl || JWKS_URL
  const loadJwks = options.fetchJson || fetchJson

  let keys = new Map()
  let fetchedAt = 0
  let lastAttempt = 0
  let inflight = null

  function refresh() {
    if (inflight) return inflight
    lastAttempt = Date.now()
    inflight = (async () => {
      const answer = await loadJwks(jwksUrl)
      const fresh = new Map()
      for (const item of [...(answer?.keys || [])]) {
        if (!item?.kid || item.kty !== 'RSA' || !item.n || !item.e) continue
        try {
          fresh.set(item.kid, createPublicKey({ key: { kty: 'RSA', n: item.n, e: item.e }, format: 'jwk' }))
        } catch {
        }
      }
      keys = fresh
      fetchedAt = Date.now()
    })().finally(() => {
      inflight = null
    })
    return inflight
  }

  async function keyFor(kid) {
    const cached = keys.get(kid)
    if (cached && Date.now() - fetchedAt < JWKS_TTL_MS) return cached
    if (Date.now() - lastAttempt < FORCE_REFRESH_MS) {
      if (inflight) await inflight
      return keys.get(kid) || null
    }
    await refresh()
    return keys.get(kid) || null
  }

  return async function verifyIdToken(token) {
    const { header, payload, signed, signature } = parseJwt(token)
    if (header.alg !== 'RS256') throw new Error('Token não é RS256.')

    const key = await keyFor(String(header.kid || ''))
    if (!key) throw new Error('Chave do token desconhecida.')
    if (!verifySignature('RSA-SHA256', Buffer.from(signed), key, signature)) throw new Error('Assinatura inválida.')

    if (!ISSUERS.includes(payload.iss)) throw new Error('Emissor inesperado.')
    const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
    if (!audience.includes(clientId)) throw new Error('Token de outro app.')
    if (typeof payload.exp !== 'number' || payload.exp * 1000 + CLOCK_SKEW_MS < Date.now()) {
      throw new Error('Token vencido.')
    }
    if (payload.email_verified === false) throw new Error('E-mail do Google não verificado.')
    if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('Token sem identidade.')
    if (typeof payload.email !== 'string' || !payload.email) throw new Error('Token sem e-mail.')

    return {
      sub: payload.sub,
      email: payload.email,
      name: String(payload.name || payload.email.split('@')[0]).trim() || 'Convidado',
    }
  }
}

function newSessionToken() {
  return encodeBase64Url(randomBytes(32))
}

function sessionHash(token) {
  return createHash('sha256').update(String(token)).digest('hex')
}

function sessionExpiry(now = Date.now()) {
  return new Date(now + SESSION_TTL_MS)
}

module.exports = {
  SESSION_TTL_MS,
  createVerifier,
  newSessionToken,
  sessionExpiry,
  sessionHash,
}
