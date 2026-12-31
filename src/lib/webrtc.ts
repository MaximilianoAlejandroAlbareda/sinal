import { debugLog, describeError, recordMetric } from './diagnostics'
import { CLEAN_LOSS_PCT, CLEAN_RTT_MS } from './adaptive'
import { sourceInfoFor } from './captureConfig'
import { qualityProfile, type Quality } from './settings'

export const SCREEN_VIEWER_CAP_KBPS = 8_000
export const SCREEN_BITS_PER_PIXEL = 0.08
export const RAISED_CAP_KBPS = 6_000
export const RAISED_CAP_MAX_VIEWERS = 4
export const RAISE_CAP_AVAILABLE_KBPS = 7_000
export const LOWER_CAP_AVAILABLE_KBPS = 5_000
export const RAISE_CAP_CONFIRM_MS = 5_000
export const LOWER_CAP_CONFIRM_MS = 2_000
export const RAISE_CAP_RETRY_MS = 30_000

export function sourceBitrateCap(width: number, height: number, fps: number): number | null {
  if (!(width > 0) || !(height > 0) || !(fps > 0)) return null
  return Math.round((width * height * fps * SCREEN_BITS_PER_PIXEL) / 100_000) * 100_000
}

export function viewerProfile(
  viewers: number,
  quality: Quality = 'auto',
  raised = false,
): { maxBitrate: number; maxHeight: number } {
  const base =
    viewers <= 1
      ? SCREEN_VIEWER_CAP_KBPS
      : viewers === 2
        ? 6_000
        : viewers === 3
          ? 4_000
          : 2_500
  const allowed = raised && quality === 'auto' && viewers <= RAISED_CAP_MAX_VIEWERS
  const auto = allowed ? Math.max(base, RAISED_CAP_KBPS) : base
  const kbps = quality === 'fluid' ? base * 2 : auto
  return { maxBitrate: kbps * 1000, maxHeight: 0 }
}

export type ScreenCapState = {
  raised: boolean
  changeSince: number | null
  loweredAt: number | null
}

export function initialScreenCapState(): ScreenCapState {
  return { raised: false, changeSince: null, loweredAt: null }
}

export function planScreenCap(
  sample: { at: number; availableKbps: number | null; rttMs: number | null; lossPct: number | null },
  state: ScreenCapState,
): ScreenCapState {
  const { at, availableKbps } = sample
  if (availableKbps === null) return state.changeSince === null ? state : { ...state, changeSince: null }
  const networkClean =
    (sample.lossPct === null || sample.lossPct < CLEAN_LOSS_PCT) &&
    (sample.rttMs === null || sample.rttMs < CLEAN_RTT_MS)
  const retryAllowed = state.loweredAt === null || at - state.loweredAt >= RAISE_CAP_RETRY_MS
  const wantsChange = state.raised
    ? availableKbps < LOWER_CAP_AVAILABLE_KBPS
    : availableKbps >= RAISE_CAP_AVAILABLE_KBPS && networkClean && retryAllowed
  if (!wantsChange) return { ...state, changeSince: null }
  const changeSince = state.changeSince ?? at
  const confirmMs = state.raised ? LOWER_CAP_CONFIRM_MS : RAISE_CAP_CONFIRM_MS
  if (at - changeSince < confirmMs) return { ...state, changeSince }
  return { raised: !state.raised, changeSince: null, loweredAt: state.raised ? at : state.loweredAt }
}

export type VideoRole = 'screen' | 'camera'

export function cameraProfile(): { maxBitrate: number; maxFramerate: number } {
  return { maxBitrate: 1_200_000, maxFramerate: 30 }
}

export function sdpDirections(sdp: string): string[] {
  return sdp
    .split(/\r?\nm=/)
    .slice(1)
    .map((section) => /a=(sendrecv|sendonly|recvonly|inactive)/.exec(section)?.[1] ?? '')
}

export function videoRoleForMid(mid: string | null | undefined): VideoRole {
  const match = /^m?(\d+)$/.exec(String(mid ?? '').trim())
  if (!match) return 'screen'
  return Number(match[1]) === 1 ? 'camera' : 'screen'
}

export type AudioRole = 'stream' | 'mic'

export function audioRoleForMid(mid: string | null | undefined): AudioRole {
  const match = /^m?(\d+)$/.exec(String(mid ?? '').trim())
  if (!match) return 'stream'
  return Number(match[1]) === 3 ? 'mic' : 'stream'
}

type ViteEnv = { VITE_TURN_URL?: string; VITE_TURN_USER?: string; VITE_TURN_CREDENTIAL?: string }

function viteEnv(): ViteEnv {
  const meta = import.meta as unknown as { env?: ViteEnv }
  return meta.env ?? {}
}

export function rtcConfig(env: ViteEnv = viteEnv()): RTCConfiguration {
  const iceServers: RTCIceServer[] = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ]
  if (env.VITE_TURN_URL) {
    iceServers.push({
      urls: env.VITE_TURN_URL,
      username: env.VITE_TURN_USER,
      credential: env.VITE_TURN_CREDENTIAL,
    })
  }
  return { iceServers, bundlePolicy: 'max-bundle' }
}

export function tuneAudioSender(sender: RTCRtpSender) {
  try {
    const params = sender.getParameters()
    params.encodings = params.encodings?.length ? params.encodings : [{}]
    params.encodings[0].maxBitrate = 128_000
    void sender.setParameters(params).catch(() => {})
  } catch {
  }
}

function appliedMaxBitrate(sender: RTCRtpSender, requested: number): number {
  try {
    const value = Number(sender.getParameters().encodings?.[0]?.maxBitrate)
    return Number.isFinite(value) && value > 0 ? value : requested
  } catch {
    return requested
  }
}

export async function tuneVideoSender(
  sender: RTCRtpSender,
  viewers: number,
  sourceHeight: number,
  role: VideoRole = 'screen',
  quality: Quality = 'auto',
  source: { width?: number; fps?: number } = {},
  adaptive: { scale?: number; fpsCap?: number; keepResolution?: boolean; raisedCap?: boolean } = {},
) {
  const camera = role === 'camera'
  const chosen = qualityProfile(quality)
  const profile = camera
    ? { maxBitrate: cameraProfile().maxBitrate, maxHeight: 0 }
    : viewerProfile(viewers, quality, adaptive.raisedCap)
  const height = Number(sourceHeight) || 0
  const width = Number(source.width) || 0
  const sourceFps = Number(source.fps) || 0
  const pixelCap = !camera && quality === 'fluid' ? sourceBitrateCap(width, height, sourceFps) : null
  const maxBitrate = pixelCap === null ? profile.maxBitrate : Math.min(profile.maxBitrate, pixelCap)
  const sourceCeiling = sourceFps > 0 ? Math.max(1, Math.round(sourceFps)) : 0
  const profileScale = profile.maxHeight && height > profile.maxHeight ? height / profile.maxHeight : 1
  const adaptiveScale = Number(adaptive.scale) || 1
  const screenScale =
    adaptiveScale > 1
      ? evenScaleFactor(width, height, adaptiveScale)
      : Math.max(1, Math.min(4, Math.round(profileScale * 100) / 100))
  const fpsCap = Number(adaptive.fpsCap) || chosen.fps
  const maxFramerate = camera
    ? cameraProfile().maxFramerate
    : Math.min(chosen.fps, fpsCap, sourceCeiling || chosen.fps)
  const scale = camera ? 1 : screenScale
  const degradationPreference: RTCDegradationPreference =
    !camera && adaptive.keepResolution ? 'maintain-resolution' : 'maintain-framerate'
  try {
    const params = sender.getParameters()
    params.encodings = params.encodings?.length ? params.encodings : [{}]
    const encoding = params.encodings[0]
    if (
      encoding.maxBitrate === maxBitrate &&
      encoding.maxFramerate === maxFramerate &&
      encoding.scaleResolutionDownBy === scale &&
      params.degradationPreference === degradationPreference
    )
      return
    encoding.maxBitrate = maxBitrate
    encoding.maxFramerate = maxFramerate
    encoding.scaleResolutionDownBy = scale
    params.degradationPreference = degradationPreference
    await sender.setParameters(params)
    const applied = appliedMaxBitrate(sender, maxBitrate)
    recordMetric('rtc.maxBitrateKbps', Math.round(applied / 1000))
    debugLog('rtc', 'sender de vídeo ajustado', {
      role,
      viewers,
      maxBitrate,
      appliedMaxBitrate: applied,
      maxFramerate: params.encodings[0].maxFramerate,
      scale: params.encodings[0].scaleResolutionDownBy,
      sourceWidth: width,
      sourceHeight: height,
      sourceFps,
    })
  } catch (error) {
    debugLog('rtc', 'setParameters recusado pelo navegador', describeError(error))
  }
}

export async function setSenderFramerate(sender: RTCRtpSender, maxFramerate: number) {
  try {
    const params = sender.getParameters()
    params.encodings = params.encodings?.length ? params.encodings : [{}]
    if (params.encodings[0].maxFramerate === maxFramerate) return
    params.encodings[0].maxFramerate = maxFramerate
    await sender.setParameters(params)
    recordMetric('rtc.adaptiveFps', maxFramerate)
    debugLog('rtc', 'frame rate adaptado', { maxFramerate })
  } catch (error) {
    debugLog('rtc', 'setParameters de frame rate recusado', describeError(error))
  }
}

export function evenScaleFactor(width: number, height: number, target = 2): number {
  if (!(width > 0) || !(height > 0)) return target
  const scaledEven = (factor: number) => {
    const w = Math.round(width / factor)
    const h = Math.round(height / factor)
    return w > 0 && h > 0 && w % 2 === 0 && h % 2 === 0
  }
  if (scaledEven(target)) return target
  for (let step = 1; step <= 20; step += 1) {
    const below = Math.round((target - step * 0.001) * 1000) / 1000
    if (below >= 1 && scaledEven(below)) return below
    const above = Math.round((target + step * 0.001) * 1000) / 1000
    if (scaledEven(above)) return above
  }
  return target
}

export async function setSenderScale(sender: RTCRtpSender, scaleResolutionDownBy: number) {
  try {
    const info = sender.track ? sourceInfoFor(sender.track) : { width: 0, height: 0, fps: 0 }
    const factor = evenScaleFactor(info.width, info.height, scaleResolutionDownBy)
    const params = sender.getParameters()
    params.encodings = params.encodings?.length ? params.encodings : [{}]
    if (params.encodings[0].scaleResolutionDownBy === factor) return
    params.encodings[0].scaleResolutionDownBy = factor
    await sender.setParameters(params)
    recordMetric('rtc.adaptiveScale', factor)
    debugLog('rtc', 'resolução adaptada', {
      scale: factor,
      fonte: info.width && info.height ? `${info.width}×${info.height}` : null,
    })
  } catch (error) {
    debugLog('rtc', 'setParameters de resolução recusado', describeError(error))
  }
}

export function answerVideoIsH264(sdp: string): boolean {
  return answerVideoCodec(sdp) === 'H264'
}

export function answerVideoIsH265(sdp: string): boolean {
  return answerVideoCodec(sdp) === 'H265'
}

export function answerVideoCodec(sdp: string): string {
  const video = sdp.split(/\r?\nm=/).find((section) => section.startsWith('video'))
  if (!video) return ''
  const firstPayload = /^video\s+\d+\s+\S+\s+(\S+)/.exec(video)?.[1]
  if (!firstPayload) return ''
  const rtpmap = new RegExp(`a=rtpmap:${firstPayload} (H26[45])/90000`, 'i').exec(video)?.[1]
  return rtpmap ? rtpmap.toUpperCase() : ''
}

const H264_LEVEL_42 = '2a'

export function withH264Level42(sdp: string): string {
  return sdp.replace(
    /(a=fmtp:(\d+) ([^\r\n]*(?:profile-level-id|profile-id)=[^\r\n]*))/g,
    (linha, _full, payload: string, params: string) => {
      if (!/profile-level-id=[0-9a-f]{6}/i.test(params)) return linha
      const next = params.replace(
        /profile-level-id=([0-9a-f]{4})[0-9a-f]{2}/i,
        `profile-level-id=$1${H264_LEVEL_42}`,
      )
      return `a=fmtp:${payload} ${next}`
    },
  )
}

export type VideoCodecCapability = { mimeType: string }

export function preferHardwareCodecs<T extends VideoCodecCapability>(
  codecs: T[],
  role: VideoRole = 'screen',
): T[] {
  const isH265 = (codec: T) => /^video\/h265/i.test(codec.mimeType)
  const isH264 = (codec: T) => /^video\/h264/i.test(codec.mimeType)
  const h265 = codecs.filter(isH265)
  const h264 = codecs.filter(isH264)
  if (!h265.length && !h264.length) return codecs
  const h26x = role === 'screen' ? [...h264, ...h265] : [...h265, ...h264]
  return [...h26x, ...codecs.filter((codec) => !isH265(codec) && !isH264(codec))]
}

export function preferHardwareEncoding(
  transceiver: RTCRtpTransceiver,
  role: VideoRole = 'screen',
): string[] {
  try {
    const capabilities = RTCRtpSender.getCapabilities?.('video')
    if (!capabilities?.codecs?.length) return []
    const ordered = preferHardwareCodecs(capabilities.codecs as VideoCodecCapability[], role)
    transceiver.setCodecPreferences(ordered as unknown as Parameters<RTCRtpTransceiver['setCodecPreferences']>[0])
    return ordered.map((codec) => codec.mimeType)
  } catch {
    return []
  }
}

export function tuneVideoReceiver(receiver: RTCRtpReceiver) {
  try {
    const target = receiver as RTCRtpReceiver & { jitterBufferTarget?: number }
    if ('jitterBufferTarget' in receiver) target.jitterBufferTarget = 100
  } catch {
  }
}

export const SCREEN_RECOVERY_TRIES = 2

export function planSenderRecovery(
  antes: number | null,
  depois: number | null,
  tentativas: number,
): 'ok' | 'refazer' | 'desistir' {
  if (antes === null || depois === null) return 'ok'
  if (depois > antes) return 'ok'
  return tentativas < SCREEN_RECOVERY_TRIES ? 'refazer' : 'desistir'
}

export const connKey = (dir: 'out' | 'in', id: string) => `${dir}:${id}`
export const dirOf = (key: string): 'out' | 'in' => (key.startsWith('in:') ? 'in' : 'out')
export const peerOf = (key: string) => key.slice(key.indexOf(':') + 1)
