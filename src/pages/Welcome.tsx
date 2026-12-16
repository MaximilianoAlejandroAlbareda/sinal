import { useState } from 'react'
import WindowControls from '../components/WindowControls'
import Logo from '../components/Logo'
import type { Account } from '../lib/identity'

type Props = {
  onSignIn?: () => Promise<Account>
  onDone: (name: string) => void
}

export default function Welcome({ onSignIn, onDone }: Props) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function finish(value: string) {
    const clean = value.trim().slice(0, 24)
    if (!clean) {
      setError('Digite seu nome para começar.')
      return
    }
    onDone(clean)
  }

  async function signIn() {
    if (!onSignIn) return
    setBusy(true)
    setError('')
    try {
      const account = await onSignIn()
      finish(name.trim() || account.name)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível entrar.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="home">
      <div className="home-bg" aria-hidden="true" />
      <div className="home-drag" aria-hidden="true" />
      <WindowControls className="home-controls" />

      <div className="home-stage">
        <header className="home-top">
          <Logo />
        </header>

        <main className="home-main">
          <div className="welcome-body">
            <div className="welcome-copy">
              <h1>
                Compartilhe sua tela.
                <br />
                <span>Jogue junto.</span>
              </h1>
              <p className="welcome-lead">
                Crie uma sala, mande o link e transmita em segundos. Quem assiste entra pelo navegador.
              </p>
              <div className="welcome-art" aria-hidden="true">
                <div className="welcome-window">
                  <div className="welcome-bar">
                    <i />
                    <i />
                    <i />
                    <span />
                  </div>
                  <div className="welcome-stage">
                    <div className="welcome-screen" />
                    <div className="welcome-side">
                      <div className="welcome-tile" />
                      <div className="welcome-tile is-cam">
                        <b>B</b>
                      </div>
                    </div>
                  </div>
                  <div className="welcome-sweep" />
                </div>
              </div>
            </div>

            <div className="welcome-card">
              <h2>Como podemos te chamar?</h2>
              <label className="welcome-field">
                <span className="welcome-avatar" aria-hidden="true">
                  {name.trim().charAt(0).toUpperCase() || '?'}
                </span>
                <input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') finish(name)
                  }}
                  placeholder="como os outros vão te ver"
                  aria-label="Seu nome"
                  maxLength={24}
                  autoFocus
                />
              </label>

              <button
                type="button"
                className="button primary welcome-continue"
                onClick={() => finish(name)}
                disabled={busy || !name.trim()}
              >
                Continuar
              </button>

              {onSignIn && (
                <>
                  <div className="welcome-or">
                    <span>ou</span>
                  </div>
                  <button
                    type="button"
                    className="button ghost"
                    onClick={() => void signIn()}
                    disabled={busy}
                  >
                    <span className="welcome-g" aria-hidden="true">
                      G
                    </span>
                    {busy ? 'Abrindo o navegador…' : 'Entrar com Google'}
                  </button>
                </>
              )}

              <p className="welcome-fine">Você pode mudar o nome depois em Configurações.</p>

              {error && (
                <p className="field-error" role="alert">
                  {error}
                </p>
              )}
            </div>
          </div>
        </main>
      </div>
    </div>
  )
}
