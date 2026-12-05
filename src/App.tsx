import { useEffect, useRef, useState } from 'react'
import Home from './pages/Home'
import Room from './pages/Room'
import UpdateBanner from './components/UpdateBanner'
import { parseHash, type Route } from './lib/roomRoute'
import { Presence, type PresenceState } from './lib/presence'
import type { Account } from './lib/identity'

// Reexportado porque já era importado daqui; a regra em si vive em lib/roomRoute.
export { parseHash } from './lib/roomRoute'

export default function App() {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash))
  const [account, setAccount] = useState<Account | null>(null)
  const presence = useRef<Presence | null>(null)

  useEffect(() => {
    const onChange = () => setRoute(parseHash(location.hash))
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
    return () => {
      client.close()
      presence.current = null
    }
  }, [])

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

  return (
    <>
      <UpdateBanner />
      {route.name === 'room' ? (
        <Room key={route.code} code={route.code} isOwner={route.host} />
      ) : (
        <Home
          account={account}
          onSignIn={window.sinal?.isDesktop ? signIn : undefined}
          onSignOut={signOut}
        />
      )}
    </>
  )
}
