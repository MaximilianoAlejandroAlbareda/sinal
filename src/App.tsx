import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import Home from './pages/Home'
import Room from './pages/Room'
import UpdateBanner from './components/UpdateBanner'
import { parseHash, type Route } from './lib/roomRoute'
import { EMPTY_FRIENDS, Presence, type FriendsState, type PresenceState, type RoomInvite } from './lib/presence'
import type { Account } from './lib/identity'
import { localClientId } from './lib/signaling'
import { playInvite } from './lib/sounds'
import { readSettings } from './lib/settings'
import Settings from './pages/Settings'

// Reexportado porque já era importado daqui; a regra em si vive em lib/roomRoute.
export { parseHash } from './lib/roomRoute'

/**
 * Rotas de desenvolvimento: a tela e os dados falsos entram por import dinâmico, e
 * os nomes ficam aqui. No bundle de produção a condição é falsa, então o Rollup não
 * inclui `src/dev/*` — e as rotas também não respondem.
 */
const PROTOTYPE_START_HASH = '#/proto'
const PROTOTYPE_ROOM_HASH = '#/proto/palco'
const PrototypeHome = import.meta.env.DEV ? lazy(() => import('./dev/PrototypeHome')) : null
const PrototypeRoom = import.meta.env.DEV ? lazy(() => import('./dev/PrototypeRoom')) : null

type Prototype = 'inicio' | 'sala' | null

function prototypeRoute(hash: string): Prototype {
  if (!PrototypeHome) return null
  const clean = hash.replace(/\/+$/, '')
  if (clean === PROTOTYPE_ROOM_HASH) return 'sala'
  if (clean === PROTOTYPE_START_HASH) return 'inicio'
  return null
}

/**
 * Convite ao vivo: som e notificação do sistema, e o clique leva direto para a sala.
 * O cartão na tela não depende disto — ele vem no retrato da lista e fica lá.
 */
function avisarConvite(invite: RoomInvite) {
  playInvite()
  // O som já respeita a preferência; a notificação do sistema tem a dela.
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
    // Sem notificação do sistema (ou sem permissão) o som e o cartão continuam.
  }
}

export default function App() {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash))
  // Rotas de desenvolvimento (#/proto e #/proto/palco): só respondem fora da versão publicada.
  const [prototype, setPrototype] = useState<Prototype>(() => prototypeRoute(location.hash))
  const [account, setAccount] = useState<Account | null>(null)
  const [friends, setFriends] = useState<FriendsState>(EMPTY_FRIENDS)
  const [friendInvite, setFriendInvite] = useState<string | null>(null)
  const presence = useRef<Presence | null>(null)

  useEffect(() => {
    const onChange = () => {
      setRoute(parseHash(location.hash))
      setPrototype(prototypeRoute(location.hash))
    }
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])

  // A conta vive numa conexão própria, fora da sala: se ela cair, a transmissão
  // não pode cair junto — e cair da sala não pode apagar quem está online. No
  // navegador não há conta, e a tela inicial segue só com o nome da sala.
  useEffect(() => {
    if (!window.sinal?.isDesktop) return
    const client = new Presence((state: PresenceState) => setAccount(state.account))
    presence.current = client
    const stopFriends = client.onFriends(setFriends)
    const stopInvites = client.onInvite(avisarConvite)
    return () => {
      stopInvites()
      stopFriends()
      client.close()
      presence.current = null
    }
  }, [])

  // O servidor só deixa convidar de dentro da sala: o app conta em que sala está a
  // cada troca de rota, e o canal da conta leva isso junto no login e na reconexão.
  useEffect(() => {
    const client = presence.current
    if (!client) return
    client.setRoom(route.name === 'room' ? route.code : null, localClientId())
  }, [route])

  // Login pelo navegador do sistema, no processo principal: o renderer não pode
  // abrir janela nem receber o retorno do loopback.
  const signIn = async () => {
    const client = presence.current
    if (!client) throw new Error('Entrar com o Google só funciona no app.')
    await client.login()
  }

  const signOut = async () => {
    await presence.current?.logout()
  }

  // Ação de amizade sempre passa pela conexão da conta: sem ela não há a quem pedir.
  const withPresence = <T,>(run: (client: Presence) => Promise<T>) => {
    const client = presence.current
    if (!client) return Promise.reject(new Error('Entre na sua conta para usar os amigos.'))
    return run(client)
  }

  // Aceitar convite leva para a sala do convite; a mensagem que volta é a do servidor.
  const acceptInvite = async (id: string) => {
    const result = await withPresence((client) => client.acceptInvite(id))
    if (result.room) location.hash = `#/sala/${result.room}`
    return result.message
  }

  const declineInvite = async (id: string) =>
    (await withPresence((client) => client.declineInvite(id))).message

  // Link sinal://sala/CODE: o processo principal traz a janela da bandeja e manda o
  // código. Com o app já aberto ele chega pelo evento; na abertura pelo link, o que
  // ficou guardado enquanto a página carregava é buscado aqui.
  useEffect(() => {
    const open = (code: string | null) => {
      if (code) location.hash = `#/sala/${code}`
    }
    const off = window.sinal?.onOpenRoom?.(open)
    const pending = window.sinal?.takePendingRoom?.()
    if (pending) void pending.then(open).catch(() => {})
    return () => off?.()
  }, [])

  // Convite sinal://amigo/CODE: entrega o código para a Home, que manda o pedido
  // quando houver conta — sem login, o código fica no campo até alguém entrar.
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
      {prototype === 'inicio' && PrototypeHome ? (
        <Suspense fallback={null}>
          <PrototypeHome />
        </Suspense>
      ) : prototype === 'sala' && PrototypeRoom ? (
        <Suspense fallback={null}>
          <PrototypeRoom />
        </Suspense>
      ) : route.name === 'room' ? (
        <Room
          key={route.code}
          code={route.code}
          isOwner={route.host}
          friends={friends}
          onInvite={(id) => withPresence((client) => client.inviteFriend(id)).then((result) => result.message)}
        />
      ) : route.name === 'settings' ? (
        <Settings
          account={account}
          onSignIn={window.sinal?.isDesktop ? signIn : undefined}
          onSignOut={signOut}
        />
      ) : (
        <Home
          account={account}
          onSignIn={window.sinal?.isDesktop ? signIn : undefined}
          onSignOut={signOut}
          friends={friends}
          friendInvite={friendInvite}
          onFriendInviteDone={() => setFriendInvite(null)}
          onAddFriend={(code) => withPresence((client) => client.requestFriend(code))}
          onAcceptFriend={(id) => withPresence((client) => client.acceptFriend(id))}
          onDeclineFriend={(id) => withPresence((client) => client.declineFriend(id))}
          onRemoveFriend={(id) => withPresence((client) => client.removeFriend(id))}
          onBlockFriend={(id) => withPresence((client) => client.blockFriend(id))}
          onUnblockFriend={(id) => withPresence((client) => client.unblockFriend(id))}
          onAcceptInvite={acceptInvite}
          onDeclineInvite={declineInvite}
        />
      )}
    </>
  )
}
