import { useEffect, useRef, useState, type CSSProperties } from 'react'
import Avatar from '../components/Avatar'
import Wave from '../components/Wave'
import { CloseIcon, PeopleIcon, PlusIcon } from '../components/icons'
import { personColor } from '../lib/people'
import type { Friend, Group } from '../lib/presence'

type Props = {
  group: Group
  friends: Friend[]
  name: string
  activeCode: string | null
  busy: boolean
  error: string
  message: string
  onJoin: (code: string) => void
  onAddRoom: (name: string) => Promise<boolean>
  onRemoveRoom: (code: string) => void
  onInvite: (id: string) => void
}

export default function GroupPage(props: Props) {
  const { group, friends, busy } = props
  const [open, setOpen] = useState<'invite' | 'room' | null>(null)
  const [roomName, setRoomName] = useState('')
  const [removing, setRemoving] = useState<string | null>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const members = friends.filter((friend) => group.members.includes(friend.id))
  const others = Math.max(0, group.members.length - members.length - 1)
  const inviteable = friends.filter(
    (friend) =>
      !group.members.includes(friend.id) && !group.pending.some((invite) => invite.to.id === friend.id),
  )

  useEffect(() => {
    if (!open) return
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && actionsRef.current?.contains(event.target)) return
      setOpen(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(null)
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="p-view is-scroll">
      <header className="view-head">
        <h1>{group.name}</h1>
        {group.owner && (
          <div className="view-actions" ref={actionsRef}>
            <button
              type="button"
              className="button large"
              aria-expanded={open === 'invite'}
              disabled={inviteable.length === 0}
              onClick={() => setOpen(open === 'invite' ? null : 'invite')}
            >
              <PeopleIcon size={20} />
              Convidar
            </button>
            <button
              type="button"
              className="button primary large"
              aria-expanded={open === 'room'}
              onClick={() => setOpen(open === 'room' ? null : 'room')}
            >
              <PlusIcon size={20} />
              Nova sala
            </button>
            {open === 'invite' && (
              <span className="menu">
                {inviteable.map((friend) => (
                  <button
                    key={friend.id}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setOpen(null)
                      props.onInvite(friend.id)
                    }}
                  >
                    <Avatar name={friend.name} size="sm" />
                    {friend.name}
                  </button>
                ))}
              </span>
            )}
            {open === 'room' && (
              <form
                className="menu inline-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  void props.onAddRoom(roomName).then((done) => {
                    if (!done) return
                    setRoomName('')
                    setOpen(null)
                  })
                }}
              >
                <input
                  value={roomName}
                  onChange={(event) => setRoomName(event.target.value)}
                  placeholder="Nome da sala"
                  aria-label="Nome da sala"
                  maxLength={20}
                  autoFocus
                />
                <button type="submit" className="button primary large" disabled={busy || !roomName.trim()}>
                  Criar
                </button>
              </form>
            )}
          </div>
        )}
      </header>

      {props.error && (
        <p className="field-error" role="alert">
          {props.error}
        </p>
      )}
      {props.message && (
        <p className="view-message" role="status">
          {props.message}
        </p>
      )}

      <ul className="group-rooms" aria-label="Salas">
        {group.rooms.map((room) => {
          const streaming = friends.filter((friend) => friend.streaming === room.code)
          const busyRoom = room.people > 0
          const color = streaming[0] ? personColor(streaming[0].name) : group.color
          return (
            <li
              key={room.code}
              className={`group-room${busyRoom ? ' is-busy' : ''}`}
              style={{ '--person': color } as CSSProperties}
            >
              <button
                type="button"
                className="group-room-open"
                aria-current={props.activeCode === room.code ? 'true' : undefined}
                onClick={() => props.onJoin(room.code)}
              >
                <span className="group-room-head">
                  <b>{room.name}</b>
                  {busyRoom ? (
                    <span className="group-room-people">
                      {streaming.map((friend) => (
                        <Avatar key={friend.id} name={friend.name} size="sm" />
                      ))}
                      {room.people > streaming.length && (
                        <span
                          className="group-room-count"
                          aria-label={`${room.people} na sala`}
                        >
                          {streaming.length > 0 ? `+${room.people - streaming.length}` : room.people}
                        </span>
                      )}
                    </span>
                  ) : (
                    <span className="group-room-empty">Vazia</span>
                  )}
                </span>
                {busyRoom && <Wave seed={room.name} bars={25} />}
              </button>
              {group.owner && group.rooms.length > 1 && removing !== room.code && (
                <button
                  type="button"
                  className="icon-button group-room-remove"
                  aria-label={`Apagar ${room.name}`}
                  title="Apagar sala"
                  onClick={() => setRemoving(room.code)}
                >
                  <CloseIcon size={16} />
                </button>
              )}
              {removing === room.code && (
                <span className="group-room-confirm">
                  <button type="button" className="button" onClick={() => setRemoving(null)}>
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="button danger"
                    disabled={busy}
                    onClick={() => {
                      setRemoving(null)
                      props.onRemoveRoom(room.code)
                    }}
                  >
                    Apagar
                  </button>
                </span>
              )}
            </li>
          )
        })}
      </ul>

      <section className="group-members">
        <h2>Membros</h2>
        <ul>
          <li>
            <Avatar name={props.name} self size="sm" />
            {props.name}
          </li>
          {members.map((friend) => (
            <li key={friend.id}>
              <Avatar name={friend.name} size="sm" offline={!friend.online} />
              {friend.name}
            </li>
          ))}
          {others > 0 && <li className="is-count">+{others}</li>}
          {group.pending.map((invite) => (
            <li key={invite.id} className="is-pending">
              <Avatar name={invite.to.name} size="sm" offline />
              {invite.to.name}
              <span>Convite enviado</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
