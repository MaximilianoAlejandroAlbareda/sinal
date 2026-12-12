import { afterEach, describe, expect, it } from 'bun:test'
import { localClientId } from '../src/lib/signaling'

// O `bun test` não tem janela nem storage: a decisão é testada com globais de mentira.
const globals = globalThis as any
const original = {
  window: globals.window,
  localStorage: globals.localStorage,
  sessionStorage: globals.sessionStorage,
}

function memoryStorage() {
  const items = new Map<string, string>()
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      items.set(key, value)
    },
  }
}

afterEach(() => {
  for (const key of ['window', 'localStorage', 'sessionStorage'] as const) {
    if (original[key] === undefined) delete globals[key]
    else globals[key] = original[key]
  }
})

describe('localClientId', () => {
  it('no desktop o id sobrevive a fechar e abrir o app', () => {
    globals.window = { sinal: { isDesktop: true } }
    globals.localStorage = memoryStorage()
    globals.sessionStorage = memoryStorage()

    const first = localClientId()
    // O app reabriu: a sessão é nova, mas o disco continua o mesmo.
    globals.sessionStorage = memoryStorage()

    expect(localClientId()).toBe(first)
  })

  it('no navegador cada aba continua sendo uma pessoa', () => {
    globals.window = {}
    globals.localStorage = memoryStorage()
    globals.sessionStorage = memoryStorage()
    const first = localClientId()

    // Outra aba: o sessionStorage dela está vazio.
    globals.sessionStorage = memoryStorage()

    expect(localClientId()).not.toBe(first)
  })
})
