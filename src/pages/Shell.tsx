import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import './shell.css'
import Room from './Room'
import Settings from './Settings'
import WindowControls from '../components/WindowControls'
import Changelog from '../components/Changelog'
import CommandPalette, { SearchIcon, type PaletteItem } from '../components/CommandPalette'
import FriendCode from '../components/FriendCode'
import InviteFriends from '../components/InviteFriends'
import Logo from '../components/Logo'
import SignOutButton from '../components/SignOutButton'
import { ScreenIcon } from '../components/room/icons'
import { extractCode, randomCode, type Route } from '../lib/roomRoute'
import { publicAppUrl } from '../lib/signaling'
import { EMPTY_FRIENDS, EMPTY_GROUPS, type FriendsState, type GroupResult, type GroupsState } from '../lib/presence'
import type { Account } from '../lib/identity'

const RECENT_KEY = 'sinal:salas-recentes'
const RECENT_MAX = 4
const GROUP_KEY = 'sinal:grupo'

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

function HomeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
      <path
        d="M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function PanelToggleIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.7" />
      <path d="M9 4v16" stroke="currentColor" strokeWidth="1.7" />
      <path
        d="M15.5 9.5 13 12l2.5 2.5"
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
  room?: { code: string; host: boolean } | null
  account?: Account | null
  name?: string
  onNameChange?: (name: string) => void
  onShareChange?: (sharing: boolean) => void
  onSignIn?: () => Promise<Account>
  onSignOut?: () => Promise<void>
  friends?: FriendsState
  groups?: GroupsState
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
  onCreateGroup?: (name: string) => Promise<GroupResult>
  onCreateGroupRoom?: (group: string, name: string) => Promise<GroupResult>
  onDeleteGroupRoom?: (group: string, room: string) => Promise<GroupResult>
  onInviteToGroup?: (group: string, id: string) => Promise<GroupResult>
  onAcceptGroupInvite?: (id: string) => Promise<GroupResult>
  onDeclineGroupInvite?: (id: string) => Promise<GroupResult>
}

export default function Shell({
  route,
  room = null,
  account = null,
  name = '',
  onNameChange,
  onShareChange,
  onSignIn,
  onSignOut,
  friends = EMPTY_FRIENDS,
  groups = EMPTY_GROUPS,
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
  onCreateGroup,
  onCreateGroupRoom,
  onDeleteGroupRoom,
  onInviteToGroup,
  onAcceptGroupInvite,
  onDeclineGroupInvite,
}: Props) {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [recent, setRecent] = useState<string[]>(readRecent)
  const [panelOpen, setPanelOpen] = useState(() => window.innerWidth > 1024)
  const wasNarrow = useRef(window.innerWidth <= 1024)
  const [section, setSection] = useState<'home' | 'friends'>('home')
  const [immersive, setImmersive] = useState(false)
  const [friendCode, setFriendCode] = useState('')
  const [friendBusy, setFriendBusy] = useState(false)
  const [friendError, setFriendError] = useState('')
  const [friendMessage, setFriendMessage] = useState('')
  const [copiedLink, setCopiedLink] = useState(false)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null)
  const [confirm, setConfirm] = useState<{ id: string; action: 'remove' | 'block' } | null>(null)
  const [selectedGroup, setSelectedGroup] = useState<string | null>(() => localStorage.getItem(GROUP_KEY))
  const [creatingGroup, setCreatingGroup] = useState(false)
  const [groupName, setGroupName] = useState('')
  const [roomName, setRoomName] = useState('')
  const [groupBusy, setGroupBusy] = useState(false)
  const [groupError, setGroupError] = useState('')
  const [groupMessage, setGroupMessage] = useState('')
  const [copyFallback, setCopyFallback] = useState('')
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [focusCode, setFocusCode] = useState(false)
  const codeRef = useRef<HTMLInputElement>(null)

  const activeCode = room?.code ?? null
  const activeGroup = groups.groups.find((group) => group.id === selectedGroup) ?? null
  const inviteable = activeGroup
    ? friends.friends.filter(
        (person) =>
          !activeGroup.members.includes(person.id) &&
          !activeGroup.pending.some((invite) => invite.to.id === person.id),
      )
    : []
  const displayName = name || account?.name || ''

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 3200)
    return () => window.clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    if (!copyFallback) return
    const timer = window.setTimeout(() => setCopyFallback(''), 8000)
    return () => window.clearTimeout(timer)
  }, [copyFallback])

  useEffect(() => {
    const onResize = () => {
      const narrow = window.innerWidth <= 1024
      if (narrow === wasNarrow.current) return
      wasNarrow.current = narrow
      setPanelOpen(!narrow)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    if (activeCode && window.innerWidth <= 1024) setPanelOpen(false)
  }, [activeCode])

  useEffect(() => {
    if (route.name === 'settings' && window.innerWidth <= 1024) setPanelOpen(false)
  }, [route.name])

  useEffect(() => {
    if (!menuFor) return
    const onDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && (target.closest('.p-menu') || target.closest('.p-more'))) return
      setMenuFor(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      menuTriggerRef.current?.focus()
      setMenuFor(null)
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuFor])

  const rememberRecent = useCallback((code: string) => {
    setRecent((current) => {
      if (current[0] === code) return current
      const next = [code, ...current.filter((item) => item !== code)].slice(0, RECENT_MAX)
      localStorage.setItem(RECENT_KEY, JSON.stringify(next))
      return next
    })
  }, [])

  function forgetRecent(code: string) {
    setRecent((current) => {
      const next = current.filter((item) => item !== code)
      localStorage.setItem(RECENT_KEY, JSON.stringify(next))
      return next
    })
  }

  useEffect(() => {
    if (!room) setImmersive(false)
  }, [room])

  useEffect(() => {
    if (!account && section === 'friends') setSection('home')
  }, [account, section])

  useEffect(() => {
    if (selectedGroup) localStorage.setItem(GROUP_KEY, selectedGroup)
    else localStorage.removeItem(GROUP_KEY)
  }, [selectedGroup])

  useEffect(() => {
    if (!selectedGroup || !groups.groups.length) return
    if (groups.groups.some((group) => group.id === selectedGroup)) return
    setSelectedGroup(groups.groups[0]?.id ?? null)
  }, [groups, selectedGroup])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (route.name === 'settings') {
        closeSheet()
        return
      }
      if (window.innerWidth <= 1024) setPanelOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [route, room])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return
      if (event.key.toLowerCase() !== 'k') return
      event.preventDefault()
      setPaletteOpen((open) => !open)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!focusCode) return
    if (!panelOpen || activeGroup || creatingGroup || section !== 'home') return
    codeRef.current?.focus()
    setFocusCode(false)
  }, [focusCode, panelOpen, activeGroup, creatingGroup, section])

  function closeSheet() {
    location.hash = room ? `#/sala/${room.code}${room.host ? '?host=1' : ''}` : ''
  }

  function createRoom() {
    location.hash = `#/sala/${randomCode()}?host=1`
  }

  function joinRoom(value = code) {
    const parsed = extractCode(value)
    if (parsed.length < 4) {
      setError('Informe o código da sala ou cole o link recebido.')
      return
    }
    setError('')
    setCode('')
    location.hash = `#/sala/${parsed}`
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

  function openSection(next: 'home' | 'friends') {
    if (next === 'friends' && !account) return
    const same = !selectedGroup && !creatingGroup && section === next
    setSelectedGroup(null)
    setSection(next)
    setCreatingGroup(false)
    setGroupError('')
    setGroupMessage('')
    if (route.name === 'settings') closeSheet()
    if (same) setPanelOpen((open) => !open)
    else setPanelOpen(true)
  }

  function selectGroup(id: string | null) {
    setSelectedGroup(id)
    setCreatingGroup(false)
    setGroupError('')
    setGroupMessage('')
    if (location.hash === '#/config') closeSheet()
    setPanelOpen(true)
  }

  async function runGroupAction(action?: () => Promise<GroupResult>) {
    if (!action) return null
    setGroupBusy(true)
    setGroupError('')
    setGroupMessage('')
    try {
      const result = await action()
      setGroupMessage(result.message)
      return result
    } catch (err) {
      setGroupError(err instanceof Error ? err.message : 'Não foi possível concluir.')
      return null
    } finally {
      setGroupBusy(false)
    }
  }

  async function createGroup() {
    const name = groupName.trim()
    if (!name) {
      setGroupError('Dê um nome ao grupo.')
      return
    }
    const result = await runGroupAction(onCreateGroup ? () => onCreateGroup(name) : undefined)
    if (!result) return
    setGroupName('')
    setCreatingGroup(false)
    if (result.group) setSelectedGroup(result.group)
  }

  async function addRoom() {
    const name = roomName.trim()
    if (!activeGroup || !name) return
    const result = await runGroupAction(
      onCreateGroupRoom ? () => onCreateGroupRoom(activeGroup.id, name) : undefined,
    )
    if (result) setRoomName('')
  }

  async function removeRoom(code: string) {
    if (!activeGroup) return
    await runGroupAction(onDeleteGroupRoom ? () => onDeleteGroupRoom(activeGroup.id, code) : undefined)
  }

  async function acceptGroupInvite(id: string) {
    const result = await runGroupAction(onAcceptGroupInvite ? () => onAcceptGroupInvite(id) : undefined)
    if (result?.group) selectGroup(result.group)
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
      setCopyFallback(link)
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
    setSection('friends')
    setFriendCode(invited)
    void addByCode(invited).finally(() => onFriendInviteDone?.())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [friendInvite, account])

  function openJoin() {
    setSection('home')
    setSelectedGroup(null)
    setCreatingGroup(false)
    setError('')
    if (room || route.name === 'settings') location.hash = ''
    setPanelOpen(true)
    setFocusCode(true)
  }

  function openFriends() {
    if (!account) return
    setSection('friends')
    setSelectedGroup(null)
    setCreatingGroup(false)
    setFriendError('')
    setFriendMessage('')
    if (route.name === 'settings') closeSheet()
    setPanelOpen(true)
  }

  const liveFriend = friends.friends.find((person) => Boolean(person.streaming)) ?? null
  const liveCode = liveFriend?.streaming ?? null
  const liveIn = (code: string) => friends.friends.some((person) => person.streaming === code)
  const paletteItems: PaletteItem[] = [
    { id: 'action-create', group: 'Ações', label: 'Criar uma sala', icon: 'plus', run: createRoom },
    { id: 'action-join', group: 'Ações', label: 'Entrar com código', icon: 'screen', run: openJoin },
    {
      id: 'action-settings',
      group: 'Ações',
      label: 'Abrir configurações',
      icon: 'gear',
      run: () => {
        location.hash = '#/config'
      },
    },
    ...recent.map((item) => ({
      id: `room-${item}`,
      group: 'Salas recentes',
      label: `Sala ${item}`,
      meta: liveIn(item) ? 'Ao vivo' : undefined,
      icon: 'screen' as const,
      run: () => joinRoom(item),
    })),
    ...(account
      ? friends.friends.map((person) => ({
          id: `friend-${person.id}`,
          group: 'Amigos',
          label: person.name,
          meta: person.streaming ? `transmitindo em ${person.streaming}` : person.online ? 'online' : undefined,
          avatar: initials(person.name) || '?',
          run: () => {
            if (person.streaming) joinRoom(person.streaming)
            else openFriends()
          },
        }))
      : []),
  ]

  const onlineCount = friends.friends.filter((person) => person.online).length
  const nobodyYet =
    friends.friends.length === 0 &&
    friends.incoming.length === 0 &&
    friends.outgoing.length === 0 &&
    friends.blocked.length === 0 &&
    friends.invites.length === 0 &&
    groups.incoming.length === 0

  return (
    <div className={`p-shell${immersive ? ' is-immersive' : ''}${panelOpen ? '' : ' is-collapsed'}`}>
      <nav className="p-rail" aria-label="Seções">
        <span className="p-rail-drag" aria-hidden="true" />
        <button
          type="button"
          className="p-rail-item"
          aria-current={!selectedGroup && section === 'home' ? 'true' : undefined}
          title="Início"
          aria-label="Início"
          aria-expanded={!selectedGroup && section === 'home' && panelOpen}
          aria-controls="p-panel"
          onClick={() => openSection('home')}
        >
          <HomeIcon />
        </button>
        {account && (
          <button
            type="button"
            className="p-rail-item"
            aria-current={!selectedGroup && section === 'friends' ? 'true' : undefined}
            title="Amigos"
            aria-label="Amigos"
            aria-expanded={!selectedGroup && section === 'friends' && panelOpen}
            aria-controls="p-panel"
            onClick={() => openSection('friends')}
          >
            <PeopleIcon />
          </button>
        )}
        <span className="p-rail-sep" aria-hidden="true" />
        {groups.groups.map((group) => (
          <button
            key={group.id}
            type="button"
            className="p-rail-item p-rail-group"
            style={{ '--group': group.color } as CSSProperties}
            aria-current={selectedGroup === group.id ? 'true' : undefined}
            title={group.name}
            aria-label={group.name}
            aria-expanded={selectedGroup === group.id && panelOpen}
            aria-controls="p-panel"
            onClick={() => {
              setSelectedGroup(group.id)
              setCreatingGroup(false)
              setGroupError('')
              setGroupMessage('')
              if (route.name === 'settings') closeSheet()
              setPanelOpen(true)
            }}
          >
            {group.name.trim().charAt(0).toUpperCase()}
          </button>
        ))}
        <button
          type="button"
          className="p-rail-item p-rail-add"
          title="Criar grupo"
          aria-label="Criar grupo"
          onClick={() => {
            if (!account) {
              setNotice('Entre na sua conta para criar grupos.')
              return
            }
            setSelectedGroup(null)
            setCreatingGroup(true)
            setGroupError('')
            setGroupMessage('')
            if (route.name === 'settings') location.hash = ''
            setPanelOpen(true)
          }}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      </nav>

      <aside id="p-panel" className={panelOpen ? 'p-panel is-open' : 'p-panel'} aria-label="Painel">
        <div className="p-panel-head">
          <span className="p-panel-title">
            {activeGroup
              ? activeGroup.name
              : creatingGroup
                ? 'Novo grupo'
                : section === 'friends'
                  ? 'Amigos'
                  : 'Início'}
          </span>
          <span className="p-panel-head-right">
            {activeGroup ? (
              <span className="p-note">{activeGroup.owner ? 'dono' : 'membro'}</span>
            ) : (
              !creatingGroup &&
              section === 'friends' &&
              account && <span className="p-note">{onlineCount} online</span>
            )}
            <button
              type="button"
              className="p-panel-toggle"
              title="Recolher painel"
              aria-label="Recolher painel"
              aria-expanded={panelOpen}
              aria-controls="p-panel"
              onClick={() => setPanelOpen(false)}
            >
              <PanelToggleIcon />
            </button>
          </span>
        </div>

        <div className="p-panel-body">
          {activeGroup && (
            <div>
              <p className="p-label">Salas</p>

              {activeGroup.owner && (
                <div className="p-mt-8">
                  <input
                    className="p-name-input"
                    value={roomName}
                    onChange={(event) => setRoomName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void addRoom()
                    }}
                    placeholder="Nova sala"
                    aria-label="Nova sala"
                    maxLength={20}
                  />
                  <button
                    type="button"
                    className="button primary p-create"
                    disabled={groupBusy || !roomName.trim()}
                    onClick={() => void addRoom()}
                  >
                    Criar sala
                  </button>
                </div>
              )}

              <ul className="p-list p-mt-12">
                {activeGroup.rooms.map((room) => (
                  <li key={room.code} className="p-item p-item-row">
                    <button
                      type="button"
                      className="p-row p-row-flat"
                      aria-current={activeCode === room.code}
                      onClick={() => joinRoom(room.code)}
                    >
                      <span className={room.people > 0 ? 'p-dot is-online' : 'p-dot'} aria-hidden="true" />
                      <span className="p-row-name">{room.name}</span>
                      {room.people > 0 && (
                        <span className="p-room-count" aria-label={`${room.people} na sala`}>
                          {room.people}
                        </span>
                      )}
                    </button>
                    {activeGroup.owner && activeGroup.rooms.length > 1 && (
                      <button
                        type="button"
                        className="p-more"
                        aria-label={`Apagar ${room.name}`}
                        title="Apagar sala"
                        disabled={groupBusy}
                        onClick={() => void removeRoom(room.code)}
                      >
                        ×
                      </button>
                    )}
                  </li>
                ))}
              </ul>

              {activeGroup.owner && activeGroup.pending.length > 0 && (
                <div>
                  <p className="p-label">Convites pendentes</p>
                  <ul className="p-list p-mt-6">
                    {activeGroup.pending.map((invite) => (
                      <li key={invite.id} className="p-item p-item-row">
                        <span className="p-item-text">
                          <b>{invite.to.name}</b>
                          <span className="p-note">esperando resposta</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {activeGroup.owner && inviteable.length > 0 && (
                <div>
                  <p className="p-label">Convidar amigo</p>
                  <ul className="p-list p-mt-6">
                    <InviteFriends
                      friends={inviteable}
                      disabled={groupBusy}
                      onInvite={(id) => {
                        void runGroupAction(
                          onInviteToGroup ? () => onInviteToGroup(activeGroup.id, id) : undefined,
                        )
                      }}
                    />
                  </ul>
                </div>
              )}

            </div>
          )}

          {creatingGroup && (
            <div>
              <input
                className="p-name-input"
                value={groupName}
                onChange={(event) => setGroupName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void createGroup()
                }}
                placeholder="Nome do grupo"
                aria-label="Nome do grupo"
                maxLength={24}
              />
              <button
                type="button"
                className="button primary p-create"
                disabled={groupBusy || !groupName.trim()}
                onClick={() => void createGroup()}
              >
                Criar grupo
              </button>
            </div>
          )}

          {!activeGroup && !creatingGroup && section === 'home' && (
            <div>
              <p className="p-label">Salas</p>
              <button type="button" className="button primary p-create" onClick={createRoom}>
                Criar uma sala
              </button>
            </div>
          )}

          {!activeGroup && !creatingGroup && section === 'home' && (
            <div>
              <p className="p-label">Entrar numa sala</p>
              <div className="p-join p-mt-8">
                <input
                  ref={codeRef}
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
          )}

          {!activeGroup && !creatingGroup && section === 'home' && recent.length > 0 && (
            <div>
              <p className="p-label">Salas recentes</p>
              <ul className="p-list p-mt-6">
                {recent.map((item) => (
                  <li key={item} className="p-recent">
                    <button
                      type="button"
                      className="p-row"
                      aria-current={activeCode === item}
                      onClick={() => joinRoom(item)}
                    >
                      <span className={liveIn(item) ? 'p-dot is-online' : 'p-dot'} aria-hidden="true" />
                      <span className="p-row-name">Sala {item}</span>
                      {liveIn(item) && <span className="p-note">Ao vivo</span>}
                    </button>
                    <button
                      type="button"
                      className="p-more"
                      aria-label={`Excluir sala ${item} das recentes`}
                      title="Excluir das recentes"
                      onClick={() => forgetRecent(item)}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {!activeGroup && !creatingGroup && section === 'friends' && account && (
            <div>
              <div className="p-join">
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
                <p className="p-note p-mt-8">
                  Ninguém por aqui ainda. Passe seu código e adicione o de quem quiser adicionar.
                </p>
              )}

              {/* Convite de sala vem primeiro: é o único com prazo curto e alguém esperando. */}
              {friends.invites.length > 0 && (
                <ul className="p-list p-mt-6">
                  {friends.invites.map((invite) => (
                    <li key={invite.id} className="p-item p-item-invite">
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

              {groups.incoming.length > 0 && (
                <ul className="p-list p-mt-6">
                  {groups.incoming.map((invite) => (
                    <li key={invite.id} className="p-item p-item-invite">
                      <span className="p-item-text">
                        <b>{invite.from.name}</b>
                        <span className="p-note">convidou você para o grupo {invite.groupName}</span>
                      </span>
                      <span className="p-item-actions">
                        <button
                          type="button"
                          className="button small"
                          disabled={groupBusy}
                          onClick={() => void acceptGroupInvite(invite.id)}
                        >
                          Entrar
                        </button>
                        <button
                          type="button"
                          className="button ghost small"
                          disabled={groupBusy}
                          onClick={() =>
                            void runGroupAction(
                              onDeclineGroupInvite ? () => onDeclineGroupInvite(invite.id) : undefined,
                            )
                          }
                        >
                          Recusar
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}


              {friends.incoming.length > 0 && (
                <ul className="p-list p-mt-6">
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
                <ul className="p-list p-mt-6">
                  {friends.friends.map((person) => {
                    const confirming = confirm?.id === person.id ? confirm.action : null
                    return (
                      <li key={person.id} className="p-item p-item-row">
                        <span className={person.online ? 'p-dot is-online' : 'p-dot'} aria-hidden="true" />
                        <span className="p-item-text">
                          <b>{person.name}</b>
                          {confirming ? (
                            <span className="p-note">
                              {confirming === 'block'
                                ? 'Bloquear apaga a amizade. Confirmar?'
                                : 'Remover desfaz a amizade. Confirmar?'}
                            </span>
                          ) : person.streaming ? (
                            <span className="p-note">transmitindo em {person.streaming}</span>
                          ) : null}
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
                            aria-expanded={menuFor === person.id}
                            onClick={(event) => {
                              menuTriggerRef.current = event.currentTarget
                              setMenuFor(menuFor === person.id ? null : person.id)
                            }}
                          >
                            ⋯
                          </button>
                        )}
                        {menuFor === person.id && !confirming && (
                          <div className="p-menu">
                            <button
                              type="button"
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
                <ul className="p-list p-mt-6">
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
                <ul className="p-list p-mt-6">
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

          {groupError && (
            <p className="field-error" role="alert">
              {groupError}
            </p>
          )}
          {groupMessage && <p className="p-note">{groupMessage}</p>}

          {!activeGroup && !creatingGroup && section === 'friends' && account ? (
            <div>
              <p className="p-label">Seu código</p>
              <FriendCode
                code={account.code}
                variant="panel"
                className="p-mt-8"
                onError={setFriendError}
              />
            </div>
          ) : null}
        </div>

        <div className="p-panel-foot">
          <div className="p-me">
            <span className="p-avatar" aria-hidden="true">
              {initials(displayName || 'Você')}
            </span>
            <span className="p-me-text">
              <b>{displayName}</b>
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
          {account && <SignOutButton onSignOut={onSignOut} />}
        </div>
      </aside>

      {panelOpen && <div className="p-scrim" onClick={() => setPanelOpen(false)} aria-hidden="true" />}

      <main className="p-main">
        <header className="p-topbar">
          <button
            type="button"
            className="p-menu-toggle"
            aria-label="Abrir menu"
            aria-expanded={panelOpen}
            aria-controls="p-panel"
            onClick={() => setPanelOpen(true)}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path d="M4 7h16M4 12h16M4 17h16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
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
            <button
              type="button"
              className="p-search"
              onClick={() => setPaletteOpen(true)}
              aria-label="Buscar (Ctrl+K)"
            >
              <SearchIcon />
              <span>Buscar</span>
              <kbd>Ctrl K</kbd>
            </button>
            <Changelog />
            <WindowControls className="p-window-controls" />
          </div>
        </header>

        {room ? (
          <div className="p-room">
            <Room
              key={room.code}
              code={room.code}
              isOwner={room.host}
              friends={friends}
              onInvite={onInviteFriend}
              embedded
              onImmersiveChange={setImmersive}
              onJoined={rememberRecent}
              onShareChange={onShareChange}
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
              <div className="p-entry-actions">
                <button type="button" className="button primary large" onClick={createRoom}>
                  Criar uma sala
                </button>
                <button type="button" className="button ghost large" onClick={openJoin}>
                  Entrar com código
                </button>
              </div>
              {/* Arte do palco vazio: criar e entrar vivem no painel. */}
              {liveFriend && liveCode ? (
                <div className="p-live">
                  <div className="p-live-prev" aria-hidden="true">
                    <span className="p-live-moon" />
                    <span className="p-live-hill h1" />
                    <span className="p-live-hill h2" />
                    <span className="p-live-plate">{liveFriend.name}</span>
                    <span className="p-live-pip">
                      <b />
                      <i />
                    </span>
                  </div>
                  <div className="p-live-body">
                    <b>Sala {liveCode}</b>
                    <p>{liveFriend.name} está transmitindo</p>
                  </div>
                  <button
                    type="button"
                    className="button primary p-live-enter"
                    onClick={() => joinRoom(liveCode)}
                  >
                    Entrar na sala
                  </button>
                </div>
              ) : (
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
              )}
            </div>
          </div>
        )}

        {route.name === 'settings' && (
          <div className="p-sheet">
            <div
              className="p-sheet-backdrop"
              aria-hidden="true"
              onClick={() => closeSheet()}
            />
            <Settings
              account={account}
              name={name}
              onNameChange={onNameChange}
              onSignIn={onSignIn}
              onSignOut={onSignOut}
              onClose={closeSheet}
            />
          </div>
        )}
      </main>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        items={paletteItems}
      />

      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}

      {copyFallback && (
        <div className="toast" role="status">
          <span>Copie o link abaixo:</span>
          <code>{copyFallback}</code>
        </div>
      )}
    </div>
  )
}
