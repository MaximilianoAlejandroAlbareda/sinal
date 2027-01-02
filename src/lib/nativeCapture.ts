import { setTrackIdle, setTrackSourceInfo } from './captureConfig'
import { createNoiseFilter } from './noiseFilter'

export type NativeStartResult = {
  ok: boolean
  session?: number
  width?: number
  height?: number
  cursor?: string
  reason?: string
  interrupted?: boolean
}

type NativeApi = {
  nativeCapture?: boolean
  startNativeCapture?: (sourceId: string, requestId: number) => Promise<NativeStartResult>
  stopNativeCapture?: () => Promise<unknown>
}

export type NativeVideo = {
  track: MediaStreamTrack
  session: number
  stop: () => void
  info: () => { width: number; height: number; fps: number }
}

export type NativeVideoResult = { video: NativeVideo | null; reason: string; interrupted?: boolean }

export type FrameTimingState = {
  base: number | null
  lastWgc: number | null
  lastTimestamp: number
}

export type FpsMeter = {
  start: number | null
  last: number | null
  count: number
  fps: number
}

const DEFAULT_DURATION_US = 16667
const MAX_DURATION_US = 100000
const MAX_PENDING = 8
const IDLE_AFTER_MS = 1000
const IDLE_REPEAT_MS = 500
const SETTLE_AFTER_MS = 200
const SETTLE_REPEAT_MS = 100
const SETTLE_UNTIL_MS = 3000
const IDLE_WAKE_FPS = 5
const IDLE_GAP_MS = 250
const QUICK_WAKE_MS = 250
const QUICK_WAKE_FPS = 15
let nextRequestId = 0

export type IdleCursor = { timestamp: number; atMs: number }

export function idleRepeatDue(lastRealAt: number, lastRepeatAt: number, now: number): boolean {
  if (!(lastRealAt > 0)) return false
  const still = now - lastRealAt
  if (still < SETTLE_AFTER_MS) return false
  if (lastRepeatAt < lastRealAt) return true
  return now - lastRepeatAt >= (still < SETTLE_UNTIL_MS ? SETTLE_REPEAT_MS : IDLE_REPEAT_MS)
}

export function idleRepeatTiming(
  cursor: IdleCursor,
  nowMs: number,
): { timestamp: number; duration: number; atMs: number } | null {
  if (!(cursor.atMs > 0) || !(nowMs > cursor.atMs)) return null
  const timestamp = cursor.timestamp + Math.round((nowMs - cursor.atMs) * 1000)
  if (timestamp <= cursor.timestamp) return null
  const delta = timestamp - cursor.timestamp
  const duration = delta > 0 && delta <= MAX_DURATION_US ? delta : DEFAULT_DURATION_US
  return { timestamp, duration, atMs: nowMs }
}

export function idleAfterMeasurement(current: boolean, measuredFps: number | null): boolean {
  if (measuredFps === null || !Number.isFinite(measuredFps)) return current
  return measuredFps < IDLE_WAKE_FPS
}

const FPS_FALL_SAMPLES = 20

export type FpsCeilingState = { ceiling: number; rise: number; fall: number; fallPeak?: number }

export function createFpsCeiling(): FpsCeilingState {
  return { ceiling: 0, rise: 0, fall: 0 }
}

export function stepFpsCeiling(
  state: FpsCeilingState,
  measured: number,
  options: { riseSamples?: number; fallSamples?: number } = {},
): { state: FpsCeilingState; ceiling: number; changed: boolean } {
  const riseSamples = options.riseSamples ?? 2
  const fallSamples = options.fallSamples ?? FPS_FALL_SAMPLES
  const value = Number(measured)
  if (!(value > 0) || !Number.isFinite(value)) {
    return { state: { ...state }, ceiling: state.ceiling, changed: false }
  }
  if (!(state.ceiling > 0)) {
    return { state: { ceiling: value, rise: 0, fall: 0 }, ceiling: value, changed: true }
  }
  const tolerance = Math.max(2, state.ceiling * 0.05)
  if (value > state.ceiling + tolerance) {
    const rise = state.rise + 1
    if (rise >= riseSamples) {
      return { state: { ceiling: value, rise: 0, fall: 0 }, ceiling: value, changed: true }
    }
    return { state: { ...state, rise, fall: 0 }, ceiling: state.ceiling, changed: false }
  }
  if (value < state.ceiling - tolerance) {
    const fall = state.fall + 1
    const fallPeak = state.fall > 0 ? Math.max(state.fallPeak ?? 0, value) : value
    if (fall >= fallSamples) {
      return { state: { ceiling: fallPeak, rise: 0, fall: 0 }, ceiling: fallPeak, changed: true }
    }
    return { state: { ...state, fall, fallPeak, rise: 0 }, ceiling: state.ceiling, changed: false }
  }
  return { state: { ...state, rise: 0, fall: 0 }, ceiling: state.ceiling, changed: false }
}

export type SourceFps = { state: FpsCeilingState; sendFps: number; adaptiveFps: number }

export function resolveSourceFps(
  state: FpsCeilingState,
  source: { native: boolean; trackFps: number; measuredFps: number },
): SourceFps {
  if (!source.native) {
    return {
      state,
      sendFps: source.trackFps,
      adaptiveFps: source.measuredFps || source.trackFps,
    }
  }
  const stepped = stepFpsCeiling(state, source.trackFps)
  const adaptiveFps =
    source.trackFps > 0 ? Math.min(source.trackFps, stepped.ceiling) : stepped.ceiling
  return { state: stepped.state, sendFps: stepped.ceiling, adaptiveFps }
}

export function createFrameTiming(): FrameTimingState {
  return { base: null, lastWgc: null, lastTimestamp: 0 }
}

export function nextFrameTiming(
  wgcUs: number,
  state: FrameTimingState,
): { timestamp: number; duration: number } | null {
  if (!Number.isFinite(wgcUs) || wgcUs <= 0) return null
  if (state.lastWgc !== null && wgcUs <= state.lastWgc) return null
  if (state.base === null) {
    state.base = wgcUs
    state.lastWgc = wgcUs
    state.lastTimestamp = 0
    return { timestamp: 0, duration: DEFAULT_DURATION_US }
  }
  const timestamp = Math.round(wgcUs - state.base)
  if (timestamp <= state.lastTimestamp) return null
  const delta = timestamp - state.lastTimestamp
  const duration = delta > 0 && delta <= MAX_DURATION_US ? delta : DEFAULT_DURATION_US
  state.lastWgc = wgcUs
  state.lastTimestamp = timestamp
  return { timestamp, duration }
}

export function createFpsMeter(): FpsMeter {
  return { start: null, last: null, count: 0, fps: 0 }
}

export function recordFrameTime(nowMs: number, meter: FpsMeter, maxGapMs = IDLE_AFTER_MS): number | null {
  const gap = meter.last === null ? 0 : nowMs - meter.last
  meter.last = nowMs
  if (meter.start === null || gap >= maxGapMs) {
    meter.start = nowMs
    meter.count = 0
    return null
  }
  meter.count += 1
  const elapsed = nowMs - meter.start
  if (elapsed < 1000) return null
  const fps = Math.round((meter.count * 1000) / elapsed)
  meter.fps = fps
  meter.start = nowMs
  meter.count = 0
  return fps
}

export function wokeUp(nowMs: number, meter: FpsMeter): boolean {
  if (meter.start === null) return false
  const elapsed = nowMs - meter.start
  return elapsed >= QUICK_WAKE_MS && (meter.count * 1000) / elapsed >= QUICK_WAKE_FPS
}

export function adaptiveSourceFps(realFps: number, profileFps: number): number {
  if (!(realFps > 0)) return 0
  return profileFps > 0 ? Math.min(realFps, profileFps) : realFps
}

type GeneratorCtor = new () => {
  track: MediaStreamTrack
  writable: WritableStream<VideoFrame>
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

export async function startNativeVideo(
  sourceId: string,
  options: { onEnded?: (reason: string) => void } = {},
): Promise<NativeVideoResult> {
  const api = (window as unknown as { sinal?: NativeApi }).sinal
  const Generator = (globalThis as unknown as { VideoTrackGenerator?: GeneratorCtor }).VideoTrackGenerator
  if (!api?.nativeCapture || !api.startNativeCapture || !api.stopNativeCapture) {
    return { video: null, reason: 'captura nativa desligada' }
  }
  if (!Generator) return { video: null, reason: 'VideoTrackGenerator indisponível' }

  let generator: { track: MediaStreamTrack; writable: WritableStream<VideoFrame> }
  try {
    generator = new Generator()
  } catch (error) {
    return { video: null, reason: error instanceof Error ? error.message : String(error) }
  }
  const track = generator.track
  const writer = generator.writable.getWriter()
  const requestId = ++nextRequestId
  const timing = createFrameTiming()
  const meter = createFpsMeter()
  const noise = createNoiseFilter()
  let pending = 0
  let width = 0
  let height = 0
  let session = 0
  let ready = false
  let finished = false
  let endedReason = ''
  let idleTimer = 0
  let idle = false
  let lastFrame: VideoFrame | null = null
  let lastRealAt = 0
  let lastRepeatAt = 0
  let idleCursor: IdleCursor = { timestamp: 0, atMs: 0 }

  function finish(stopNative: boolean, reason = '', notify = false) {
    if (finished) return
    finished = true
    if (reason) endedReason = reason
    if (idleTimer) {
      window.clearInterval(idleTimer)
      idleTimer = 0
    }
    try {
      lastFrame?.close()
    } catch {
    }
    lastFrame = null
    noise?.close()
    window.removeEventListener('message', onMessage)
    try {
      void writer.close().catch(() => {})
    } catch {
    }
    try {
      track.stop()
    } catch {
    }
    if (stopNative) void Promise.resolve(api?.stopNativeCapture?.()).catch(() => {})
    if (notify && ready && options.onEnded) options.onEnded(reason || 'captura encerrada')
  }

  function soften(frame: VideoFrame): VideoFrame {
    try {
      const softened = noise?.apply(frame, nowMs())
      if (!softened) return frame
      frame.close()
      return softened
    } catch {
      return frame
    }
  }

  function onMessage(event: MessageEvent) {
    const data = event?.data as
      | {
          __sinalNative?: boolean
          kind?: string
          requestId?: number
          session?: number
          reason?: string
          timestamp?: number
          frame?: VideoFrame
        }
      | undefined
    if (!data || data.__sinalNative !== true) return
    if (Number(data.requestId) !== requestId) return
    if (data.kind === 'stopped') {
      finish(false)
      return
    }
    if (data.kind === 'ended') {
      finish(false, String(data.reason || 'captura encerrada'), true)
      return
    }
    if (data.kind !== 'frame' || !data.frame) return
    const frame = data.frame
    if (finished || pending >= MAX_PENDING) {
      try {
        frame.close()
      } catch {
      }
      return
    }
    const step = nextFrameTiming(Number(data.timestamp), timing)
    if (!step) {
      try {
        frame.close()
      } catch {
      }
      return
    }
    let fixed: VideoFrame
    try {
      fixed = new VideoFrame(frame, { timestamp: step.timestamp, duration: step.duration })
    } catch {
      try {
        frame.close()
      } catch {
      }
      return
    }
    try {
      frame.close()
    } catch {
    }
    const frameWidth = fixed.codedWidth || fixed.displayWidth || 0
    const frameHeight = fixed.codedHeight || fixed.displayHeight || 0
    if (frameWidth > 0 && frameHeight > 0) {
      width = frameWidth
      height = frameHeight
    }
    const now = nowMs()
    lastRealAt = now
    lastRepeatAt = 0
    const fps = recordFrameTime(now, meter, idle ? IDLE_GAP_MS : IDLE_AFTER_MS)
    const nextIdle = idleAfterMeasurement(idle, fps) && !(idle && wokeUp(now, meter))
    if (nextIdle !== idle) {
      idle = nextIdle
      setTrackIdle(track, nextIdle)
    }
    if (nextIdle) setTrackSourceInfo(track, { width, height })
    else setTrackSourceInfo(track, { width, height, fps: fps ?? meter.fps })
    try {
      lastFrame?.close()
    } catch {
    }
    try {
      lastFrame = new VideoFrame(fixed)
    } catch {
      lastFrame = null
    }
    idleCursor = { timestamp: step.timestamp, atMs: now }
    fixed = soften(fixed)
    pending += 1
    Promise.resolve(writer.write(fixed))
      .catch(() => {})
      .finally(() => {
        pending -= 1
        try {
          fixed.close()
        } catch {
        }
      })
  }

  function idleTick() {
    if (finished || !ready || !lastFrame) return
    const now = nowMs()
    if (!idleRepeatDue(lastRealAt, lastRepeatAt, now)) return
    if (pending >= MAX_PENDING) return
    const step = idleRepeatTiming(idleCursor, now)
    if (!step) return
    let frame: VideoFrame
    try {
      frame = new VideoFrame(lastFrame, { timestamp: step.timestamp, duration: step.duration })
    } catch {
      return
    }
    idleCursor = { timestamp: step.timestamp, atMs: step.atMs }
    lastRepeatAt = now
    if (!idle && now - lastRealAt >= IDLE_AFTER_MS) {
      idle = true
      setTrackIdle(track, true)
    }
    frame = soften(frame)
    pending += 1
    Promise.resolve(writer.write(frame))
      .catch(() => {})
      .finally(() => {
        pending -= 1
        try {
          frame.close()
        } catch {
        }
      })
  }

  window.addEventListener('message', onMessage)

  let result: NativeStartResult
  try {
    result = await api.startNativeCapture(sourceId, requestId)
  } catch (error) {
    result = { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
  if (!result || !result.ok) {
    finish(false)
    return {
      video: null,
      reason: result?.reason || 'captura nativa falhou',
      interrupted: Boolean(result?.interrupted),
    }
  }
  if (finished) {
    return { video: null, reason: endedReason || 'captura nativa encerrada' }
  }
  session = Number(result.session) || 0
  width = width || Number(result.width) || 0
  height = height || Number(result.height) || 0
  setTrackSourceInfo(track, { width, height, fps: meter.fps })
  setTrackIdle(track, false)
  ready = true
  idleTimer = window.setInterval(idleTick, SETTLE_REPEAT_MS / 2)

  const video: NativeVideo = {
    track,
    session,
    stop: () => finish(true),
    info: () => ({ width, height, fps: meter.fps }),
  }
  return { video, reason: '' }
}
