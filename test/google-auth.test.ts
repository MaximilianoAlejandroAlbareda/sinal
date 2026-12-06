import { describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { buildAuthUrl, exchangeCode, receive, signIn } from '../electron/google-auth.js'

const CONFIG = { clientId: 'cliente-de-teste.apps.googleusercontent.com', clientSecret: 'segredo-de-teste' }

function challengeFor(verifier: string) {
  return createHash('sha256').update(verifier).digest('base64url')
}

/**
 * Navegador de mentira: lê o endereço que o app abriu e chama o loopback de volta,
 * como o Google faria depois do consentimento. É o que deixa o fluxo inteiro rodar
 * sem abrir janela e sem falar com o Google.
 */
function fakeBrowser(answer: (redirectUri: string, state: string) => string) {
  const opened: string[] = []
  return {
    opened,
    open: async (raw: string) => {
      opened.push(raw)
      const target = new URL(raw)
      const redirectUri = target.searchParams.get('redirect_uri') || ''
      const state = target.searchParams.get('state') || ''
      const reply = await fetch(answer(redirectUri, state))
      await reply.text()
    },
  }
}

const goodAnswer = (redirectUri: string, state: string) => `${redirectUri}/?code=codigo-bom&state=${state}`

describe('endereço de consentimento', () => {
  it('pede PKCE S256, state e as três permissões de identidade', () => {
    const url = new URL(
      buildAuthUrl({
        clientId: CONFIG.clientId,
        redirectUri: 'http://127.0.0.1:49152',
        state: 'estado-1',
        verifier: 'verifier-123',
      }),
    )

    expect(`${url.origin}${url.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(url.searchParams.get('client_id')).toBe(CONFIG.clientId)
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:49152')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('scope')).toBe('openid email profile')
    expect(url.searchParams.get('code_challenge')).toBe(challengeFor('verifier-123'))
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('state')).toBe('estado-1')
    // Sem select_account o navegador pula a escolha e entra com a última conta usada.
    expect(url.searchParams.get('prompt')).toBe('select_account')
  })
})

describe('loopback do login', () => {
  it('recebe o código na porta que foi para o Google', async () => {
    const browser = fakeBrowser(goodAnswer)
    const answer = await receive({
      state: 'estado-1',
      verifier: 'v',
      clientId: CONFIG.clientId,
      openExternal: browser.open,
    })

    expect(answer.code).toBe('codigo-bom')
    expect(answer.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    // A mesma porta que o app abriu é a que o token precisa repetir.
    expect(browser.opened[0]).toContain(encodeURIComponent(answer.redirectUri))
  })

  it('recusa resposta com state de outro login', async () => {
    const browser = fakeBrowser((redirectUri: string) => `${redirectUri}/?code=codigo-bom&state=outro-estado`)
    await expect(
      receive({ state: 'estado-1', verifier: 'v', clientId: CONFIG.clientId, openExternal: browser.open }),
    ).rejects.toThrow('A resposta do Google não confere com este login.')
  })

  it('recusa resposta sem código e avisa quando o login é cancelado', async () => {
    const semCodigo = fakeBrowser((redirectUri: string, state: string) => `${redirectUri}/?state=${state}`)
    await expect(
      receive({ state: 'estado-1', verifier: 'v', clientId: CONFIG.clientId, openExternal: semCodigo.open }),
    ).rejects.toThrow('A resposta do Google não confere com este login.')

    const cancelado = fakeBrowser((redirectUri: string) => `${redirectUri}/?error=access_denied`)
    await expect(
      receive({ state: 'estado-1', verifier: 'v', clientId: CONFIG.clientId, openExternal: cancelado.open }),
    ).rejects.toThrow('O login foi cancelado.')
  })

  it('repassa a falha de quem abre o navegador', async () => {
    await expect(
      receive({
        state: 'estado-1',
        verifier: 'v',
        clientId: CONFIG.clientId,
        openExternal: () => {
          throw new Error('não foi possível abrir o navegador')
        },
      }),
    ).rejects.toThrow('não foi possível abrir o navegador')
  })
})

describe('login completo', () => {
  it('troca o código pelo ID token repetindo o redirect_uri e o verifier', async () => {
    const browser = fakeBrowser(goodAnswer)
    let captured: { url: string; body: URLSearchParams } | null = null
    const fetchImpl = async (url: string, init: any) => {
      captured = { url, body: init.body as URLSearchParams }
      return new Response(JSON.stringify({ id_token: 'id-token-do-google' }), { status: 200 })
    }

    const result = await signIn({ config: CONFIG, openExternal: browser.open, fetchImpl: fetchImpl as never })

    expect(result).toEqual({ idToken: 'id-token-do-google' })
    expect(captured).not.toBeNull()
    expect(captured!.url).toBe('https://oauth2.googleapis.com/token')
    const body = captured!.body
    expect(body.get('grant_type')).toBe('authorization_code')
    expect(body.get('code')).toBe('codigo-bom')
    expect(body.get('client_id')).toBe(CONFIG.clientId)
    expect(body.get('client_secret')).toBe(CONFIG.clientSecret)
    expect(body.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)

    // O desafio que o Google viu tem de casar com o verifier mandado na troca:
    // é isso que impede outro app de usar o código interceptado.
    const verifier = body.get('code_verifier') || ''
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const sent = new URL(browser.opened[0])
    expect(sent.searchParams.get('code_challenge')).toBe(challengeFor(verifier))
  })

  it('mostra o motivo quando o Google recusa a troca', async () => {
    const fetchImpl = async () => ({
      ok: false,
      json: async () => ({ error: 'invalid_grant', error_description: 'Código inválido.' }),
    })

    await expect(
      exchangeCode({
        config: CONFIG,
        code: 'codigo-bom',
        redirectUri: 'http://127.0.0.1:1234',
        verifier: 'v',
        fetchImpl: fetchImpl as never,
      }),
    ).rejects.toThrow('Código inválido.')
  })

  it('não aceita resposta sem id_token nem corpo que não é JSON', async () => {
    await expect(
      exchangeCode({
        config: CONFIG,
        code: 'c',
        redirectUri: 'http://127.0.0.1:1234',
        verifier: 'v',
        fetchImpl: (async () => ({ ok: true, json: async () => ({}) })) as never,
      }),
    ).rejects.toThrow('O Google não confirmou o login.')

    await expect(
      exchangeCode({
        config: CONFIG,
        code: 'c',
        redirectUri: 'http://127.0.0.1:1234',
        verifier: 'v',
        fetchImpl: (async () => ({
          ok: false,
          json: async () => {
            throw new Error('sem json')
          },
        })) as never,
      }),
    ).rejects.toThrow('O Google não confirmou o login.')
  })

  it('não abre o navegador sem configuração no build', async () => {
    const browser = fakeBrowser(goodAnswer)
    await expect(signIn({ config: null, openExternal: browser.open })).rejects.toThrow(
      'Entrar com o Google não está configurado neste build.',
    )
    await expect(
      signIn({ config: { clientId: CONFIG.clientId, clientSecret: '' }, openExternal: browser.open }),
    ).rejects.toThrow('Falta o client secret do app Google neste build.')
    // Recusou antes de abrir qualquer coisa.
    expect(browser.opened).toHaveLength(0)
  })
})
