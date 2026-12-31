import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import Shell from './pages/Shell'
import Welcome from './pages/Welcome'
import UpdateBanner from './components/UpdateBanner'
import { parseHash, type Route } from './lib/roomRoute'
import {
  EMPTY_FRIENDS,
  EMPTY_GROUPS,
  Presence,
  type Friend,
  type FriendsState,
  type GroupsState,
  type PresenceState,
  type RoomInvite,
} from './lib/presence'
import type { Account } from './lib/identity'
import { localClientId } from './lib/signaling'
import { playInvite } from './lib/sounds'
import { readSettings } from './lib/settings'
import { readLiveAlerts, watchLive, writeLiveAlerts, type LiveWatch } from './lib/liveAlerts'
import { useIdleClass } from './hooks/useIdleClass'

export { parseHash } from './lib/roomRoute'

const PROTOTYPE_ROOM_HASH = '#/proto/palco'
const PrototypeRoom = import.meta.env.DEV ? lazy(() => import('./dev/PrototypeRoom')) : null

type Prototype = 'sala' | null

function prototypeRoute(hash: string): Prototype {
  if (!PrototypeRoom) return null
  const clean = hash.replace(/\/+$/, '')
  if (clean === PROTOTYPE_ROOM_HASH) return 'sala'
  return null
}

function avisarConvite(invite: RoomInvite) {
  playInvite()
  if (!readSettings().notify) return
  try {
    const aviso = new Notification('Convite para a sala', {
      body: `${invite.fromName} chamou você para a sala ${invite.room}.`,
    })
    aviso.onclick = () => {
      location.hash = `#/sala/${invite.room}`
      window.focus()
      aviso.close()
    }
  } catch {
  }
}

function avisarAoVivo(friend: Friend) {
  if (!readSettings().notify || document.hasFocus()) return
  try {
    const aviso = new Notification(`${friend.name} está ao vivo`)
    aviso.onclick = () => {
      location.hash = `#/sala/${friend.streaming}`
      window.focus()
      aviso.close()
    }
  } catch {
  }
}

export default function App() {
  useIdleClass()
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash))
  const [prototype, setPrototype] = useState<Prototype>(() => prototypeRoute(location.hash))
  const [account, setAccount] = useState<Account | null>(null)
  const [needsName, setNeedsName] = useState(() => !localStorage.getItem('sinal:nome'))
  const [name, setName] = useState(() => localStorage.getItem('sinal:nome') ?? '')
  const [friends, setFriends] = useState<FriendsState>(EMPTY_FRIENDS)
  const [groups, setGroups] = useState<GroupsState>(EMPTY_GROUPS)
  const [friendInvite, setFriendInvite] = useState<string | null>(null)
  const [sharing, setSharing] = useState<{ code: string; on: boolean } | null>(null)
  const [room, setRoom] = useState<{ code: string; host: boolean } | null>(() =>
    route.name === 'room' ? { code: route.code, host: route.host } : null,
  )
  const presence = useRef<Presence | null>(null)
  const [liveAlerts, setLiveAlerts] = useState<string[]>(() => readLiveAlerts())
  const [liveNotice, setLiveNotice] = useState<Friend | null>(null)
  const liveWatch = useRef<LiveWatch>(new Map())

  useEffect(() => {
    const onChange = () => {
      setRoute(parseHash(location.hash))
      setPrototype(prototypeRoute(location.hash))
    }
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])

  useEffect(() => {
    if (!window.sinal?.isDesktop) return
    const client = new Presence((state: PresenceState) => setAccount(state.account))
    presence.current = client
    const stopFriends = client.onFriends(setFriends)
    const stopGroups = client.onGroups(setGroups)
    const stopInvites = client.onInvite(avisarConvite)
    return () => {
      stopInvites()
      stopGroups()
      stopFriends()
      client.close()
      presence.current = null
    }
  }, [])

  useEffect(() => {
    if (route.name === 'room') {
      setRoom((current) =>
        current && current.code === route.code && current.host === route.host
          ? current
          : { code: route.code, host: route.host },
      )
    } else if (route.name === 'home') {
      setRoom(null)
      setSharing(null)
    }
  }, [route])

  useEffect(() => {
    const client = presence.current
    if (!client) return
    client.setRoom(room?.code ?? null, localClientId())
  }, [room])

  const shareCode = room?.code ?? null
  const handleShareChange = useCallback(
    (on: boolean) => {
      setSharing(shareCode ? { code: shareCode, on } : null)
    },
    [shareCode],
  )

  useEffect(() => {
    presence.current?.setStreaming(Boolean(room && sharing && sharing.code === room.code && sharing.on))
  }, [room, sharing])

  useEffect(() => {
    if (!account) {
      liveWatch.current.clear()
      setLiveNotice(null)
      return
    }
    const started = watchLive(liveWatch.current, friends.friends, {
      alerts: liveAlerts,
      room: room?.code ?? null,
      now: Date.now(),
    })
    for (const friend of started) avisarAoVivo(friend)
    if (started.length > 0) {
      setLiveNotice(started[started.length - 1])
      return
    }
    setLiveNotice((current) =>
      current && friends.friends.some((friend) => friend.id === current.id && friend.streaming === current.streaming)
        ? current
        : null,
    )
  }, [friends, account, liveAlerts, room])

  const toggleLiveAlert = (id: string) => {
    setLiveAlerts((current) => {
      const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
      writeLiveAlerts(next)
      return next
    })
  }

  const closeLiveNotice = useCallback(() => setLiveNotice(null), [])

  const signIn = async () => {
    const client = presence.current
    if (!client) throw new Error('Entrar com o Google só funciona no app.')
    return client.login()
  }

  const finishSetup = (value: string) => {
    localStorage.setItem('sinal:nome', value)
    setName(value)
    setNeedsName(false)
  }

  const changeName = (value: string) => {
    const clean = value.trim().slice(0, 24)
    if (!clean) return
    localStorage.setItem('sinal:nome', clean)
    setName(clean)
  }

  const signOut = async () => {
    await presence.current?.logout()
  }

  const withPresence = <T,>(run: (client: Presence) => Promise<T>) => {
    const client = presence.current
    if (!client) return Promise.reject(new Error('Entre na sua conta para usar os amigos.'))
    return run(client)
  }

  const acceptInvite = async (id: string) => {
    const result = await withPresence((client) => client.acceptInvite(id))
    if (result.room) location.hash = `#/sala/${result.room}`
    return result.message
  }

  const declineInvite = async (id: string) =>
    (await withPresence((client) => client.declineInvite(id))).message

  useEffect(() => {
    const open = (code: string | null) => {
      if (code) location.hash = `#/sala/${code}`
    }
    const off = window.sinal?.onOpenRoom?.(open)
    const pending = window.sinal?.takePendingRoom?.()
    if (pending) void pending.then(open).catch(() => {})
    return () => off?.()
  }, [])

  useEffect(() => {
    const take = (code: string | null) => {
      if (code) setFriendInvite(code.trim().toUpperCase())
    }
    const off = window.sinal?.onAddFriend?.(take)
    const pending = window.sinal?.takePendingFriend?.()
    if (pending) void pending.then(take).catch(() => {})
    return () => off?.()
  }, [])

  return (
    <>
      <UpdateBanner />
      {prototype === 'sala' && PrototypeRoom ? (
        <Suspense fallback={null}>
          <PrototypeRoom />
        </Suspense>
      ) : needsName ? (
        <Welcome onSignIn={window.sinal?.isDesktop ? signIn : undefined} onDone={finishSetup} />
      ) : (
        <Shell
          route={route}
          room={room}
          account={account}
          name={name}
          onNameChange={changeName}
          onShareChange={handleShareChange}
          onSignIn={window.sinal?.isDesktop ? signIn : undefined}
          onSignOut={signOut}
          friends={friends}
          groups={groups}
          friendInvite={friendInvite}
          liveAlerts={liveAlerts}
          onToggleLiveAlert={toggleLiveAlert}
          liveNotice={liveNotice}
          onLiveNoticeDone={closeLiveNotice}
          onFriendInviteDone={() => setFriendInvite(null)}
          onAddFriend={(code) => withPresence((client) => client.requestFriend(code))}
          onAcceptFriend={(id) => withPresence((client) => client.acceptFriend(id))}
          onDeclineFriend={(id) => withPresence((client) => client.declineFriend(id))}
          onRemoveFriend={(id) => withPresence((client) => client.removeFriend(id))}
          onBlockFriend={(id) => withPresence((client) => client.blockFriend(id))}
          onUnblockFriend={(id) => withPresence((client) => client.unblockFriend(id))}
          onAcceptInvite={acceptInvite}
          onDeclineInvite={declineInvite}
          onInviteFriend={(id) => withPresence((client) => client.inviteFriend(id)).then((result) => result.message)}
          onCreateGroup={(name) => withPresence((client) => client.createGroup(name))}
          onCreateGroupRoom={(group, name) => withPresence((client) => client.createGroupRoom(group, name))}
          onDeleteGroupRoom={(group, room) => withPresence((client) => client.deleteGroupRoom(group, room))}
          onInviteToGroup={(group, id) => withPresence((client) => client.inviteToGroup(group, id))}
          onAcceptGroupInvite={(id) => withPresence((client) => client.acceptGroupInvite(id))}
          onDeclineGroupInvite={(id) => withPresence((client) => client.declineGroupInvite(id))}
        />
      )}
    </>
  )
}
