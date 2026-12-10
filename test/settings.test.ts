import { describe, expect, it } from 'bun:test'
import {
  CONFIG_KEY,
  DEFAULT_SETTINGS,
  NOTIFY_KEY,
  SOUNDS_KEY,
  parseAudioDefault,
  parseNotify,
  parseQuality,
  parseSounds,
  qualityProfile,
  readSettings,
  resetSettings,
  writeSettings,
  type StorageLike,
} from '../src/lib/settings'

function fakeStorage(initial: Record<string, string> = {}): StorageLike & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
    removeItem: (key) => {
      data.delete(key)
    },
  }
}

describe('parseQuality / parseAudioDefault', () => {
  it('aceita só os valores conhecidos e cai no padrão no resto', () => {
    expect(parseQuality('sharp')).toBe('sharp')
    expect(parseQuality('smooth')).toBe('smooth')
    expect(parseQuality('auto')).toBe('auto')
    expect(parseQuality('4k')).toBe('auto')
    expect(parseQuality(undefined)).toBe('auto')

    expect(parseAudioDefault('system')).toBe('system')
    expect(parseAudioDefault('none')).toBe('none')
    expect(parseAudioDefault('mic')).toBe('auto')
    expect(parseAudioDefault(null)).toBe('auto')
  })
})

describe('parseSounds', () => {
  it('lê os dois interruptores e completa o que faltar', () => {
    expect(parseSounds(JSON.stringify({ join: false, invite: true }))).toEqual({ join: false, invite: true })
    expect(parseSounds(JSON.stringify({ join: false }))).toEqual({ join: false, invite: true })
  })

  it('não lança com JSON inválido e usa JSON verdadeiro só quando é booleano', () => {
    expect(parseSounds('{')).toEqual({ join: true, invite: true })
    expect(parseSounds(null)).toEqual({ join: true, invite: true })
    expect(parseSounds('null')).toEqual({ join: true, invite: true })
    expect(parseSounds(JSON.stringify({ join: 'não' }))).toEqual({ join: true, invite: true })
  })
})

describe('parseNotify', () => {
  it('só o "0" desliga', () => {
    expect(parseNotify('0')).toBe(false)
    expect(parseNotify('1')).toBe(true)
    expect(parseNotify(null)).toBe(true)
    expect(parseNotify('lixo')).toBe(true)
  })
})

describe('readSettings / writeSettings', () => {
  it('ida e volta pelo storage', () => {
    const storage = fakeStorage()
    expect(readSettings(storage)).toEqual(DEFAULT_SETTINGS)
    const next = {
      quality: 'sharp' as const,
      audioDefault: 'system' as const,
      sounds: { join: false, invite: true },
      notify: false,
    }
    writeSettings(next, storage)
    expect(readSettings(storage)).toEqual(next)
  })

  it('configuração corrompida cai no padrão sem perder os avisos válidos', () => {
    const storage = fakeStorage({
      [CONFIG_KEY]: '{',
      [SOUNDS_KEY]: JSON.stringify({ join: false, invite: false }),
      [NOTIFY_KEY]: '0',
    })
    expect(readSettings(storage)).toEqual({
      quality: 'auto',
      audioDefault: 'auto',
      sounds: { join: false, invite: false },
      notify: false,
    })
  })

  it('storage quebrado não derruba a tela', () => {
    const broken: StorageLike = {
      getItem: () => {
        throw new Error('sem acesso')
      },
      setItem: () => {
        throw new Error('sem acesso')
      },
      removeItem: () => {
        throw new Error('sem acesso')
      },
    }
    expect(readSettings(broken)).toEqual(DEFAULT_SETTINGS)
    expect(() => writeSettings(DEFAULT_SETTINGS, broken)).not.toThrow()
    expect(() => resetSettings(broken)).not.toThrow()
  })
})

describe('resetSettings', () => {
  it('apaga só as chaves desta tela', () => {
    const storage = fakeStorage({
      [CONFIG_KEY]: '{}',
      [SOUNDS_KEY]: '{}',
      [NOTIFY_KEY]: '0',
      'sinal:nome': 'Ana',
    })
    resetSettings(storage)
    expect(storage.data.has(CONFIG_KEY)).toBe(false)
    expect(storage.data.has(SOUNDS_KEY)).toBe(false)
    expect(storage.data.has(NOTIFY_KEY)).toBe(false)
    // Nome não é preferência desta tela: continua salvo.
    expect(storage.data.get('sinal:nome')).toBe('Ana')
  })
})

describe('qualityProfile', () => {
  it('Automático é o comportamento de sempre', () => {
    expect(qualityProfile('auto')).toEqual({
      fps: 60,
      contentHint: 'detail',
      degradation: 'maintain-resolution',
      bitrateScale: 1,
    })
  })

  it('Nitidez gasta menos banda e pede menos quadros', () => {
    const sharp = qualityProfile('sharp')
    expect(sharp.fps).toBe(30)
    expect(sharp.contentHint).toBe('detail')
    expect(sharp.degradation).toBe('maintain-resolution')
    expect(sharp.bitrateScale).toBeLessThan(1)
  })

  // A diferença que importa: em Fluidez quem cede é a resolução, não o frame rate.
  it('Fluidez protege o movimento em vez do detalhe', () => {
    const smooth = qualityProfile('smooth')
    expect(smooth.fps).toBe(60)
    expect(smooth.contentHint).toBe('motion')
    expect(smooth.degradation).toBe('maintain-framerate')
  })

  it('valor desconhecido cai no Automático', () => {
    expect(qualityProfile('4k' as never)).toEqual(qualityProfile('auto'))
  })
})
