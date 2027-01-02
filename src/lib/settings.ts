export type StorageLike = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem?: (key: string) => void
}

export type Quality = 'auto' | 'sharp' | 'fluid'

export type AudioDefault = 'auto' | 'system' | 'none'

export type Sounds = { join: boolean; invite: boolean }

export type Settings = {
  quality: Quality
  audioDefault: AudioDefault
  sounds: Sounds
  notify: boolean
  telemetry: boolean
}

export const CONFIG_KEY = 'sinal:config'
export const SETTINGS_EVENT = 'sinal:settings'
export const SOUNDS_KEY = 'sinal:sons'
export const NOTIFY_KEY = 'sinal:notificacao'
export const TELEMETRY_KEY = 'sinal:medidas'

export const DEFAULT_SETTINGS: Settings = {
  quality: 'auto',
  audioDefault: 'auto',
  sounds: { join: true, invite: true },
  notify: true,
  telemetry: true,
}

export const QUALITY_LABEL: Record<Quality, string> = {
  auto: 'Automático',
  sharp: 'Nitidez',
  fluid: '120 fps',
}

export type ScreenHint = 'detail' | 'text' | 'motion'

export type QualityProfile = {
  fps: number
  contentHint: ScreenHint
  nativeHint: ScreenHint
}

const PROFILES: Record<Quality, QualityProfile> = {
  auto: { fps: 60, contentHint: 'detail', nativeHint: 'motion' },
  sharp: { fps: 60, contentHint: 'text', nativeHint: 'text' },
  fluid: { fps: 120, contentHint: 'motion', nativeHint: 'motion' },
}

export function qualityProfile(quality: Quality): QualityProfile {
  return PROFILES[quality] ?? PROFILES.auto
}

export function parseQuality(value: unknown): Quality {
  return value === 'sharp' || value === 'fluid' ? value : 'auto'
}

export function parseAudioDefault(value: unknown): AudioDefault {
  return value === 'system' || value === 'none' ? value : 'auto'
}

export function parseSounds(raw: string | null | undefined): Sounds {
  try {
    const parsed: unknown = JSON.parse(raw ?? '{}')
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_SETTINGS.sounds }
    const record = parsed as Record<string, unknown>
    return {
      join: typeof record.join === 'boolean' ? record.join : DEFAULT_SETTINGS.sounds.join,
      invite: typeof record.invite === 'boolean' ? record.invite : DEFAULT_SETTINGS.sounds.invite,
    }
  } catch {
    return { ...DEFAULT_SETTINGS.sounds }
  }
}

export function parseNotify(raw: string | null | undefined): boolean {
  return raw !== '0'
}

export function parseTelemetry(raw: string | null | undefined): boolean {
  return raw !== '0'
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function readSettings(storage?: StorageLike | null): Settings {
  const store = storage ?? defaultStorage()
  if (!store) return { ...DEFAULT_SETTINGS }
  try {
    const rawConfig = store.getItem(CONFIG_KEY)
    let config: Record<string, unknown> = {}
    try {
      const parsed: unknown = JSON.parse(rawConfig ?? '{}')
      if (parsed && typeof parsed === 'object') config = parsed as Record<string, unknown>
    } catch {
    }
    return {
      quality: parseQuality(config.quality),
      audioDefault: parseAudioDefault(config.audio),
      sounds: parseSounds(store.getItem(SOUNDS_KEY)),
      notify: parseNotify(store.getItem(NOTIFY_KEY)),
      telemetry: parseTelemetry(store.getItem(TELEMETRY_KEY)),
    }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export function writeSettings(settings: Settings, storage?: StorageLike | null) {
  const store = storage ?? defaultStorage()
  if (!store) return
  try {
    store.setItem(CONFIG_KEY, JSON.stringify({ quality: settings.quality, audio: settings.audioDefault }))
    store.setItem(SOUNDS_KEY, JSON.stringify(settings.sounds))
    store.setItem(NOTIFY_KEY, settings.notify ? '1' : '0')
    store.setItem(TELEMETRY_KEY, settings.telemetry ? '1' : '0')
  } catch {
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: settings }))
  }
}

export function resetSettings(storage?: StorageLike | null) {
  const store = storage ?? defaultStorage()
  if (!store?.removeItem) return
  for (const key of [CONFIG_KEY, SOUNDS_KEY, NOTIFY_KEY]) {
    try {
      store.removeItem(key)
    } catch {
    }
  }
}
