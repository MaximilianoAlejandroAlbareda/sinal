import { useEffect, useState } from 'react'
import WindowControls from '../components/WindowControls'
import Changelog from '../components/Changelog'
import { extractCode, randomCode } from '../lib/roomRoute'
import type { Account } from '../lib/identity'

// Marca do app: barras de alturas diferentes, como uma onda de sinal, no lugar do
// quadrado com ponto. Os pares são [x, altura] dentro de uma caixa de 28x28 e as
// barras ficam centradas na vertical.
export function Logo() {
  const bars: [number, number][] = [
    [1, 12],
    [5, 17],
    [9, 12],
    [13, 5],
    [17, 7],
    [21, 14],
    [25, 20],
  ]

  return (
    <span className="logo">
      <svg className="logo-mark" viewBox="0 0 28 28" aria-hidden="true">
        {bars.map(([x, height]) => (
          <rect key={x} x={x} y={14 - height / 2} width={2} height={height} rx={1} fill="currentColor" />
        ))}
      </svg>
      <span className="logo-text">SINAL</span>
    </span>
  )
}

type HomeProps = {
  /** Conta do app desktop; null sem login (e no navegador não existe). */
  account?: Account | null
  /** Login pelo navegador; undefined no navegador, onde não há conta. */
  onSignIn?: () => Promise<unknown>
  onSignOut?: () => Promise<void>
}

export default function Home({ account = null, onSignIn, onSignOut }: HomeProps) {
  const [name, setName] = useState(() => localStorage.getItem('sinal:nome') ?? '')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [authError, setAuthError] = useState('')

  // Logado, o nome da conta só preenche o nome da sala quando ele ainda está
  // vazio: quem já escolheu um nome não tem o dele trocado pela conta.
  useEffect(() => {
    if (!account) return
    const fallback = account.name.trim().slice(0, 24)
    if (!fallback) return
    setName((current) => (current.trim() ? current : fallback))
    if (!localStorage.getItem('sinal:nome')) localStorage.setItem('sinal:nome', fallback)
  }, [account])

  function remember(value: string) {
    const clean = value.trim().slice(0, 24)
    if (!clean) {
      setError('Digite seu nome para começar.')
      return null
    }
    localStorage.setItem('sinal:nome', clean)
    setError('')
    return clean
  }

  function createRoom() {
    if (!remember(name)) return
    location.hash = `#/sala/${randomCode()}?host=1`
  }

  function joinRoom() {
    if (!remember(name)) return
    const parsed = extractCode(code)
    if (parsed.length < 4) {
      setError('Informe o código da sala ou cole o link recebido.')
      return
    }
    location.hash = `#/sala/${parsed}`
  }

  async function signIn() {
    if (!onSignIn) return
    setBusy(true)
    setAuthError('')
    try {
      await onSignIn()
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Não foi possível entrar.')
    } finally {
      setBusy(false)
    }
  }

  async function signOut() {
    if (!onSignOut) return
    setBusy(true)
    setAuthError('')
    try {
      await onSignOut()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="home">
      <div className="home-bg" aria-hidden="true" />
      {/* No desktop a janela não tem barra de título: sem esta faixa a tela inicial
          não teria onde ser agarrada — só dava para arrastar o app dentro da sala. */}
      <div className="home-drag" aria-hidden="true" />
      <WindowControls className="home-controls" />
      <div className="home-inner">
        <Logo />

        <h1 className="home-title">
          Compartilhe sua tela.
          <br />
          <span>Jogue junto.</span>
        </h1>
        <p className="home-subtitle">
          Abra uma sala, mande o link e transmita seu jogo ou sua tela. Conexão direta entre vocês,
          som do aplicativo e várias transmissões ao mesmo tempo.
        </p>

        <div className="card">
          <label className="field">
            <span>Seu nome</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="como os outros vão te ver"
              maxLength={24}
              autoFocus
            />
          </label>

          <button className="button primary large" onClick={createRoom}>
            Criar uma sala
          </button>

          <div className="divider">
            <span>ou entre em uma sala</span>
          </div>

          <div className="join-row">
            <input
              value={code}
              onChange={(event) => setCode(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') joinRoom()
              }}
              placeholder="Código ou link da sala"
              className="code-input"
            />
            <button className="button" onClick={joinRoom}>
              Entrar
            </button>
          </div>

          {error && <p className="field-error">{error}</p>}

          {/* Conta abaixo do código da sala de propósito: ela é opcional, e o
              bloco não pode sugerir que criar ou entrar dependa de login. */}
          {(onSignIn || account) && (
            <div className="account">
              {account ? (
                <>
                  <p className="account-text">
                    Você entrou como <strong>{account.name}</strong>.
                  </p>
                  <button type="button" className="button ghost small" onClick={signOut} disabled={busy}>
                    Sair
                  </button>
                </>
              ) : (
                <>
                  <p className="account-text">
                    Entre com o Google para ter amigos e ver quem está online. Sem conta, criar e entrar
                    na sala continuam iguais.
                  </p>
                  <button type="button" className="button ghost small" onClick={signIn} disabled={busy}>
                    {busy ? 'Abrindo o navegador…' : 'Entrar com Google'}
                  </button>
                </>
              )}
            </div>
          )}

          {authError && <p className="field-error">{authError}</p>}
        </div>

        <ul className="features">
          <li>
            <strong>P2P</strong> direto entre vocês
          </li>
          <li>
            <strong>Som do aplicativo</strong> no app desktop
          </li>
          <li>
            <strong>Sem conta</strong>, só o código da sala
          </li>
        </ul>

        <Changelog />
      </div>
    </div>
  )
}
