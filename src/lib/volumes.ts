// Volume de cada transmissão, guardado pelo identificador estável de quem transmite.
// O id da conexão não serve: muda a cada reconexão. O nome também não: duas pessoas
// podem escolher o mesmo (dividindo o som) e quem troca de nome perdia o ajuste.
//
// Vive no sessionStorage porque o mudo é da sessão: fechar o app devolve o som ao
// normal. O storage é entrada não confiável — um valor fora de 0..1 (ou um JSON
// antigo) viraria NaN em <video>.volume, que lança em vez de silenciar.

export type Volume = { volume: number; last: number }
export type Volumes = Record<string, Volume>

export type StorageLike = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

export const VOLUME_KEY = 'sinal:volume'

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

function defaultStorage(): StorageLike | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage
  } catch {
    // storage bloqueado (modo privado restrito)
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
    // sem storage o volume continua valendo nesta montagem
  }
}
