import type { AudioProcess } from '../env'
import { qualityProfile, type Quality } from './settings'

const SCREEN_BASE = {
  width: { max: 7680 },
  height: { max: 4320 },
  resizeMode: 'none',
}

export function captureVideoFor(quality: Quality = 'auto'): MediaTrackConstraints {
  const { fps } = qualityProfile(quality)
  return { ...SCREEN_BASE, frameRate: { ideal: fps, max: fps } } as unknown as MediaTrackConstraints
}

export const CAPTURE_VIDEO = captureVideoFor('auto')

export const CAPTURE_AUDIO = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: 2,
} as unknown as MediaTrackConstraints

export const CAPTURE_CAMERA = {
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30, max: 30 },
} as unknown as MediaTrackConstraints

export function cameraConstraints(deviceId?: string | null): MediaTrackConstraints {
  if (!deviceId) return CAPTURE_CAMERA
  return { ...CAPTURE_CAMERA, deviceId: { exact: deviceId } } as unknown as MediaTrackConstraints
}

export const CAPTURE_MIC = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
} as unknown as MediaTrackConstraints

export function micConstraints(deviceId?: string | null): MediaTrackConstraints {
  if (!deviceId) return CAPTURE_MIC
  return { ...CAPTURE_MIC, deviceId: { exact: deviceId } } as unknown as MediaTrackConstraints
}

export type AudioMode = { kind: 'app'; pid: number } | { kind: 'system' } | { kind: 'none' }

export function matchAudioApp(sourceName: string, apps: AudioProcess[]): AudioProcess | null {
  const title = sourceName.toLowerCase()
  return (
    apps.find((app) => {
      const name = app.name.toLowerCase().replace(/\.exe$/, '')
      if (name.length < 3) return false
      if (title.includes(name)) return true
      const first = name.split(' ')[0]
      return first.length > 3 && title.includes(first)
    }) ?? null
  )
}

export function resolveAudioMode(options: {
  includeAudio: boolean
  audioChoice: string
  audioApps: AudioProcess[]
  sourceName: string
}): AudioMode {
  const { includeAudio, audioChoice, audioApps, sourceName } = options
  if (!includeAudio) return { kind: 'none' }
  if (audioChoice === 'system') return { kind: 'system' }
  if (audioChoice === 'none') return { kind: 'none' }
  if (audioChoice !== 'auto') {
    const pid = Number(audioChoice)
    if (Number.isFinite(pid)) return { kind: 'app', pid }
  }
  const match = matchAudioApp(sourceName, audioApps)
  return match ? { kind: 'app', pid: match.pid } : { kind: 'none' }
}

export function describeVideoTrack(stream: MediaStream | null | undefined) {
  const track = stream?.getVideoTracks()[0]
  if (!track) return null
  const settings: MediaTrackSettings & { displaySurface?: string } = track.getSettings()
  return {
    label: track.label,
    readyState: track.readyState,
    muted: track.muted,
    width: Number(settings.width ?? 0),
    height: Number(settings.height ?? 0),
    frameRate: Number(settings.frameRate ?? 0),
    displaySurface: String(settings.displaySurface ?? ''),
  }
}

export function describeAudioTracks(stream: MediaStream | null | undefined) {
  const tracks = stream?.getAudioTracks() ?? []
  return {
    count: tracks.length,
    readyState: tracks.map((track) => track.readyState),
    muted: tracks.map((track) => track.muted),
    label: tracks[0]?.label ?? '',
  }
}
