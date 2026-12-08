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

// O som da transmissão começa em zero para quem assiste: entrar numa sala não pode
// estourar o som de outra pessoa na máquina de quem chega. O "último volume" segue
// em 1, então um clique no ícone devolve o som cheio.
export const VOLUME_START = 0

// Ganho do microfone: 1 é o nível natural da voz, até 2 amplifica quem fala baixo.
// É um ajuste separado do volume da transmissão — silenciar a tela não pode calar a
// voz de quem está falando.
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
    // sem storage o ganho continua valendo nesta montagem
  }
}
