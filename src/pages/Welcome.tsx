import { useState } from 'react'
import WindowControls from '../components/WindowControls'
import Logo from '../components/Logo'
import Wave from '../components/Wave'
import { ArrowIcon } from '../components/icons'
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
    <div className="entry">
      <div className="entry-drag" aria-hidden="true" />
      <WindowControls className="entry-controls" />
      <header className="entry-head">
        <Logo />
      </header>
      <main className="entry-main">
        <Wave seed="sinal" className="entry-wave" />
        <form
          className="entry-form"
          onSubmit={(event) => {
            event.preventDefault()
            finish(name)
          }}
        >
          <h1>Como te chamamos?</h1>
          <div className="inline-form">
            <input
              value={name}
              onChange={(event) => {
                setName(event.target.value)
                setError('')
              }}
              placeholder="Seu nome"
              aria-label="Seu nome"
              maxLength={24}
              autoFocus
            />
            <button type="submit" className="button primary large" aria-label="Continuar" disabled={busy}>
              <ArrowIcon size={20} />
            </button>
          </div>
          {onSignIn && (
            <button type="button" className="button large" onClick={() => void signIn()} disabled={busy}>
              {busy ? 'Abrindo o navegador…' : 'Entrar com Google'}
            </button>
          )}
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
        </form>
      </main>
    </div>
  )
}
