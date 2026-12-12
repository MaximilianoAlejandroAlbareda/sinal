/**
 * Preferências do aparelho: qualidade da transmissão, áudio padrão ao compartilhar e
 * os avisos (sons e notificação do Windows).
 *
 * Vivem no localStorage, como o ganho do microfone e os dispositivos escolhidos, e
 * cada leitura valida o que veio: o storage é entrada não confiável — um valor antigo
 * ou adulterado não pode virar NaN em <video>. Tudo aqui é puro; nada de React.
 */

export type StorageLike = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem?: (key: string) => void
}

/** Perfil de qualidade da tela transmitida. */
export type Quality = 'auto' | 'sharp'

/** De onde vem o som ao compartilhar: o app da janela, o sistema inteiro, ou nada. */
export type AudioDefault = 'auto' | 'system' | 'none'

export type Sounds = { join: boolean; invite: boolean }

export type Settings = {
  quality: Quality
  audioDefault: AudioDefault
  sounds: Sounds
  notify: boolean
}

// Chaves separadas por assunto: os sons e a notificação também são lidos por quem não
// conhece o resto da configuração (sounds.ts, App.tsx).
export const CONFIG_KEY = 'sinal:config'
export const SOUNDS_KEY = 'sinal:sons'
export const NOTIFY_KEY = 'sinal:notificacao'

export const DEFAULT_SETTINGS: Settings = {
  quality: 'auto',
  audioDefault: 'auto',
  sounds: { join: true, invite: true },
  notify: true,
}

export const QUALITY_LABEL: Record<Quality, string> = {
  auto: 'Automático',
  sharp: 'Nitidez',
}

export type QualityProfile = {
  /** Frame rate que a captura pede e que o encoder pode entregar. */
  fps: number
  /** Dica de conteúdo da track: detalhe para jogo, texto para código e planilha. */
  contentHint: 'detail' | 'text'
}

const PROFILES: Record<Quality, QualityProfile> = {
  // O comportamento de sempre: 1080p60, com a banda decidida pela conexão.
  auto: { fps: 60, contentHint: 'detail' },
  // Nitidez não corta fps nem banda: ela só pede o modo de texto/detalhe. O corte
  // fixo de 30 fps e 0,6 do teto deixava a transmissão pior para sempre; agora o
  // controlador adaptativo cede frame rate só enquanto a imagem está comprimida.
  sharp: { fps: 60, contentHint: 'text' },
}

export function qualityProfile(quality: Quality): QualityProfile {
  return PROFILES[quality] ?? PROFILES.auto
}

// "smooth" (Fluidez) existiu numa versão anterior e fazia o mesmo que o Automático:
// quem já tinha o valor salvo cai no Automático, sem mudar o que a tela faz.
export function parseQuality(value: unknown): Quality {
  return value === 'sharp' ? value : 'auto'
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

/** Ausente = ligado; só o '0' desliga (o padrão é avisar). */
export function parseNotify(raw: string | null | undefined): boolean {
  return raw !== '0'
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    // storage bloqueado (modo privado restrito)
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
      // configuração corrompida: cai no padrão em vez de derrubar a tela
    }
    return {
      quality: parseQuality(config.quality),
      audioDefault: parseAudioDefault(config.audio),
      sounds: parseSounds(store.getItem(SOUNDS_KEY)),
      notify: parseNotify(store.getItem(NOTIFY_KEY)),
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
  } catch {
    // sem storage as preferências valem só até fechar o app
  }
}

/** Volta ao padrão só as chaves desta tela — nome, sessão e contas ficam como estão. */
export function resetSettings(storage?: StorageLike | null) {
  const store = storage ?? defaultStorage()
  if (!store?.removeItem) return
  for (const key of [CONFIG_KEY, SOUNDS_KEY, NOTIFY_KEY]) {
    try {
      store.removeItem(key)
    } catch {
      // chave já ausente
    }
  }
}
