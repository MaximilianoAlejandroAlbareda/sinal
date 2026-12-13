'use strict'

const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomBytes } = require('node:crypto')

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SCOPE = 'openid email profile'
const TIMEOUT_MS = 5 * 60 * 1000

const ANSWER_HTML = `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>Sinal</title></head>
<body style="margin:0;display:grid;place-items:center;height:100vh;background:#000;color:#f5f5f7;font-family:'Segoe UI',system-ui,sans-serif">
  <div style="text-align:center">
    <p style="font-size:20px;font-weight:600">Pronto.</p>
    <p style="color:#8a8a93">Pode voltar para o Sinal.</p>
  </div>
</body>
</html>`

function base64url(buffer) {
  return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function readEnvFile() {
  if (!process.versions.electron) return {}
  try {
    const text = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8')
    const found = {}
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*(GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET)\s*=\s*(.*)$/.exec(line)
      if (match) found[match[1]] = match[2].trim().replace(/^['"]|['"]$/g, '')
    }
    return found
  } catch {
    return {}
  }
}

function readConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(__dirname, 'google-config.json'), 'utf8'))
    if (parsed && parsed.clientId) return parsed
  } catch {
  }
  const fileEnv = readEnvFile()
  const clientId = process.env.GOOGLE_CLIENT_ID || fileEnv.GOOGLE_CLIENT_ID || ''
  if (!clientId) return null
  return { clientId, clientSecret: process.env.GOOGLE_CLIENT_SECRET || fileEnv.GOOGLE_CLIENT_SECRET || '' }
}

function openInBrowser(url) {
  const { shell } = require('electron')
  return shell.openExternal(url)
}

function buildAuthUrl({ clientId, redirectUri, state, verifier }) {
  const target = new URL(AUTH_URL)
  target.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPE,
    code_challenge: base64url(createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
    state,
    prompt: 'select_account',
  }).toString()
  return target.toString()
}

function receive({ state, verifier, clientId, openExternal = openInBrowser }) {
  return new Promise((resolve, reject) => {
    let done = false
    const finish = (fn, value) => {
      if (done) return
      done = true
      clearTimeout(timer)
      server.close()
      fn(value)
    }

    const server = http.createServer((request, response) => {
      const url = new URL(request.url || '/', 'http://127.0.0.1')
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(ANSWER_HTML)
      if (done) return

      const denied = url.searchParams.get('error')
      const code = url.searchParams.get('code')
      if (denied) {
        finish(reject, new Error('O login foi cancelado.'))
        return
      }
      if (url.searchParams.get('state') !== state || !code) {
        finish(reject, new Error('A resposta do Google não confere com este login.'))
        return
      }
      finish(resolve, { code, redirectUri: `http://127.0.0.1:${server.address().port}` })
    })

    const timer = setTimeout(() => finish(reject, new Error('O login demorou demais.')), TIMEOUT_MS)
    server.on('error', (err) => finish(reject, err))
    server.listen(0, '127.0.0.1', () => {
      const redirectUri = `http://127.0.0.1:${server.address().port}`
      const target = buildAuthUrl({ clientId, redirectUri, state, verifier })
      Promise.resolve()
        .then(() => openExternal(target))
        .catch((err) => finish(reject, err))
    })
  })
}

async function exchangeCode({ config, code, redirectUri, verifier, fetchImpl = fetch }) {
  const body = new URLSearchParams({
    code,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
    code_verifier: verifier,
  })
  const response = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data?.id_token) {
    throw new Error((data && data.error_description) || 'O Google não confirmou o login.')
  }
  return { idToken: data.id_token }
}

async function signIn(options = {}) {
  const config = options.config === undefined ? readConfig() : options.config
  if (!config) throw new Error('Entrar com o Google não está configurado neste build.')
  if (!config.clientSecret) throw new Error('Falta o client secret do app Google neste build.')

  const verifier = base64url(randomBytes(32))
  const state = base64url(randomBytes(16))

  const answer = await receive({ state, verifier, clientId: config.clientId, openExternal: options.openExternal })
  return exchangeCode({
    config,
    code: answer.code,
    redirectUri: answer.redirectUri,
    verifier,
    fetchImpl: options.fetchImpl,
  })
}

module.exports = { signIn, readConfig, buildAuthUrl, receive, exchangeCode }
