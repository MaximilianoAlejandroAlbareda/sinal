import { useEffect, useRef, useState } from 'react'
import { LATEST } from '../lib/changelog'
import { readSettings, SETTINGS_EVENT } from '../lib/settings'
import { createTelemetryBuffer, TELEMETRY_FLUSH_MS } from '../lib/telemetry'
import type { StreamStats, ViewerStat } from '../lib/useRoom'

export function useTelemetry({
  available,
  selfId,
  native,
  stats,
  viewerStats,
  send,
}: {
  available: boolean
  selfId: string | null
  native: boolean
  stats: StreamStats
  viewerStats: ViewerStat[]
  send: (message: Record<string, unknown>) => void
}) {
  const [allowed, setAllowed] = useState(() => readSettings().telemetry)
  const bufferRef = useRef(createTelemetryBuffer())
  const nativeRef = useRef(native)
  const on = available && allowed && selfId !== null

  useEffect(() => {
    nativeRef.current = native
  }, [native])

  useEffect(() => {
    const onSettings = () => setAllowed(readSettings().telemetry)
    window.addEventListener(SETTINGS_EVENT, onSettings)
    return () => window.removeEventListener(SETTINGS_EVENT, onSettings)
  }, [])

  useEffect(() => {
    if (!on) return
    const at = Date.now()
    for (const row of stats.peers) bufferRef.current.addSend(row, stats.capture, at)
  }, [on, stats])

  useEffect(() => {
    if (!on) return
    const at = Date.now()
    for (const row of viewerStats) bufferRef.current.addReceive(row, at)
  }, [on, viewerStats])

  useEffect(() => {
    if (!on) return
    send({ type: 'telemetry-consent', on: true })
    const timer = window.setInterval(() => {
      const samples = bufferRef.current.take()
      if (!samples.length) return
      send({
        type: 'telemetry',
        sentAt: Date.now(),
        version: LATEST,
        desktop: Boolean(window.sinal?.isDesktop),
        quality: readSettings().quality,
        native: nativeRef.current,
        samples,
      })
    }, TELEMETRY_FLUSH_MS)
    return () => {
      window.clearInterval(timer)
      bufferRef.current.take()
      send({ type: 'telemetry-consent', on: false })
    }
  }, [on, selfId, send])
}
