import { useEffect, useRef, useState } from 'react'
import './shell.css'
import Room from './Room'
import Settings from './Settings'
import WindowControls from '../components/WindowControls'
import { ScreenIcon } from '../components/room/icons'
import { Logo } from './Home'
import { extractCode, randomCode, type Route } from '../lib/roomRoute'
import { publicAppUrl } from '../lib/signaling'
import { EMPTY_FRIENDS, type FriendsState } from '../lib/presence'
import type { Account } from '../lib/identity'

const RECENT_KEY = 'sinal:salas-recentes'
const RECENT_MAX = 4

function readRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    const list: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(list)) return []
    return list.filter((item): item is string => typeof item === 'string').slice(0, RECENT_MAX)
  } catch {
    return []
  }
}

function initials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
}

function PeopleIcon() {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
      <path
        d="M9 11a3.2 3.2 0 1 0 0-6.4A3.2 3.2 0 0 0 9 11Zm-6 8v-1.1c0-2 1.7-3.4 4-3.4h4c2.3 0 4 1.4 4 3.4V19M16.4 5.2a3 3 0 0 1 0 5.6M18 15.2c1.9.3 3 1.6 3 3.3V19"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function GearIcon() {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
      <path
        d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  )
}

type Props = {
  route: Route
  account?: Account | null
  onSignIn?: () => Promise<unknown>
  onSignOut?: () => Promise<void>
  friends?: FriendsState
  friendInvite?: string | null
  onFriendInviteDone?: () => void
  onAddFriend?: (code: string) => Promise<string>
  onAcceptFriend?: (id: string) => Promise<string>
  onDeclineFriend?: (id: string) => Promise<string>
  onRemoveFriend?: (id: string) => Promise<string>
  onBlockFriend?: (id: string) => Promise<string>
  onUnblockFriend?: (id: string) => Promise<string>
  onAcceptInvite?: (id: string) => Promise<string>
  onDeclineInvite?: (id: string) => Promise<string>
  onInviteFriend?: (id: string) => Promise<string>
}

export default function Shell({
  route,
  account = null,
  onSignIn,
  onSignOut,
  friends = EMPTY_FRIENDS,
  friendInvite = null,
  onFriendInviteDone,
  onAddFriend,
  onAcceptFriend,
  onDeclineFriend,
  onRemoveFriend,
  onBlockFriend,
  onUnblockFriend,
  onAcceptInvite,
  onDeclineInvite,
  onInviteFriend,
}: Props) {
  const [name, setName] = useState(() => localStorage.getItem('sinal:nome') ?? '')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [nameError, setNameError] = useState('')
  const [notice, setNotice] = useState('')
  const [recent, setRecent] = useState<string[]>(readRecent)
  const [panelOpen, setPanelOpen] = useState(() => window.innerWidth > 1024)
  const [immersive, setImmersive] = useState(false)
  const [friendCode, setFriendCode] = useState('')
  const [friendBusy, setFriendBusy] = useState(false)
  const [friendError, setFriendError] = useState('')
  const [friendMessage, setFriendMessage] = useState('')
  const [copiedCode, setCopiedCode] = useState(false)
  const [copiedLink, setCopiedLink] = useState(false)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<{ id: string; action: 'remove' | 'block' } | null>(null)
  const [authError, setAuthError] = useState('')
  const [busy, setBusy] = useState(false)

  const activeCode = route.name === 'room' ? route.code : null

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 3200)
    return () => window.clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    const onResize = () => setPanelOpen(window.innerWidth > 1024)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    if (!activeCode) return
    setRecent((current) => {
      const next = [activeCode, ...current.filter((item) => item !== activeCode)].slice(0, RECENT_MAX)
      localStorage.setItem(RECENT_KEY, JSON.stringify(next))
      return next
    })
  }, [activeCode])

  useEffect(() => {
    if (route.name !== 'room') setImmersive(false)
  }, [route])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (route.name === 'settings') {
        location.hash = ''
        return
      }
      if (window.innerWidth <= 1024) setPanelOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [route])

  useEffect(() => {
    if (!account) return
    const fallback = account.name.trim().slice(0, 24)
    if (!fallback) return
    setName((current) => (current.trim() ? current : fallback))
    if (!localStorage.getItem('sinal:nome')) localStorage.setItem('sinal:nome', fallback)
  }, [account])

  function rememberName(value: string) {
    const clean = value.trim().slice(0, 24)
    if (!clean) {
      setNameError('Digite seu nome para começar.')
      return null
    }
    localStorage.setItem('sinal:nome', clean)
    setName(clean)
    setNameError('')
    return clean
  }

  function createRoom() {
    if (!rememberName(name)) return
    location.hash = `#/sala/${randomCode()}?host=1`
  }

  function joinRoom(value = code) {
    if (!rememberName(name)) return
    const parsed = extractCode(value)
    if (parsed.length < 4) {
      setError('Informe o código da sala ou cole o link recebido.')
      return
    }
    setError('')
    setCode('')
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

  async function runFriendAction(action: (() => Promise<string> | undefined) | undefined) {
    if (!action) return false
    setFriendBusy(true)
    setFriendError('')
    setFriendMessage('')
    try {
      const message = await action()
      if (!message) {
        setFriendError('Entre na sua conta para usar os amigos.')
        return false
      }
      setFriendMessage(message)
      return true
    } catch (err) {
      setFriendError(err instanceof Error ? err.message : 'Não foi possível concluir.')
      return false
    } finally {
      setFriendBusy(false)
    }
  }

  async function addByCode(value: string) {
    const clean = value.trim().toUpperCase()
    if (clean.length !== 8) {
      setFriendError('O código de amigo tem 8 caracteres.')
      return false
    }
    if (!onAddFriend) return false
    const done = await runFriendAction(() => onAddFriend(clean))
    if (done) setFriendCode('')
    return done
  }

  async function copyFriendCode() {
    if (!account) return
    try {
      await navigator.clipboard.writeText(account.code)
      setCopiedCode(true)
      window.setTimeout(() => setCopiedCode(false), 2000)
    } catch {
      setFriendError('Não foi possível copiar o código.')
    }
  }

  async function copyInviteLink() {
    if (!activeCode) return
    const publicUrl = publicAppUrl()
    const link = publicUrl
      ? `${publicUrl}/#/sala/${activeCode}`
      : `${location.origin}${location.pathname}#/sala/${activeCode}`
    try {
      await navigator.clipboard.writeText(link)
      setCopiedLink(true)
      window.setTimeout(() => setCopiedLink(false), 2000)
    } catch {
      setNotice(`Copie o link: ${link}`)
    }
  }

  // Convite sinal://amigo/CODE: o código chega antes do login e fica no campo; com
  // conta, o pedido sai sozinho — uma vez por link.
  const usedInvite = useRef<string | null>(null)
  useEffect(() => {
    const invited = friendInvite?.trim().toUpperCase()
    if (!invited || !account) return
    if (usedInvite.current === invited) return
    usedInvite.current = invited
    setFriendCode(invited)
    void addByCode(invited).finally(() => onFriendInviteDone?.())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [friendInvite, account])

  const onlineCount = friends.friends.filter((person) => person.online).length
  const nobodyYet =
    friends.friends.length === 0 &&
    friends.incoming.length === 0 &&
    friends.outgoing.length === 0 &&
    friends.blocked.length === 0 &&
    friends.invites.length === 0

  return (
    <div className={`p-shell${immersive ? ' is-immersive' : ''}`}>
      <nav className="p-rail" aria-label="Seções">
        <span className="p-rail-drag" aria-hidden="true" />
        <button
          type="button"
          className="p-rail-item"
          aria-current="true"
          title="Amigos"
          aria-label="Amigos"
          aria-expanded={panelOpen}
          aria-controls="p-panel"
          onClick={() => {
            location.hash = ''
            if (window.innerWidth <= 1024) setPanelOpen((open) => !open)
          }}
        >
          <PeopleIcon />
        </button>
        <span className="p-rail-sep" aria-hidden="true" />
        <button
          type="button"
          className="p-rail-item p-rail-add"
          title="Criar grupo (fase 2)"
          aria-label="Criar grupo (fase 2)"
          onClick={() => setNotice('Grupos chegam na fase 2. Aqui o rail já tem o lugar.')}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      </nav>

      <aside id="p-panel" className={panelOpen ? 'p-panel is-open' : 'p-panel'} aria-label="Painel">
        <div className="p-panel-head">
          {account && (
            <>
              <span className="p-panel-title">Amigos</span>
              <span className="p-note">{onlineCount} online</span>
            </>
          )}
        </div>

        <div className="p-panel-body">
          <div>
            <p className="p-label">Seu nome</p>
            <input
              className="p-name-input"
              value={name}
              onChange={(event) => setName(event.target.value)}
              onBlur={() => rememberName(name)}
              placeholder="como os outros vão te ver"
              aria-label="Seu nome"
              maxLength={24}
            />
            <button type="button" className="button primary p-create" onClick={createRoom}>
              Criar uma sala
            </button>
            {nameError && (
              <p className="field-error" role="alert">
                {nameError}
              </p>
            )}
          </div>

          <div>
            <p className="p-label">Entrar numa sala</p>
            <div className="p-join" style={{ marginTop: 8 }}>
              <input
                value={code}
                onChange={(event) => setCode(event.target.value.toUpperCase())}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') joinRoom()
                }}
                placeholder="Código"
                aria-label="Código da sala"
                maxLength={10}
              />
              <button type="button" className="button small" onClick={() => joinRoom()}>
                Entrar
              </button>
            </div>
            {error && (
              <p className="field-error" role="alert">
                {error}
              </p>
            )}
          </div>

          {recent.length > 0 && (
            <div>
              <p className="p-label">Salas recentes</p>
              <ul className="p-list" style={{ marginTop: 6 }}>
                {recent.map((item) => (
                  <li key={item}>
                    <button
                      type="button"
                      className="p-row"
                      aria-current={activeCode === item}
                      onClick={() => joinRoom(item)}
                    >
                      <span className="p-dot is-online" aria-hidden="true" />
                      <span className="p-row-name">Sala {item}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {account && (
            <div>
              <p className="p-label">Amigos</p>
              <div className="p-join" style={{ marginTop: 8 }}>
                <input
                  value={friendCode}
                  onChange={(event) => setFriendCode(event.target.value.toUpperCase())}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void addByCode(friendCode)
                  }}
                  placeholder="Código do amigo"
                  aria-label="Código do amigo"
                  maxLength={8}
                />
                <button
                  type="button"
                  className="button small"
                  onClick={() => void addByCode(friendCode)}
                  disabled={friendBusy || friendCode.trim().length !== 8}
                >
                  Adicionar
                </button>
              </div>

              {nobodyYet && (
                <p className="p-note" style={{ marginTop: 8 }}>
                  Ninguém por aqui ainda. Passe seu código e adicione o de quem quiser adicionar.
                </p>
              )}

              {/* Convite de sala vem primeiro: é o único com prazo curto e alguém esperando. */}
              {friends.invites.length > 0 && (
                <ul className="p-list" style={{ marginTop: 6 }}>
                  {friends.invites.map((invite) => (
                    <li key={invite.id} className="p-item">
                      <span className="p-item-text">
                        <b>{invite.fromName}</b>
                        <span className="p-note">chamou você para a sala {invite.room}</span>
                      </span>
                      <span className="p-item-actions">
                        <button
                          type="button"
                          className="button small"
                          disabled={friendBusy}
                          onClick={() => void runFriendAction(() => onAcceptInvite?.(invite.id))}
                        >
                          Entrar
                        </button>
                        <button
                          type="button"
                          className="button ghost small"
                          disabled={friendBusy}
                          onClick={() => void runFriendAction(() => onDeclineInvite?.(invite.id))}
                        >
                          Recusar
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              {friends.incoming.length > 0 && (
                <ul className="p-list" style={{ marginTop: 6 }}>
                  {friends.incoming.map((request) => (
                    <li key={request.id} className="p-item">
                      <span className="p-item-text">
                        <b>{request.user.name}</b>
                        <span className="p-note">quer ser seu amigo</span>
                      </span>
                      <span className="p-item-actions">
                        <button
                          type="button"
                          className="button small"
                          disabled={friendBusy}
                          onClick={() => void runFriendAction(() => onAcceptFriend?.(request.id))}
                        >
                          Aceitar
                        </button>
                        <button
                          type="button"
                          className="button ghost small"
                          disabled={friendBusy}
                          onClick={() => void runFriendAction(() => onDeclineFriend?.(request.id))}
                        >
                          Recusar
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              {friends.friends.length > 0 && (
                <ul className="p-list" style={{ marginTop: 6 }}>
                  {friends.friends.map((person) => {
                    const confirming = confirm?.id === person.id ? confirm.action : null
                    return (
                      <li key={person.id} className="p-item p-item-row">
                        <span className={person.online ? 'p-dot is-online' : 'p-dot'} aria-hidden="true" />
                        <span className="p-item-text">
                          <b>{person.name}</b>
                          <span className="p-note">
                            {confirming === 'block'
                              ? 'Bloquear apaga a amizade. Confirmar?'
                              : confirming === 'remove'
                                ? 'Remover desfaz a amizade. Confirmar?'
                                : person.online
                                  ? 'online'
                                  : 'offline'}
                          </span>
                        </span>
                        {confirming ? (
                          <span className="p-item-actions">
                            <button
                              type="button"
                              className="button small"
                              disabled={friendBusy}
                              onClick={() => {
                                const id = person.id
                                void runFriendAction(() =>
                                  confirming === 'block' ? onBlockFriend?.(id) : onRemoveFriend?.(id),
                                )
                                setConfirm(null)
                              }}
                            >
                              Confirmar
                            </button>
                            <button type="button" className="button ghost small" onClick={() => setConfirm(null)}>
                              Cancelar
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="p-more"
                            aria-label={`Ações para ${person.name}`}
                            aria-haspopup="menu"
                            aria-expanded={menuFor === person.id}
                            onClick={() => setMenuFor(menuFor === person.id ? null : person.id)}
                          >
                            ⋯
                          </button>
                        )}
                        {menuFor === person.id && !confirming && (
                          <div className="p-menu" role="menu">
                            <button
                              type="button"
                              role="menuitem"
                              className="p-row"
                              disabled={!activeCode || !onInviteFriend || friendBusy}
                              onClick={() => {
                                setMenuFor(null)
                                if (!activeCode) return
                                void runFriendAction(() => onInviteFriend?.(person.id))
                              }}
                            >
                              Convidar
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="p-row"
                              onClick={() => {
                                setMenuFor(null)
                                setConfirm({ id: person.id, action: 'remove' })
                              }}
                            >
                              Remover
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="p-row"
                              onClick={() => {
                                setMenuFor(null)
                                setConfirm({ id: person.id, action: 'block' })
                              }}
                            >
                              Bloquear
                            </button>
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}

              {friends.outgoing.length > 0 && (
                <ul className="p-list" style={{ marginTop: 6 }}>
                  {friends.outgoing.map((request) => (
                    <li key={request.id} className="p-item p-item-row">
                      <span className="p-item-text">
                        <b>{request.user.name}</b>
                        <span className="p-note">convite enviado — esperando até amanhã</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              {friends.blocked.length > 0 && (
                <ul className="p-list" style={{ marginTop: 6 }}>
                  {friends.blocked.map((person) => (
                    <li key={person.id} className="p-item p-item-row">
                      <span className="p-item-text">
                        <b>{person.name}</b>
                        <span className="p-note">bloqueado</span>
                      </span>
                      <button
                        type="button"
                        className="button ghost small"
                        disabled={friendBusy}
                        onClick={() => void runFriendAction(() => onUnblockFriend?.(person.id))}
                      >
                        Desbloquear
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              {friendError && (
                <p className="field-error" role="alert">
                  {friendError}
                </p>
              )}
              {friendMessage && <p className="p-note">{friendMessage}</p>}
            </div>
          )}

          {account ? (
            <div>
              <p className="p-label">Seu código</p>
              <div className="p-code" style={{ marginTop: 8 }}>
                <code>{account.code}</code>
                <button type="button" className="button ghost small" onClick={() => void copyFriendCode()}>
                  {copiedCode ? 'Copiado' : 'Copiar'}
                </button>
              </div>
            </div>
          ) : onSignIn || authError ? (
            <div>
              <p className="p-label">Conta</p>
              {onSignIn && (
                <button
                  type="button"
                  className="button primary small"
                  style={{ marginTop: 8, width: '100%' }}
                  onClick={() => void signIn()}
                  disabled={busy}
                >
                  {busy ? 'Abrindo o navegador…' : 'Entrar com Google'}
                </button>
              )}
              {authError && (
                <p className="field-error" role="alert">
                  {authError}
                </p>
              )}
            </div>
          ) : null}
        </div>

        <div className="p-panel-foot">
          <div className="p-me">
            <span className="p-avatar" aria-hidden="true">
              {initials(name || account?.name || 'Você')}
            </span>
            <span className="p-me-text">
              <b>{account ? account.name : name.trim() || 'Sem conta'}</b>
              {account && <span>Online</span>}
            </span>
          </div>
          <button
            type="button"
            className="p-icon-btn"
            title="Configurações"
            aria-label="Configurações"
            onClick={() => {
              location.hash = '#/config'
            }}
          >
            <GearIcon />
          </button>
          {account && (
            <button type="button" className="button ghost small" onClick={() => void signOut()} disabled={busy}>
              Sair
            </button>
          )}
        </div>
      </aside>

      {panelOpen && <div className="p-scrim" onClick={() => setPanelOpen(false)} aria-hidden="true" />}

      <main className="p-main">
        <header className="p-topbar">
          <span className="p-topbar-title">
            {activeCode ? (
              <>
                <ScreenIcon />
                <span>Sala {activeCode}</span>
              </>
            ) : (
              <Logo />
            )}
          </span>
          <div className="p-topbar-actions">
            {activeCode && (
              <button type="button" className="button ghost small" onClick={() => void copyInviteLink()}>
                {copiedLink ? 'Link copiado' : 'Copiar link'}
              </button>
            )}
            <WindowControls className="p-window-controls" />
          </div>
        </header>

        {route.name === 'room' ? (
          <div className="p-room">
            <Room
              key={route.code}
              code={route.code}
              isOwner={route.host}
              friends={friends}
              onInvite={onInviteFriend}
              embedded
              onImmersiveChange={setImmersive}
            />
          </div>
        ) : (
          <div className="p-entry">
            <div className="p-entry-copy">
              <h1>
                Compartilhe sua tela.
                <br />
                <span>Jogue junto.</span>
              </h1>
              {/* Arte do palco vazio: criar e entrar vivem no painel. */}
              <div className="p-stage-art" aria-hidden="true">
                <div className="p-art-window">
                  <div className="p-art-bar">
                    <span />
                    <span />
                    <span />
                  </div>
                  <div className="p-art-body">
                    <div className="p-art-tile" />
                    <div className="p-art-tile" />
                  </div>
                  <div className="p-art-sweep" />
                </div>
              </div>
            </div>
          </div>
        )}

        {route.name === 'settings' && (
          <div className="p-sheet">
            <div
              className="p-sheet-backdrop"
              aria-hidden="true"
              onClick={() => {
                location.hash = ''
              }}
            />
            <Settings
              embedded
              account={account}
              onSignIn={onSignIn}
              onSignOut={onSignOut}
              onClose={() => {
                location.hash = ''
              }}
            />
          </div>
        )}
      </main>

      {notice && (
        <div className="p-notice" role="status">
          {notice}
        </div>
      )}
    </div>
  )
}
