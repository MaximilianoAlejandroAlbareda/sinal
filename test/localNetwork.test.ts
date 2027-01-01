import { describe, expect, test } from 'bun:test'
import { explainLateVideo, localNetworkState } from '../src/lib/localNetwork'

const permissions = (known: Record<string, PermissionState>) => ({
  query: async ({ name }: { name: string }) => {
    if (!known[name]) throw new TypeError('permissão desconhecida')
    return { state: known[name] }
  },
})

describe('permissão de rede local', () => {
  test('lê o nome novo e o antigo, e tolera navegador sem suporte', async () => {
    expect(await localNetworkState(permissions({ 'local-network': 'denied' }))).toBe('denied')
    expect(await localNetworkState(permissions({ 'local-network-access': 'granted' }))).toBe('granted')
    expect(await localNetworkState(permissions({}))).toBe('unknown')
    expect(await localNetworkState(undefined)).toBe('unknown')
  })

  test('só culpa a permissão quando ela pode ser a causa', () => {
    const site = { secure: true, touch: true, connection: 'wifi' }
    expect(explainLateVideo({ ...site, state: 'denied' })).toBe('permission')
    expect(explainLateVideo({ ...site, state: 'prompt' })).toBe('permission')
    expect(explainLateVideo({ ...site, state: 'unknown' })).toBe('permission')
    expect(explainLateVideo({ ...site, state: 'granted' })).toBe('failed')
    expect(explainLateVideo({ ...site, state: 'unknown', touch: false })).toBe('failed')
    expect(explainLateVideo({ ...site, state: 'denied', connection: 'cellular' })).toBe('failed')
    expect(explainLateVideo({ ...site, state: 'denied', secure: false })).toBe('failed')
  })
})
