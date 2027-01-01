import { useEffect, useState } from 'react'
import { infoLog } from '../lib/diagnostics'
import { explainLateVideo, localNetworkState, type LateVideo } from '../lib/localNetwork'

const LATE_MS = 10_000

export function useLateVideo(waiting: boolean): LateVideo | null {
  const [late, setLate] = useState<LateVideo | null>(null)

  useEffect(() => {
    setLate(null)
    if (!waiting || window.sinal) return
    let alive = true
    const timer = window.setTimeout(async () => {
      const state = await localNetworkState(navigator.permissions as never)
      if (!alive) return
      const connection = (navigator as { connection?: { type?: string } }).connection?.type
      const reason = explainLateVideo({
        state,
        secure: location.protocol === 'https:',
        touch: window.matchMedia('(pointer: coarse)').matches,
        connection,
      })
      infoLog('rtc', 'transmissão não chegou', { state, reason, connection: connection ?? '' })
      setLate(reason)
    }, LATE_MS)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [waiting])

  return late
}
