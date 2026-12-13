import { useEffect, useRef, useState } from 'react'
import WindowControls from '../components/WindowControls'
import Changelog from '../components/Changelog'
import { extractCode, randomCode } from '../lib/roomRoute'
import type { Account } from '../lib/identity'
import { EMPTY_FRIENDS, type FriendsState } from '../lib/presence'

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
  onEnterRoom?: (code: string) => void
}

export default function Home({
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
  onEnterRoom,
}: HomeProps) {
  const [name, setName] = useState(() => localStorage.getItem('sinal:nome') ?? '')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [authError, setAuthError] = useState('')
  const [friendCode, setFriendCode] = useState('')
  const [friendBusy, setFriendBusy] = useState(false)
  const [friendError, setFriendError] = useState('')
  const [friendMessage, setFriendMessage] = useState('')
  const [copied, setCopied] = useState(false)
  const [confirmBlock, setConfirmBlock] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)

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
    const created = randomCode()
    if (onEnterRoom) {
      onEnterRoom(created)
      return
    }
    location.hash = `#/sala/${created}?host=1`
  }

  function joinRoom() {
    if (!remember(name)) return
    const parsed = extractCode(code)
    if (parsed.length < 4) {
      setError('Informe o código da sala ou cole o link recebido.')
      return
    }
    if (onEnterRoom) {
      setError('')
      onEnterRoom(parsed)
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

  async function blockFriend(id: string) {
    await runFriendAction(() => onBlockFriend?.(id))
    setConfirmBlock(null)
  }

  async function removeFriend(id: string) {
    await runFriendAction(() => onRemoveFriend?.(id))
    setConfirmRemove(null)
  }

  async function copyFriendCode() {
    if (!account) return
    try {
      await navigator.clipboard.writeText(account.code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setFriendError('Não foi possível copiar o código.')
    }
  }

  const usedInvite = useRef<string | null>(null)
  useEffect(() => {
    const invited = friendInvite?.trim().toUpperCase()
    if (!invited || !account) return
    if (usedInvite.current === invited) return
    usedInvite.current = invited
    setFriendCode(invited)
    void addByCode(invited).finally(() => onFriendInviteDone?.())
  }, [friendInvite, account])

  const onlineCount = friends.friends.filter((person) => person.online).length
  const nobodyYet =
    friends.friends.length === 0 &&
    friends.incoming.length === 0 &&
    friends.outgoing.length === 0 &&
    friends.blocked.length === 0

  return (
    <div className={account ? 'home' : 'home home-solo'}>
      <div className="home-bg" aria-hidden="true" />

      <div className="home-drag" aria-hidden="true" />
      <WindowControls className="home-controls" />


      <div className="home-stage">
        <header className="home-top">
          <Logo />
          <div className="home-top-actions">
            <button
              type="button"
              className="top-link"
              onClick={() => {
                location.hash = '#/config'
              }}
            >
              Configurações
            </button>
            <Changelog />
            {(account || onSignIn) && (
              <div className="home-me">
                {account ? (
                  <div className="account-chip">
                    <span className="account-name">{account.name}</span>
                    <button type="button" className="button ghost small" onClick={signOut} disabled={busy}>
                      Sair
                    </button>
                  </div>
                ) : (
                  <button type="button" className="button ghost small" onClick={signIn} disabled={busy}>
                    {busy ? 'Abrindo o navegador…' : 'Entrar com Google'}
                  </button>
                )}
              </div>
            )}
          </div>
        </header>

        <main className="home-main">
          <div className="home-copy">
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
                  aria-label="Código ou link da sala"
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? 'home-error' : undefined}
                  className="code-input"
                />
                <button className="button" onClick={joinRoom}>
                  Entrar
                </button>
              </div>

              {error && (
                <p className="field-error" id="home-error" role="alert">
                  {error}
                </p>
              )}
            </div>

            {authError && (
              <p className="field-error" role="alert">
                {authError}
              </p>
            )}

            {!account && (
              <p className="home-hint">
                Com conta você vê seus amigos e recebe convites. Sem conta, o código da sala basta.
              </p>
            )}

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
          </div>
        </main>
      </div>


      {account && (
        <aside className="friends" aria-label="Amigos">
          <div className="friends-head">
            <span className="friends-title">Amigos</span>
            <span className="friend-note">{onlineCount} online</span>
          </div>

          <div className="friend-code">
            <span className="friend-code-value">{account.code}</span>
            <button type="button" className="button ghost small" onClick={copyFriendCode}>
              {copied ? 'Copiado' : 'Copiar'}
            </button>
          </div>

          <div className="join-row">
            <input
              value={friendCode}
              onChange={(event) => setFriendCode(event.target.value.toUpperCase())}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void addByCode(friendCode)
              }}
              placeholder="Código do amigo"
              aria-label="Código do amigo"
              className="code-input"
              maxLength={8}
            />
            <button
              type="button"
              className="button"
              onClick={() => void addByCode(friendCode)}
              disabled={friendBusy || friendCode.trim().length !== 8}
            >
              Adicionar
            </button>
          </div>

          {nobodyYet && (
            <div className="friends-empty">
              <p className="friends-empty-title">Ninguém por aqui ainda.</p>
              <p>Passe seu código para alguém e adicione o código da pessoa. Quem aceitar aparece aqui, com o ponto verde de online.</p>
            </div>
          )}


          {friends.invites.length > 0 && (
            <ul className="friend-list">
              {friends.invites.map((invite) => (
                <li key={invite.id}>
                  <span className="friend-who">
                    <span className="friend-name">{invite.fromName}</span>
                    <span className="friend-note">chamou você para a sala {invite.room}</span>
                  </span>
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
                </li>
              ))}
            </ul>
          )}

          {friends.incoming.length > 0 && (
            <ul className="friend-list">
              {friends.incoming.map((request) => (
                <li key={request.id}>
                  <span className="friend-who">
                    <span className="friend-name">{request.user.name}</span>
                    <span className="friend-note">quer ser seu amigo</span>
                  </span>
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
                </li>
              ))}
            </ul>
          )}

          {friends.friends.length > 0 && (
            <ul className="friend-list">
              {friends.friends.map((person) => {
                const confirming = confirmBlock === person.id
                const removing = confirmRemove === person.id
                return (
                  <li key={person.id}>
                    <span className={person.online ? 'friend-dot online' : 'friend-dot'} aria-hidden="true" />
                    <span className="friend-who">
                      <span className="friend-name">{person.name}</span>
                      <span className="friend-note">
                        {confirming
                          ? 'Bloquear apaga a amizade. Confirmar?'
                          : removing
                            ? 'Remover desfaz a amizade. Confirmar?'
                            : person.online
                              ? 'online'
                              : 'offline'}
                      </span>
                    </span>
                    {confirming ? (
                      <>
                        <button
                          type="button"
                          className="button small"
                          disabled={friendBusy}
                          onClick={() => void blockFriend(person.id)}
                        >
                          Bloquear mesmo
                        </button>
                        <button
                          type="button"
                          className="button ghost small"
                          disabled={friendBusy}
                          onClick={() => setConfirmBlock(null)}
                        >
                          Cancelar
                        </button>
                      </>
                    ) : removing ? (
                      <>
                        <button
                          type="button"
                          className="button small"
                          disabled={friendBusy}
                          onClick={() => void removeFriend(person.id)}
                        >
                          Remover mesmo
                        </button>
                        <button
                          type="button"
                          className="button ghost small"
                          disabled={friendBusy}
                          onClick={() => setConfirmRemove(null)}
                        >
                          Cancelar
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="button ghost small"
                          disabled={friendBusy}
                          onClick={() => {
                            setConfirmBlock(null)
                            setConfirmRemove(person.id)
                          }}
                        >
                          Remover
                        </button>
                        <button
                          type="button"
                          className="button ghost small"
                          disabled={friendBusy}
                          onClick={() => {
                            setConfirmRemove(null)
                            setConfirmBlock(person.id)
                          }}
                        >
                          Bloquear
                        </button>
                      </>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          {friends.outgoing.length > 0 && (
            <ul className="friend-list">
              {friends.outgoing.map((request) => (
                <li key={request.id}>
                  <span className="friend-who">
                    <span className="friend-name">{request.user.name}</span>
                    <span className="friend-note">convite enviado — esperando até amanhã</span>
                  </span>
                </li>
              ))}
            </ul>
          )}

          {friends.blocked.length > 0 && (
            <ul className="friend-list">
              {friends.blocked.map((person) => (
                <li key={person.id}>
                  <span className="friend-who">
                    <span className="friend-name">{person.name}</span>
                    <span className="friend-note">bloqueado</span>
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
          {friendMessage && <p className="friend-note">{friendMessage}</p>}
        </aside>
      )}
    </div>
  )
}
