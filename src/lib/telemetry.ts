import type { PeerStat, StreamStats, ViewerStat } from './useRoom'

export const TELEMETRY_FLUSH_MS = 5_000
export const TELEMETRY_MAX_SAMPLES = 400

export type TelemetrySample = {
  kind: 'send' | 'receive'
  at: number
  peer: string
  role: string
} & Record<string, string | number | boolean | null>

type Totals = Record<string, number>

export function createTelemetryBuffer() {
  let samples: TelemetrySample[] = []
  const totals = new Map<string, Totals>()

  const increases = (key: string, current: Totals): Totals => {
    const previous = totals.get(key)
    totals.set(key, current)
    return Object.fromEntries(
      Object.entries(current).map(([name, value]) => {
        const before = previous?.[name] ?? value
        return [name, value >= before ? value - before : value]
      }),
    )
  }

  const push = (sample: TelemetrySample) => {
    samples.push(sample)
    if (samples.length > TELEMETRY_MAX_SAMPLES) samples = samples.slice(-TELEMETRY_MAX_SAMPLES)
  }

  return {
    addSend(row: PeerStat, capture: StreamStats['capture'], at: number) {
      const screen = row.role === 'screen'
      push({
        kind: 'send',
        at,
        peer: row.id,
        role: row.role,
        kbps: row.kbps,
        fps: row.fps,
        width: row.width,
        height: row.height,
        rtt: row.rtt,
        limiter: row.limiter,
        encoder: row.encoderImplementation,
        hardware: row.powerEfficientEncoder,
        targetKbps: row.targetKbps,
        availableKbps: row.availableKbps,
        qp: row.qp,
        codec: row.codec,
        route: row.route,
        lossPct: row.lossPct,
        encodeMs: row.encodeMs,
        sendDelayMs: row.sendDelayMs,
        captureFps: screen ? row.captureFps : null,
        maxBitrateKbps: row.maxBitrateKbps,
        maxFramerate: row.maxFramerate,
        scale: row.scale,
        sourceWidth: screen ? (capture?.width ?? null) : null,
        sourceHeight: screen ? (capture?.height ?? null) : null,
        ...increases(`send:${row.id}:${row.role}`, { nack: row.nack, pli: row.pli, fir: row.fir }),
      })
    },
    addReceive(row: ViewerStat, at: number) {
      if (row.role === 'camera' && row.width === 0) return
      push({
        kind: 'receive',
        at,
        peer: row.id,
        role: row.role,
        kbps: row.kbps,
        fps: row.fps,
        width: row.width,
        height: row.height,
        rtt: row.rtt,
        lossPct: row.lossPct,
        jitterMs: row.jitterMs,
        audioKbps: row.audioKbps,
        audioJitterMs: row.audioJitterMs,
        droppedFrames: row.droppedFrames,
        jitterBufferMs: row.jitterBufferMs,
        decoder: row.decoder,
        route: row.route,
        ...increases(`receive:${row.id}:${row.role}`, {
          freezes: row.freezes,
          freezeMs: row.freezeMs,
          nack: row.nack,
          pli: row.pli,
        }),
      })
    },
    take(): TelemetrySample[] {
      const taken = samples
      samples = []
      return taken
    },
  }
}
