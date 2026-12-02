import { describe, expect, it } from 'bun:test'
import { parseVolumes, readVolume, readVolumes, writeVolumes, type StorageLike } from '../src/lib/volumes'

function fakeStorage(initial: Record<string, string> = {}): StorageLike & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
  }
}

describe('readVolume', () => {
  it('aceita só número finito dentro de 0..1', () => {
    expect(readVolume(1)).toBe(1)
    expect(readVolume(0)).toBe(0)
    expect(readVolume(2)).toBe(1)
    expect(readVolume(-1)).toBe(0)
    expect(readVolume(Number.NaN)).toBeNull()
    expect(readVolume('0.5')).toBeNull()
    expect(readVolume(undefined)).toBeNull()
  })
})

describe('parseVolumes', () => {
  it('descarta entradas inválidas e cai em 1 no último volume', () => {
    const parsed = parseVolumes(
      JSON.stringify({
        a: { volume: 0.3, last: 0.8 },
        b: { volume: 0, last: 0 },
        c: { volume: 'alto' },
        d: null,
      }),
    )
    expect(parsed.a).toEqual({ volume: 0.3, last: 0.8 })
    expect(parsed.b).toEqual({ volume: 0, last: 1 })
    expect(parsed.c).toBeUndefined()
    expect(parsed.d).toBeUndefined()
  })

  it('não lança com JSON inválido', () => {
    expect(parseVolumes('{')).toEqual({})
    expect(parseVolumes(null)).toEqual({})
    expect(parseVolumes('null')).toEqual({})
  })
})

describe('readVolumes / writeVolumes', () => {
  it('ida e volta pelo storage', () => {
    const storage = fakeStorage()
    writeVolumes({ cliente: { volume: 0.42, last: 0.9 } }, storage)
    expect(readVolumes(storage)).toEqual({ cliente: { volume: 0.42, last: 0.9 } })
  })

  it('storage quebrado não derruba a sala', () => {
    const broken: StorageLike = {
      getItem: () => {
        throw new Error('sem acesso')
      },
      setItem: () => {
        throw new Error('sem acesso')
      },
    }
    expect(readVolumes(broken)).toEqual({})
    expect(() => writeVolumes({ a: { volume: 1, last: 1 } }, broken)).not.toThrow()
  })
})
