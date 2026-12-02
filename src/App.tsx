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
