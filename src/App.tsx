import { useEffect, useState } from 'react'
import Home from './pages/Home'
import Room from './pages/Room'
import UpdateBanner from './components/UpdateBanner'
import { parseHash, type Route } from './lib/roomRoute'

// Reexportado porque já era importado daqui; a regra em si vive em lib/roomRoute.
export { parseHash } from './lib/roomRoute'

export default function App() {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash))

  useEffect(() => {
    const onChange = () => setRoute(parseHash(location.hash))
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])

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
        <Home />
      )}
    </>
  )
}
