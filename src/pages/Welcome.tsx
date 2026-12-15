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
          <div className="card narrow" style={{ margin: 'auto' }}>
            <label className="field">
              <span>Seu nome</span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') finish(name)
                }}
                placeholder="como os outros vão te ver"
                maxLength={24}
                autoFocus
              />
            </label>

            <button
              type="button"
              className="button primary"
              onClick={() => finish(name)}
              disabled={busy || !name.trim()}
            >
              Continuar
            </button>

            {onSignIn && (
              <button type="button" className="button ghost" onClick={() => void signIn()} disabled={busy}>
                {busy ? 'Abrindo o navegador…' : 'Entrar com Google'}
              </button>
            )}

            {error && (
              <p className="field-error" role="alert">
                {error}
              </p>
            )}
          </div>
        </main>
      </div>
    </div>
  )
}
