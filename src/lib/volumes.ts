export type Volume = { volume: number; last: number }
export type Volumes = Record<string, Volume>

export type StorageLike = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

export const VOLUME_KEY = 'sinal:volume'

export const VOLUME_START = 0

export const GAIN_KEY = 'sinal:mic-gain'
export const GAIN_MAX = 2

export type Gain = { gain: number }
export type Gains = Record<string, Gain>

export function readGain(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.min(GAIN_MAX, Math.max(0, value))
}

export function readVolume(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.min(1, Math.max(0, value))
}

export function parseVolumes(raw: string | null | undefined): Volumes {
  try {
    const parsed: unknown = JSON.parse(raw ?? '{}')
    if (!parsed || typeof parsed !== 'object') return {}
    const volumes: Volumes = {}
    for (const [key, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue
      const record = entry as Record<string, unknown>
      const volume = readVolume(record.volume)
      if (volume === null) continue
      const last = readVolume(record.last)
      volumes[key] = { volume, last: last ? last : 1 }
    }
    return volumes
  } catch {
    return {}
  }
}

export function parseGains(raw: string | null | undefined): Gains {
  try {
    const parsed: unknown = JSON.parse(raw ?? '{}')
    if (!parsed || typeof parsed !== 'object') return {}
    const gains: Gains = {}
    for (const [key, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue
      const gain = readGain((entry as Record<string, unknown>).gain)
      if (gain === null) continue
      gains[key] = { gain }
    }
    return gains
  } catch {
    return {}
  }
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage
  } catch {
    return null
  }
}

export function readVolumes(storage?: StorageLike | null): Volumes {
  const store = storage ?? defaultStorage()
  if (!store) return {}
  try {
    return parseVolumes(store.getItem(VOLUME_KEY))
  } catch {
    return {}
  }
}

export function writeVolumes(volumes: Volumes, storage?: StorageLike | null) {
  const store = storage ?? defaultStorage()
  if (!store) return
  try {
    store.setItem(VOLUME_KEY, JSON.stringify(volumes))
  } catch {
  }
}

export function readGains(storage?: StorageLike | null): Gains {
  const store = storage ?? defaultStorage()
  if (!store) return {}
  try {
    return parseGains(store.getItem(GAIN_KEY))
  } catch {
    return {}
  }
}

export function writeGains(gains: Gains, storage?: StorageLike | null) {
  const store = storage ?? defaultStorage()
  if (!store) return
  try {
    store.setItem(GAIN_KEY, JSON.stringify(gains))
  } catch {
  }
}
