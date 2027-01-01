import { describe, expect, test } from 'bun:test'
import {
  LIVE_GAP_MS,
  readLiveAlerts,
  watchLive,
  writeLiveAlerts,
  type LiveWatch,
} from '../src/lib/liveAlerts'
import type { Friend } from '../src/lib/presence'

const friend = (id: string, streaming: string | null): Friend => ({
  id,
  name: id,
  code: 'AAAABBBB',
  online: true,
  streaming,
})

const base = { alerts: ['nina'], room: null }

describe('aviso de amigo ao vivo', () => {
  test('avisa uma vez quando quem tem o sino ligado começa a transmitir', () => {
    const watch: LiveWatch = new Map()
    expect(watchLive(watch, [friend('nina', null)], { ...base, now: 0 })).toEqual([])
    expect(watchLive(watch, [friend('nina', 'AAAA')], { ...base, now: 1000 }).map((item) => item.id)).toEqual(['nina'])
    expect(watchLive(watch, [friend('nina', 'AAAA')], { ...base, now: 2000 })).toEqual([])
  })

  test('não avisa de quem já estava ao vivo quando o app abriu', () => {
    const watch: LiveWatch = new Map()
    expect(watchLive(watch, [friend('nina', 'AAAA')], { ...base, now: 0 })).toEqual([])
    expect(watchLive(watch, [friend('nina', 'AAAA')], { ...base, now: 10 })).toEqual([])
  })

  test('não avisa com o sino desligado nem quando a pessoa está na mesma sala', () => {
    const off: LiveWatch = new Map()
    watchLive(off, [friend('beto', null)], { ...base, now: 0 })
    expect(watchLive(off, [friend('beto', 'AAAA')], { ...base, now: 1 })).toEqual([])
    const same: LiveWatch = new Map()
    watchLive(same, [friend('nina', null)], { ...base, now: 0 })
    expect(watchLive(same, [friend('nina', 'AAAA')], { ...base, room: 'AAAA', now: 1 })).toEqual([])
  })

  test('uma queda curta não repete o aviso, uma pausa longa sim', () => {
    const watch: LiveWatch = new Map()
    watchLive(watch, [friend('nina', 'AAAA')], { ...base, now: 0 })
    watchLive(watch, [friend('nina', null)], { ...base, now: 1000 })
    expect(watchLive(watch, [friend('nina', 'AAAA')], { ...base, now: 5000 })).toEqual([])
    watchLive(watch, [friend('nina', null)], { ...base, now: 6000 })
    const later = 6000 + LIVE_GAP_MS + 1
    expect(watchLive(watch, [friend('nina', 'BBBB')], { ...base, now: later })).toHaveLength(1)
  })

  test('guarda a lista e ignora conteúdo estragado', () => {
    const data = new Map<string, string>()
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    }
    writeLiveAlerts(['nina'], storage)
    expect(readLiveAlerts(storage)).toEqual(['nina'])
    data.set('sinal:avisos-ao-vivo', '{')
    expect(readLiveAlerts(storage)).toEqual([])
  })
})
