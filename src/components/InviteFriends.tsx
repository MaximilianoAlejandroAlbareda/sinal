import { useState } from 'react'
import type { Friend } from '../lib/presence'

type Props = {
  friends: Friend[]
  onInvite: (id: string) => Promise<string | void> | string | void
  variant?: 'panel' | 'menu'
  disabled?: boolean
}

export default function InviteFriends({ friends, onInvite, variant = 'panel', disabled = false }: Props) {
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState('')

  async function send(id: string) {
    setBusy(id)
    setNote('')
    try {
      setNote((await onInvite(id)) ?? '')
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Não foi possível convidar.')
    } finally {
      setBusy(null)
    }
  }

  if (variant === 'menu') {
    return (
      <div className="share-menu-list" role="menu">
        {friends.map((person) => (
          <button
            key={person.id}
            type="button"
            role="menuitem"
            disabled={busy === person.id || disabled}
            onClick={() => void send(person.id)}
          >
            {person.name}
            {person.online ? '' : ' (offline)'}
          </button>
        ))}
        {note && <p className="friend-note">{note}</p>}
      </div>
    )
  }

  return (
    <>
      {friends.map((person) => (
        <li key={person.id} className="p-item p-item-row">
          <span className="p-item-text">
            <b>{person.name}</b>
            <span className="p-note">{person.online ? 'online' : 'offline'}</span>
          </span>
          <button
            type="button"
            className="button ghost small"
            disabled={busy === person.id || disabled}
            onClick={() => void send(person.id)}
          >
            Convidar
          </button>
        </li>
      ))}
    </>
  )
}
