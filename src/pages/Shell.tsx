import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import './shell.css'
import Friends from './Friends'
import GroupPage from './GroupPage'
import Home from './Home'
import Room, { type Invitee } from './Room'
import Settings from './Settings'
import Avatar from '../components/Avatar'
import CommandPalette, { type PaletteItem } from '../components/CommandPalette'
import Logo from '../components/Logo'
import Sidebar, { type SidebarView } from '../components/Sidebar'
import WindowControls from '../components/WindowControls'
import { CloseIcon, MenuIcon, SearchIcon } from '../components/icons'
import { hasUnseen } from '../lib/changelog'
import type { Account } from '../lib/identity'
import { ACCENT, personColor, sameName } from '../lib/people'
import {
  EMPTY_FRIENDS,
  EMPTY_GROUPS,
  type Friend,
  type FriendsState,
  type GroupResult,
  type GroupsState,
} from '../lib/presence'
import { readRecent, writeRecent } from '../lib/recentRooms'
import { extractCode, randomCode, type Route } from '../lib/roomRoute'

const GROUP_KEY = 'sinal:grupo'
const COLLAPSED_KEY = 'sinal:barra-recolhida'
const NARROW = '(max-width: 1024px)'

type View = Exclude<SidebarView, 'settings'>

function startsCollapsed() {
  if (window.matchMedia(NARROW).matches) return true
  return localStorage.getItem(COLLAPSED_KEY) === '1'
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
  liveNotice?: Friend | null
  onLiveNoticeDone?: () => void
  liveAlerts?: string[]
  onToggleLiveAlert?: (id: string) => void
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
  liveNotice = null,
  onLiveNoticeDone,
  liveAlerts = [],
  onToggleLiveAlert,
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
  const [view, setView] = useState<View>(room ? 'room' : 'home')
  const [collapsed, setCollapsed] = useState(startsCollapsed)
  const [drawer, setDrawer] = useState(false)
  const [recent, setRecent] = useState<string[]>(readRecent)
  const [notice, setNotice] = useState('')
  const [news, setNews] = useState(hasUnseen)
  const [immersive, setImmersive] = useState(false)
  const [homeGlow, setHomeGlow] = useState<string | null>(null)
  const [roomGlow, setRoomGlow] = useState<string[]>([])
  const [people, setPeople] = useState<string[]>([])
  const [peopleSlot, setPeopleSlot] = useState<HTMLDivElement | null>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [focusCode, setFocusCode] = useState(0)
  const [friendCode, setFriendCode] = useState('')
  const [friendBusy, setFriendBusy] = useState(false)
  const [friendError, setFriendError] = useState('')
  const [friendMessage, setFriendMessage] = useState('')
  const [selectedGroup, setSelectedGroup] = useState<string | null>(() => localStorage.getItem(GROUP_KEY))
  const [groupName, setGroupName] = useState('')
  const [groupBusy, setGroupBusy] = useState(false)
  const [groupError, setGroupError] = useState('')
  const [groupMessage, setGroupMessage] = useState('')
  const inviteAfterJoin = useRef<string | null>(null)
  const usedInvite = useRef<string | null>(null)

  const activeCode = room?.code ?? null
  const activeGroup = groups.groups.find((group) => group.id === selectedGroup) ?? null
  const displayName = name || account?.name || 'Você'
  const current: SidebarView =
    route.name === 'settings'
      ? 'settings'
      : (view === 'room' && !room) || (view === 'friends' && !account) || (view === 'group' && !activeGroup)
        ? 'home'
        : view
  const mini = Boolean(room) && current !== 'room'

  const roomLabel = useCallback(
    (code: string) =>
      groups.groups.find((group) => group.rooms.some((item) => item.code === code))?.name ?? code,
    [groups],
  )
  const roomGroup = groups.groups.find((group) => group.rooms.some((item) => item.code === activeCode)) ?? null
  const groupRoomName = roomGroup?.rooms.find((item) => item.code === activeCode)?.name

  const live = friends.friends.filter((friend) => friend.streaming)
  const online = friends.friends.filter((friend) => {
    if (!friend.online) return false
    if (!room) return !friend.streaming
    return friend.streaming !== room.code && !people.some((item) => sameName(item, friend.name))
  })
  const requests = friends.incoming.length + friends.invites.length + groups.incoming.length

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 3200)
    return () => window.clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    if (!liveNotice) return
    const timer = window.setTimeout(() => onLiveNoticeDone?.(), 12_000)
    return () => window.clearTimeout(timer)
  }, [liveNotice, onLiveNoticeDone])

  useEffect(() => {
    const query = window.matchMedia(NARROW)
    const sync = () => setCollapsed(startsCollapsed())
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [])

  useEffect(() => {
    setView((before) => (activeCode ? 'room' : before === 'room' ? 'home' : before))
    setRoomGlow([])
    if (!activeCode) {
      setPeople([])
      setImmersive(false)
    }
  }, [activeCode])

  useEffect(() => {
    if (selectedGroup) localStorage.setItem(GROUP_KEY, selectedGroup)
    else localStorage.removeItem(GROUP_KEY)
  }, [selectedGroup])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (drawer) setDrawer(false)
        else if (route.name === 'settings') closeSettings()
        return
      }
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return
      if (event.key.toLowerCase() !== 'k') return
      event.preventDefault()
      setPaletteOpen((open) => !open)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [route, room, drawer])

  function closeSettings() {
    location.hash = room ? `#/sala/${room.code}${room.host ? '?host=1' : ''}` : ''
  }

  function go(next: View) {
    setView(next)
    setDrawer(false)
    if (route.name === 'settings') closeSettings()
  }

  function openSettings() {
    setDrawer(false)
    location.hash = '#/config'
  }

  function toggleSidebar() {
    if (drawer) {
      setDrawer(false)
      return
    }
    const next = !collapsed
    setCollapsed(next)
    if (!window.matchMedia(NARROW).matches) localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0')
  }

  function createRoom() {
    inviteAfterJoin.current = null
    setDrawer(false)
    location.hash = `#/sala/${randomCode()}?host=1`
  }

  function joinRoom(value: string) {
    const parsed = extractCode(value)
    if (parsed.length < 4) return 'Informe o código da sala ou cole o link recebido.'
    inviteAfterJoin.current = null
    if (parsed === activeCode) go('room')
    else {
      setDrawer(false)
      location.hash = `#/sala/${parsed}`
    }
    return ''
  }

  const sendInvite = useCallback(
    async (id: string) => {
      if (!onInviteFriend) return false
      try {
        setNotice(await onInviteFriend(id))
        return true
      } catch (err) {
        setNotice(err instanceof Error ? err.message : 'Não foi possível convidar.')
        return false
      }
    },
    [onInviteFriend],
  )

  const invitees: Invitee[] = onInviteFriend
    ? online
        .map((friend) => ({
          friend,
          toGroup: Boolean(roomGroup && !roomGroup.members.includes(friend.id)),
          pending: Boolean(roomGroup?.pending.some((invite) => invite.to.id === friend.id)),
        }))
        .filter((invitee) => !invitee.toGroup || roomGroup?.owner)
    : []

  async function inviteToRoom({ friend, toGroup }: Invitee) {
    if (!toGroup || !roomGroup || !onInviteToGroup) return sendInvite(friend.id)
    try {
      setNotice((await onInviteToGroup(roomGroup.id, friend.id)).message)
      return true
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Não foi possível convidar.')
      return false
    }
  }

  function inviteFriend(friend: Friend) {
    if (room) {
      const invitee = invitees.find((item) => item.friend.id === friend.id)
      if (invitee) void inviteToRoom(invitee)
      else void sendInvite(friend.id)
      return
    }
    createRoom()
    inviteAfterJoin.current = friend.id
  }

  const sendInviteRef = useRef(sendInvite)
  sendInviteRef.current = sendInvite

  const handleJoined = useCallback((code: string) => {
    setRecent((list) => (list[0] === code ? list : writeRecent([code, ...list.filter((item) => item !== code)])))
    const waiting = inviteAfterJoin.current
    inviteAfterJoin.current = null
    if (waiting) void sendInviteRef.current(waiting)
  }, [])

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
      return
    }
    if (!onAddFriend) return
    const done = await runFriendAction(() => onAddFriend(clean))
    if (done) setFriendCode('')
  }

  useEffect(() => {
    const invited = friendInvite?.trim().toUpperCase()
    if (!invited || !account) return
    if (usedInvite.current === invited) return
    usedInvite.current = invited
    go('friends')
    setFriendCode(invited)
    void addByCode(invited).finally(() => onFriendInviteDone?.())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [friendInvite, account])

  function openFriends() {
    setFriendError('')
    setFriendMessage('')
    go('friends')
  }

  function openGroup(id: string) {
    setSelectedGroup(id)
    setGroupError('')
    setGroupMessage('')
    go('group')
  }

  function openNewGroup() {
    if (!account) {
      setNotice('Entre na sua conta para criar grupos.')
      return
    }
    setGroupError('')
    setGroupMessage('')
    go('new-group')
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
    const clean = groupName.trim()
    if (!clean) return
    const result = await runGroupAction(onCreateGroup ? () => onCreateGroup(clean) : undefined)
    if (!result?.group) return
    setGroupName('')
    setSelectedGroup(result.group)
    setView('group')
  }

  async function acceptGroupInvite(id: string) {
    const result = await runGroupAction(onAcceptGroupInvite ? () => onAcceptGroupInvite(id) : undefined)
    if (result?.group) openGroup(result.group)
  }

  const paletteItems: PaletteItem[] = [
    ...live.map((friend) => ({
      id: `live-${friend.id}`,
      group: 'Ao vivo',
      label: friend.name,
      meta: friend.streaming ? roomLabel(friend.streaming) : undefined,
      person: friend.name,
      live: true,
      run: () => friend.streaming && joinRoom(friend.streaming),
    })),
    ...recent.map((item) => ({
      id: `room-${item}`,
      group: 'Recentes',
      label: `Sala ${item}`,
      icon: 'screen' as const,
      run: () => joinRoom(item),
    })),
    ...(account
      ? friends.friends
          .filter((friend) => !friend.streaming)
          .map((friend) => ({
            id: `friend-${friend.id}`,
            group: 'Amigos',
            label: friend.name,
            meta: friend.online ? 'Online' : undefined,
            person: friend.name,
            run: openFriends,
          }))
      : []),
    ...groups.groups.map((group) => ({
      id: `group-${group.id}`,
      group: 'Grupos',
      label: group.name,
      icon: 'people' as const,
      run: () => openGroup(group.id),
    })),
    { id: 'action-create', group: 'Ações', label: 'Criar sala', icon: 'plus', run: createRoom },
    {
      id: 'action-join',
      group: 'Ações',
      label: 'Entrar com código',
      icon: 'arrow',
      run: () => {
        go('home')
        setFocusCode((count) => count + 1)
      },
    },
    ...(account
      ? [{ id: 'action-friends', group: 'Ações', label: 'Amigos', icon: 'people' as const, run: openFriends }]
      : []),
    { id: 'action-settings', group: 'Ações', label: 'Configurações', icon: 'gear', run: openSettings },
  ]

  const glow =
    current === 'room' && roomGlow.length > 0
      ? roomGlow
      : current === 'home' && homeGlow
        ? [homeGlow]
        : current === 'group' && activeGroup
          ? [activeGroup.color]
          : [ACCENT]
  const desktop = Boolean(window.sinal?.isDesktop)

  return (
    <div
      className={`p-shell${immersive ? ' is-immersive' : ''}${mini ? ' has-mini' : ''}${desktop ? ' is-desktop' : ''}${
        current === 'room' ? ' in-room' : ''
      }`}
    >
      <div className={`p-glow${glow.length > 1 ? ' is-split' : ''}`} aria-hidden="true">
        <i style={{ color: glow[0] }} />
        <i style={{ color: glow[1] ?? glow[0] }} />
      </div>
      {desktop && (
        <div className="p-strip">
          <WindowControls />
        </div>
      )}

      <Sidebar
        view={current}
        collapsed={collapsed && !drawer}
        open={drawer}
        name={displayName}
        signedIn={Boolean(account)}
        requests={requests}
        news={news}
        inRoom={Boolean(room)}
        live={live}
        online={online}
        groups={groups.groups}
        selectedGroup={selectedGroup}
        peopleRef={setPeopleSlot}
        onToggle={toggleSidebar}
        onSearch={() => {
          setDrawer(false)
          setPaletteOpen(true)
        }}
        onHome={() => go('home')}
        onFriends={openFriends}
        onGroup={openGroup}
        onNewGroup={openNewGroup}
        onSettings={openSettings}
        onJoin={joinRoom}
        onInvite={onInviteFriend ? inviteFriend : undefined}
      />
      {drawer && <div className="p-scrim" onClick={() => setDrawer(false)} aria-hidden="true" />}

      <main className="p-main">
        <div className="p-phone-bar">
          <button
            type="button"
            className="icon-button"
            aria-label="Abrir menu"
            aria-expanded={drawer}
            aria-controls="p-side"
            onClick={() => setDrawer(true)}
          >
            <MenuIcon />
          </button>
          <Logo />
          <button type="button" className="icon-button" aria-label="Buscar" onClick={() => setPaletteOpen(true)}>
            <SearchIcon />
          </button>
        </div>

        {current === 'home' && (
          <Home
            live={live}
            online={online}
            recent={recent}
            roomLabel={roomLabel}
            focusCode={focusCode}
            onGlow={setHomeGlow}
            onCreate={createRoom}
            onJoin={joinRoom}
            onForget={(code) => setRecent((list) => writeRecent(list.filter((item) => item !== code)))}
            onInvite={onInviteFriend ? inviteFriend : undefined}
          />
        )}

        {current === 'friends' && account && (
          <Friends
            friends={friends}
            groupInvites={groups.incoming}
            myCode={account.code}
            code={friendCode}
            onCode={setFriendCode}
            busy={friendBusy || groupBusy}
            error={friendError || groupError}
            message={friendMessage || groupMessage}
            onError={setFriendError}
            alerts={liveAlerts}
            onToggleAlert={(id) => onToggleLiveAlert?.(id)}
            roomLabel={roomLabel}
            onAdd={() => void addByCode(friendCode)}
            onJoin={joinRoom}
            onInvite={onInviteFriend ? inviteFriend : undefined}
            onAccept={(id) => void runFriendAction(() => onAcceptFriend?.(id))}
            onDecline={(id) => void runFriendAction(() => onDeclineFriend?.(id))}
            onRemove={(id) => void runFriendAction(() => onRemoveFriend?.(id))}
            onBlock={(id) => void runFriendAction(() => onBlockFriend?.(id))}
            onUnblock={(id) => void runFriendAction(() => onUnblockFriend?.(id))}
            onAcceptInvite={(id) => void runFriendAction(() => onAcceptInvite?.(id))}
            onDeclineInvite={(id) => void runFriendAction(() => onDeclineInvite?.(id))}
            onAcceptGroup={(id) => void acceptGroupInvite(id)}
            onDeclineGroup={(id) =>
              void runGroupAction(onDeclineGroupInvite ? () => onDeclineGroupInvite(id) : undefined)
            }
          />
        )}

        {current === 'group' && activeGroup && (
          <GroupPage
            key={activeGroup.id}
            group={activeGroup}
            friends={friends.friends}
            name={displayName}
            activeCode={activeCode}
            busy={groupBusy}
            error={groupError}
            message={groupMessage}
            onJoin={joinRoom}
            onAddRoom={async (value) => {
              const clean = value.trim()
              if (!clean) return false
              return Boolean(
                await runGroupAction(
                  onCreateGroupRoom ? () => onCreateGroupRoom(activeGroup.id, clean) : undefined,
                ),
              )
            }}
            onRemoveRoom={(code) =>
              void runGroupAction(onDeleteGroupRoom ? () => onDeleteGroupRoom(activeGroup.id, code) : undefined)
            }
            onInvite={(id) =>
              void runGroupAction(onInviteToGroup ? () => onInviteToGroup(activeGroup.id, id) : undefined)
            }
          />
        )}

        {current === 'new-group' && (
          <div className="p-view">
            <form
              className="new-group"
              onSubmit={(event) => {
                event.preventDefault()
                void createGroup()
              }}
            >
              <h1>Novo grupo</h1>
              <div className="inline-form">
                <input
                  value={groupName}
                  onChange={(event) => setGroupName(event.target.value)}
                  placeholder="Nome do grupo"
                  aria-label="Nome do grupo"
                  maxLength={24}
                  autoFocus
                />
                <button type="submit" className="button primary large" disabled={groupBusy || !groupName.trim()}>
                  Criar
                </button>
              </div>
              {groupError && (
                <p className="field-error" role="alert">
                  {groupError}
                </p>
              )}
            </form>
          </div>
        )}

        {current === 'settings' && (
          <Settings
            account={account}
            name={name}
            news={news}
            onNewsSeen={() => setNews(false)}
            onNameChange={onNameChange}
            onSignIn={onSignIn}
            onSignOut={onSignOut}
            onClose={closeSettings}
          />
        )}

        {room && (
          <Room
            key={room.code}
            code={room.code}
            isOwner={room.host}
            title={groupRoomName}
            invitees={invitees}
            onInvite={inviteToRoom}
            mini={mini}
            onExpand={() => go('room')}
            peopleSlot={peopleSlot}
            onPeople={setPeople}
            onLight={setRoomGlow}
            onImmersiveChange={setImmersive}
            onJoined={handleJoined}
            onShareChange={onShareChange}
          />
        )}
      </main>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} items={paletteItems} />

      {liveNotice?.streaming && (
        <div
          className="live-notice"
          role="status"
          style={{ '--person': personColor(liveNotice.name) } as CSSProperties}
        >
          <Avatar name={liveNotice.name} />
          <span>{liveNotice.name} está ao vivo</span>
          <button
            type="button"
            className="button person"
            onClick={() => {
              if (liveNotice.streaming) joinRoom(liveNotice.streaming)
              onLiveNoticeDone?.()
            }}
          >
            Entrar
          </button>
          <button type="button" className="icon-button" aria-label="Fechar aviso" onClick={onLiveNoticeDone}>
            <CloseIcon size={16} />
          </button>
        </div>
      )}

      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
    </div>
  )
}
