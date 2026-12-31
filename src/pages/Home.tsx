import { useEffect, useRef, useState, type CSSProperties } from 'react'
import Avatar from '../components/Avatar'
import Wave from '../components/Wave'
import { ArrowIcon, CloseIcon, PlusIcon } from '../components/icons'
import { personColor } from '../lib/people'
import type { Friend } from '../lib/presence'

type Props = {
  live: Friend[]
  online: Friend[]
  recent: string[]
  roomLabel: (code: string) => string
  focusCode: number
  onGlow: (color: string | null) => void
  onCreate: () => void
  onJoin: (code: string) => string
  onForget: (code: string) => void
  onInvite?: (friend: Friend) => void
}

export default function Home({
  live,
  online,
  recent,
  roomLabel,
  focusCode,
  onGlow,
  onCreate,
  onJoin,
  onForget,
  onInvite,
}: Props) {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const codeRef = useRef<HTMLInputElement>(null)
  const lead = live.find((friend) => friend.id === picked) ?? live[0] ?? null
  const others = live.filter((friend) => friend !== lead)
  const glow = lead ? personColor(lead.name) : null

  useEffect(() => {
    onGlow(glow)
    return () => onGlow(null)
  }, [glow, onGlow])

  useEffect(() => {
    if (focusCode) codeRef.current?.focus()
  }, [focusCode])

  function submit() {
    const problem = onJoin(code)
    setError(problem)
    if (!problem) setCode('')
  }

  const createButton = (
    <button type="button" className="button primary large" onClick={onCreate}>
      <PlusIcon size={20} />
      Criar sala
    </button>
  )

  return (
    <div className="p-view home-view">
      <header className="home-head">
        {recent.length > 0 && (
          <div className="recent" aria-label="Salas recentes">
            <span className="recent-label">Recentes</span>
            {recent.map((item) => (
              <span key={item} className="recent-chip">
                <button type="button" onClick={() => onJoin(item)} aria-label={`Entrar na sala ${item}`}>
                  {item}
                </button>
                <button
                  type="button"
                  className="recent-remove"
                  aria-label={`Tirar ${item} das recentes`}
                  title="Tirar das recentes"
                  onClick={() => onForget(item)}
                >
                  <CloseIcon size={14} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="home-actions">
          <form
            className="code-field"
            onSubmit={(event) => {
              event.preventDefault()
              submit()
            }}
          >
            <input
              ref={codeRef}
              value={code}
              onChange={(event) => {
                setCode(event.target.value)
                setError('')
              }}
              placeholder="Código"
              aria-label="Código da sala"
              aria-invalid={Boolean(error)}
            />
            <button type="submit" className="icon-button" aria-label="Entrar com código">
              <ArrowIcon size={20} />
            </button>
          </form>
          {lead && createButton}
        </div>
      </header>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}

      {lead && lead.streaming ? (
        <>
          <section
            className="live-lead"
            style={{ '--person': personColor(lead.name) } as CSSProperties}
            aria-label={`${lead.name} ao vivo`}
          >
            <div className="live-title">
              <h1>{lead.name}</h1>
              <span>{roomLabel(lead.streaming)}</span>
            </div>
            <Wave seed={lead.name} />
            <button
              type="button"
              className="button person large"
              onClick={() => lead.streaming && onJoin(lead.streaming)}
            >
              Entrar
              <ArrowIcon size={20} />
            </button>
          </section>
          {others.length > 0 && (
            <div className="live-others">
              {others.map((friend) => (
                <button
                  key={friend.id}
                  type="button"
                  className="live-card"
                  style={{ '--person': personColor(friend.name) } as CSSProperties}
                  aria-label={`Ver ${friend.name}`}
                  onClick={() => setPicked(friend.id)}
                >
                  <span className="live-card-text">
                    <b>{friend.name}</b>
                    <span>{friend.streaming ? roomLabel(friend.streaming) : ''}</span>
                  </span>
                  <Wave seed={friend.name} bars={15} />
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <section className="quiet">
            <Wave seed="quieto" />
            <h1>Tudo quieto por aqui</h1>
            {createButton}
          </section>
          {online.length > 0 && onInvite && (
            <ul className="quiet-friends" aria-label="Amigos online">
              {online.slice(0, 6).map((friend) => (
                <li key={friend.id}>
                  <Avatar name={friend.name} size="sm" />
                  <b>{friend.name}</b>
                  <button type="button" className="button" onClick={() => onInvite(friend)}>
                    Convidar
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  )
}
