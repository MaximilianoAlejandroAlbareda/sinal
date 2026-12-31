import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import Avatar from '../components/Avatar'
import FriendCode from '../components/FriendCode'
import { BellIcon, MoreIcon } from '../components/icons'
import { personColor } from '../lib/people'
import type { Friend, FriendsState, GroupInviteView } from '../lib/presence'

type Confirm = { id: string; action: 'remove' | 'block' }

type Props = {
  friends: FriendsState
  groupInvites: GroupInviteView[]
  myCode: string
  code: string
  onCode: (code: string) => void
  busy: boolean
  error: string
  message: string
  onError: (message: string) => void
  alerts: string[]
  onToggleAlert: (id: string) => void
  roomLabel: (code: string) => string
  onAdd: () => void
  onJoin: (code: string) => void
  onInvite?: (friend: Friend) => void
  onAccept: (id: string) => void
  onDecline: (id: string) => void
  onRemove: (id: string) => void
  onBlock: (id: string) => void
  onUnblock: (id: string) => void
  onAcceptInvite: (id: string) => void
  onDeclineInvite: (id: string) => void
  onAcceptGroup: (id: string) => void
  onDeclineGroup: (id: string) => void
}

function Request({
  name,
  text,
  accept,
  busy,
  onAccept,
  onDecline,
}: {
  name: string
  text: string
  accept: string
  busy: boolean
  onAccept: () => void
  onDecline: () => void
}) {
  return (
    <li className="request">
      <Avatar name={name} />
      <span className="request-text">
        {name} {text}
      </span>
      <span className="request-actions">
        <button type="button" className="button" disabled={busy} onClick={onDecline}>
          Recusar
        </button>
        <button type="button" className="button primary" disabled={busy} onClick={onAccept}>
          {accept}
        </button>
      </span>
    </li>
  )
}

function Row({ friend, state, children }: { friend: Friend; state: string; children: ReactNode }) {
  return (
    <li
      className={`friend-row${friend.streaming ? ' is-live' : ''}`}
      style={{ '--person': personColor(friend.name) } as CSSProperties}
    >
      <Avatar name={friend.name} offline={!friend.online} />
      <span className="friend-text">
        <b>{friend.name}</b>
        <span>{state}</span>
      </span>
      {children}
    </li>
  )
}

export default function Friends(props: Props) {
  const { friends, busy, alerts } = props
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!menuFor) return
    const onDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('.friend-menu-wrap')) return
      setMenuFor(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      triggerRef.current?.focus()
      setMenuFor(null)
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuFor])

  const rank = (friend: Friend) => (friend.streaming ? 0 : friend.online ? 1 : 2)
  const list = [...friends.friends].sort((left, right) => rank(left) - rank(right))
  const requests = friends.invites.length + props.groupInvites.length + friends.incoming.length

  return (
    <div className="p-view is-scroll">
      <header className="view-head">
        <h1>Amigos</h1>
        <form
          className="inline-form"
          onSubmit={(event) => {
            event.preventDefault()
            props.onAdd()
          }}
        >
          <input
            value={props.code}
            onChange={(event) => props.onCode(event.target.value.toUpperCase())}
            placeholder="Código do amigo"
            aria-label="Código do amigo"
            maxLength={8}
          />
          <button
            type="submit"
            className="button primary large"
            disabled={busy || props.code.trim().length !== 8}
          >
            Adicionar
          </button>
        </form>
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

      {requests > 0 && (
        <ul className="rows" aria-label="Pedidos">
          {friends.invites.map((invite) => (
            <Request
              key={invite.id}
              name={invite.fromName}
              text={`chamou você para a sala ${props.roomLabel(invite.room)}`}
              accept="Entrar"
              busy={busy}
              onAccept={() => props.onAcceptInvite(invite.id)}
              onDecline={() => props.onDeclineInvite(invite.id)}
            />
          ))}
          {props.groupInvites.map((invite) => (
            <Request
              key={invite.id}
              name={invite.from.name}
              text={`convidou você para o grupo ${invite.groupName}`}
              accept="Entrar"
              busy={busy}
              onAccept={() => props.onAcceptGroup(invite.id)}
              onDecline={() => props.onDeclineGroup(invite.id)}
            />
          ))}
          {friends.incoming.map((request) => (
            <Request
              key={request.id}
              name={request.user.name}
              text="quer ser seu amigo"
              accept="Aceitar"
              busy={busy}
              onAccept={() => props.onAccept(request.id)}
              onDecline={() => props.onDecline(request.id)}
            />
          ))}
        </ul>
      )}

      <ul className="rows" aria-label="Amigos">
        {list.map((friend) => {
          const confirming = confirm?.id === friend.id ? confirm.action : null
          const alert = alerts.includes(friend.id)
          if (confirming) {
            return (
              <Row
                key={friend.id}
                friend={friend}
                state={confirming === 'block' ? 'Bloquear e desfazer a amizade?' : 'Desfazer a amizade?'}
              >
                <button type="button" className="button" onClick={() => setConfirm(null)}>
                  Cancelar
                </button>
                <button
                  type="button"
                  className="button danger"
                  disabled={busy}
                  onClick={() => {
                    setConfirm(null)
                    if (confirming === 'block') props.onBlock(friend.id)
                    else props.onRemove(friend.id)
                  }}
                >
                  {confirming === 'block' ? 'Bloquear' : 'Remover'}
                </button>
              </Row>
            )
          }
          return (
            <Row
              key={friend.id}
              friend={friend}
              state={
                friend.streaming
                  ? `Ao vivo em ${props.roomLabel(friend.streaming)}`
                  : friend.online
                    ? 'Online'
                    : 'Offline'
              }
            >
              {friend.streaming && (
                <button
                  type="button"
                  className="button person"
                  onClick={() => friend.streaming && props.onJoin(friend.streaming)}
                >
                  Entrar
                </button>
              )}
              <button
                type="button"
                className={`icon-button bell${alert ? ' is-on' : ''}`}
                aria-pressed={alert}
                aria-label={`Avisar quando ${friend.name} transmitir`}
                title={alert ? 'Avisos ligados' : 'Avisos desligados'}
                onClick={() => props.onToggleAlert(friend.id)}
              >
                <BellIcon on={alert} />
              </button>
              <span className="friend-menu-wrap">
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Ações para ${friend.name}`}
                  aria-expanded={menuFor === friend.id}
                  onClick={(event) => {
                    triggerRef.current = event.currentTarget
                    setMenuFor(menuFor === friend.id ? null : friend.id)
                  }}
                >
                  <MoreIcon />
                </button>
                {menuFor === friend.id && (
                  <span className="menu">
                    {props.onInvite && friend.online && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuFor(null)
                          props.onInvite?.(friend)
                        }}
                      >
                        Convidar para a sala
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setMenuFor(null)
                        setConfirm({ id: friend.id, action: 'remove' })
                      }}
                    >
                      Remover
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuFor(null)
                        setConfirm({ id: friend.id, action: 'block' })
                      }}
                    >
                      Bloquear
                    </button>
                  </span>
                )}
              </span>
            </Row>
          )
        })}
        {friends.outgoing.map((request) => (
          <Row key={request.id} friend={{ ...request.user, online: false, streaming: null }} state="Pedido enviado">
            {null}
          </Row>
        ))}
        {friends.blocked.map((friend) => (
          <Row key={friend.id} friend={{ ...friend, online: false, streaming: null }} state="Bloqueado">
            <button type="button" className="button" disabled={busy} onClick={() => props.onUnblock(friend.id)}>
              Desbloquear
            </button>
          </Row>
        ))}
      </ul>

      <footer className="my-code">
        <span>Seu código</span>
        <FriendCode code={props.myCode} onError={props.onError} />
      </footer>
    </div>
  )
}
