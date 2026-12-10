import { useEffect, useState } from 'react'
import Home from '../pages/Home'
import { EMPTY_FRIENDS, type Friend, type FriendsState } from '../lib/presence'
import type { Account } from '../lib/identity'

/**
 * Rota de desenvolvimento da tela inicial: abre em `#/proto` e mostra a Home com
 * conta, amigos e cartão falsos, para conferir o desenho antes de mexer no app.
 * Nada aqui chega ao servidor. A rota e o carregamento ficam em `App.tsx`, que
 * importa este arquivo por import dinâmico só no modo de dev.
 */
const DAY = 24 * 60 * 60 * 1000
const ACCOUNT: Account = { id: 'proto-ana', name: 'Ana', code: 'A7QF2M4K' }

/** Amigo falso: o código é só um rótulo de tela. */
function friend(id: string, name: string, online: boolean): Friend {
  return { id, name, code: id.slice(2).toUpperCase().padEnd(8, '2'), online }
}

const beto = friend('f-beto', 'Beto', true)
const duda = friend('f-duda', 'Duda', true)

function initialFriends(): FriendsState {
  const now = Date.now()
  return {
    friends: [beto, friend('f-carla', 'Carla', false)],
    incoming: [{ id: 'req-duda', expiresAt: now + DAY, user: duda }],
    outgoing: [{ id: 'req-elias', expiresAt: now + DAY, user: friend('f-elias', 'Elias', false) }],
    blocked: [friend('f-fabio', 'Fábio', false)],
    invites: [{ id: 'inv-beto', room: 'U9FH', fromName: 'Beto', expiresAt: now + DAY, from: beto }],
  }
}

export default function PrototypeHome() {
  const [me, setMe] = useState<Account | null>(ACCOUNT)
  const [friends, setFriends] = useState<FriendsState>(initialFriends)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 2600)
    return () => window.clearTimeout(timer)
  }, [notice])

  // Cada ação muda a lista falsa e devolve a frase que a Home mostra, como a resposta do servidor.
  function run(change: (state: FriendsState) => FriendsState, message: string) {
    setFriends(change)
    return Promise.resolve(message)
  }

  const addFriend = (code: string) =>
    run(
      (state) => ({
        ...state,
        outgoing: [
          ...state.outgoing,
          { id: `req-${code}`, expiresAt: Date.now() + DAY, user: friend(`f-${code.toLowerCase()}`, 'Novo amigo', false) },
        ],
      }),
      `Pedido enviado para ${code}.`,
    )

  const acceptFriend = (id: string) => {
    const request = friends.incoming.find((item) => item.id === id)
    return run(
      (state) => ({
        ...state,
        incoming: state.incoming.filter((item) => item.id !== id),
        friends: request ? [...state.friends, { ...request.user, online: true }] : state.friends,
      }),
      request ? `Agora você e ${request.user.name} são amigos.` : 'Pedido aceito.',
    )
  }

  const declineFriend = (id: string) =>
    run((state) => ({ ...state, incoming: state.incoming.filter((item) => item.id !== id) }), 'Pedido recusado.')

  const removeFriend = (id: string) => {
    const person = friends.friends.find((item) => item.id === id)
    return run(
      (state) => ({ ...state, friends: state.friends.filter((item) => item.id !== id) }),
      `${person?.name ?? 'A pessoa'} saiu da sua lista.`,
    )
  }

  const blockFriend = (id: string) => {
    const person = friends.friends.find((item) => item.id === id)
    return run(
      (state) => ({
        ...state,
        friends: state.friends.filter((item) => item.id !== id),
        incoming: state.incoming.filter((item) => item.user.id !== id),
        outgoing: state.outgoing.filter((item) => item.user.id !== id),
        blocked: person ? [...state.blocked, { ...person, online: false }] : state.blocked,
      }),
      `${person?.name ?? 'A pessoa'} foi bloqueado.`,
    )
  }

  const unblockFriend = (id: string) => {
    const person = friends.blocked.find((item) => item.id === id)
    return run(
      (state) => ({ ...state, blocked: state.blocked.filter((item) => item.id !== id) }),
      `${person?.name ?? 'A pessoa'} foi desbloqueado.`,
    )
  }

  const acceptInvite = (id: string) => {
    const invite = friends.invites.find((item) => item.id === id)
    return run(
      (state) => ({ ...state, invites: state.invites.filter((item) => item.id !== id) }),
      invite ? `No app, você entraria na sala ${invite.room}.` : 'Convite aceito.',
    )
  }

  const declineInvite = (id: string) =>
    run((state) => ({ ...state, invites: state.invites.filter((item) => item.id !== id) }), 'Convite recusado.')

  const signIn = async () => {
    setMe(ACCOUNT)
    setFriends(initialFriends())
  }

  const signOut = async () => {
    setMe(null)
    setFriends(EMPTY_FRIENDS)
  }

  // Criar e entrar na sala mostram o destino num aviso: o protótipo não abre sala.
  const enterRoom = (code: string) => setNotice(`Protótipo: no app, abriria a sala ${code}.`)

  return (
    <>
      <Home
        account={me}
        onSignIn={signIn}
        onSignOut={signOut}
        friends={friends}
        onAddFriend={addFriend}
        onAcceptFriend={acceptFriend}
        onDeclineFriend={declineFriend}
        onRemoveFriend={removeFriend}
        onBlockFriend={blockFriend}
        onUnblockFriend={unblockFriend}
        onAcceptInvite={acceptInvite}
        onDeclineInvite={declineInvite}
        onEnterRoom={enterRoom}
      />
      {notice && (
        <div
          role="status"
          style={{
            position: 'fixed',
            bottom: '24px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 40,
            padding: '10px 16px',
            borderRadius: '999px',
            border: '1px solid rgba(255, 255, 255, 0.12)',
            background: 'rgba(16, 18, 19, 0.95)',
            color: '#f5f5f7',
            fontSize: '12.5px',
            fontWeight: 600,
            boxShadow: '0 16px 40px rgba(0, 0, 0, 0.5)',
            backdropFilter: 'blur(14px)',
            pointerEvents: 'none',
          }}
        >
          {notice}
        </div>
      )}
    </>
  )
}
