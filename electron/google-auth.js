'use strict'

// Login com Google no app desktop sem biblioteca: o cliente "Desktop app" do Google
// usa loopback (http://127.0.0.1:<porta livre>) com PKCE. O navegador do sistema
// faz o login e devolve o código para esta máquina; o app troca o código pelo
// id_token e guarda só ele. Nada de refresh token: quem mantém a sessão é o nosso
// servidor, com um token opaco próprio.
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomBytes } = require('node:crypto')
const { shell } = require('electron')

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
// 5 minutos: tempo de sobra para escolher a conta e digitar a senha; depois disso
// o navegador fica aberto à toa e o login pendurado.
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

/**
 * Client id/secret do "Desktop app". No pacote eles vêm de
 * electron/google-config.json, gerado por scripts/package.mjs; em desenvolvimento,
 * das variáveis de ambiente.
 */
function readConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(__dirname, 'google-config.json'), 'utf8'))
    if (parsed && parsed.clientId) return parsed
  } catch {
    // Sem arquivo é o desenvolvimento: cai nas variáveis.
  }
  const clientId = process.env.GOOGLE_CLIENT_ID || ''
  if (!clientId) return null
  return { clientId, clientSecret: process.env.GOOGLE_CLIENT_SECRET || '' }
}

/**
 * Espera o retorno do navegador numa porta livre do loopback e devolve o código
 * junto do redirect_uri. A porta faz parte do redirect_uri, então o endereço só
 * existe depois de a porta ser sorteada — e o Google aceita qualquer porta no
 * loopback, desde que bata com a do token.
 */
function receive(state, verifier) {
  const challenge = base64url(createHash('sha256').update(verifier).digest())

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
      const config = readConfig()
      const redirectUri = `http://127.0.0.1:${server.address().port}`
      const target = new URL(AUTH_URL)
      target.search = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid email profile',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        prompt: 'select_account',
      }).toString()
      shell.openExternal(target.toString()).catch((err) => finish(reject, err))
    })
  })
}

/**
 * Abre o navegador, espera o código e o troca pelo ID token do Google.
 * @returns {Promise<{idToken: string}>}
 */
async function signIn() {
  const config = readConfig()
  if (!config) throw new Error('Entrar com o Google não está configurado neste build.')
  if (!config.clientSecret) throw new Error('Falta o client secret do app Google neste build.')

  // PKCE: o código só vale junto do verifier, que fica nesta máquina. O client
  // secret do app desktop não é confidencial (a própria doc do Google diz isso),
  // então quem protege o código de outro app é o verifier.
  const verifier = base64url(randomBytes(32))
  const state = base64url(randomBytes(16))

  const answer = await receive(state, verifier)

  const body = new URLSearchParams({
    code: answer.code,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: answer.redirectUri,
    grant_type: 'authorization_code',
    code_verifier: verifier,
  })
  const response = await fetch(TOKEN_URL, {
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

module.exports = { signIn }
