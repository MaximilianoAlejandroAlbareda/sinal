import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const source = readFileSync(join(import.meta.dir, '..', 'electron', 'preload.js'), 'utf8')

function loadPreload(options: { stampFails?: boolean; env?: Record<string, string> } = {}) {
  const handlers: Record<string, (event: unknown, payload: any) => void> = {}
  const posts: any[] = []
  const sent: any[] = []
  const invoked: any[] = []
  const api: Record<string, any> = {}
  const stamped: { timestamp: number; slot: string; released: number }[] = []
  let receive: (data: any) => Promise<void> = async () => {}
  const electron = {
    contextBridge: { exposeInMainWorld: (name: string, value: any) => (api[name] = value) },
    sharedTexture: {
      setSharedTextureReceiver: (handler: typeof receive) => (receive = handler),
      subtle: {
        finishTransferSharedTexture: (transfer: any) => {
          if (options.stampFails) throw new Error('transferência recusada')
          const entry = { timestamp: transfer.timestamp, slot: transfer.transfer, released: 0 }
          stamped.push(entry)
          return {
            release: () => (entry.released += 1),
            getVideoFrame: () => ({ origin: 'stamped', timestamp: entry.timestamp, close() {} }),
          }
        },
      },
    },
    ipcRenderer: {
      on: (channel: string, handler: any) => (handlers[channel] = handler),
      removeListener: () => {},
      send: (channel: string, payload: any) => sent.push({ channel, payload }),
      invoke: (...args: any[]) => {
        invoked.push(args)
        return new Promise(() => {})
      },
    },
  }
  new Function('require', 'process', 'window', source)(
    () => electron,
    { env: options.env ?? {} },
    { postMessage: (message: any) => posts.push(message) },
  )
  const texture = (slot = 'a') =>
    receive({
      importedSharedTexture: {
        release() {},
        getVideoFrame: () => ({ origin: 'imported', timestamp: 0, close() {} }),
        subtle: { startTransferSharedTexture: () => ({ transfer: slot, timestamp: 0 }) },
      },
    })
  return { handlers, posts, sent, invoked, api, texture, stamped }
}

describe('preload da captura nativa', () => {
  it('liga a captura nativa por padrão e desliga só com SINAL_CAPTURE_NATIVE=off', () => {
    const padrao = loadPreload()
    expect(padrao.api.sinal.nativeCapture).toBe(true)
    expect(Object.keys(padrao.handlers)).toContain('native-capture:frame')
    const desligada = loadPreload({ env: { SINAL_CAPTURE_NATIVE: 'off' } })
    expect(desligada.api.sinal.nativeCapture).toBeUndefined()
    expect(Object.keys(desligada.handlers)).not.toContain('native-capture:frame')
  })

  it('entrega a parada da primeira fonte ao pedido dela quando a troca vem antes das texturas', () => {
    const { handlers, posts, invoked, api } = loadPreload()
    void api.sinal.startNativeCapture('window:1:0', 1)
    void api.sinal.startNativeCapture('window:2:0', 2)
    expect(invoked).toEqual([
      ['native-capture:start', 'window:1:0', 1],
      ['native-capture:start', 'window:2:0', 2],
    ])
    handlers['native-capture:stopped'](null, { session: 1, request: 1 })
    expect(posts.map((item) => [item.kind, item.requestId])).toEqual([['stopped', 1]])
  })

  it('marca cada quadro com o pedido das texturas em uso', async () => {
    const { handlers, posts, sent, texture } = loadPreload()
    handlers['native-capture:textures'](null, { session: 4, request: 7, batch: 1, slots: 1 })
    await texture()
    expect(sent).toEqual([{ channel: 'native-capture:textures-ready', payload: { session: 4, batch: 1 } }])
    handlers['native-capture:frame'](null, { session: 4, slot: 0, timestamp: 10 })
    handlers['native-capture:frame'](null, { session: 3, slot: 0, timestamp: 20 })
    expect(posts.map((item) => [item.kind, item.requestId, item.timestamp])).toEqual([['frame', 7, 10]])
  })

  it('grava em cada quadro o tempo desde o início da captura', async () => {
    const { handlers, posts, texture, stamped } = loadPreload()
    handlers['native-capture:textures'](null, { session: 1, request: 1, batch: 1, slots: 2 })
    await texture('a')
    await texture('b')
    handlers['native-capture:frame'](null, { session: 1, slot: 0, timestamp: 5_000_000 })
    handlers['native-capture:frame'](null, { session: 1, slot: 1, timestamp: 5_010_000 })
    handlers['native-capture:frame'](null, { session: 1, slot: 0, timestamp: 5_020_000 })
    expect(stamped).toEqual([
      { timestamp: 0, slot: 'a', released: 1 },
      { timestamp: 10_000, slot: 'b', released: 1 },
      { timestamp: 20_000, slot: 'a', released: 1 },
    ])
    expect(posts.map((item) => [item.timestamp, item.frame.timestamp])).toEqual([
      [5_000_000, 0],
      [5_010_000, 10_000],
      [5_020_000, 20_000],
    ])
  })

  it('recomeça o tempo em uma captura nova, mas não quando só as texturas mudam', async () => {
    const { handlers, texture, stamped } = loadPreload()
    handlers['native-capture:textures'](null, { session: 1, request: 1, batch: 1, slots: 1 })
    await texture()
    handlers['native-capture:frame'](null, { session: 1, slot: 0, timestamp: 1_000_000 })
    handlers['native-capture:textures'](null, { session: 1, request: 1, batch: 2, slots: 1 })
    await texture()
    handlers['native-capture:frame'](null, { session: 1, slot: 0, timestamp: 1_030_000 })
    handlers['native-capture:stopped'](null, { session: 1, request: 1 })
    handlers['native-capture:textures'](null, { session: 2, request: 2, batch: 3, slots: 1 })
    await texture()
    handlers['native-capture:frame'](null, { session: 2, slot: 0, timestamp: 9_000_000 })
    expect(stamped.map((item) => item.timestamp)).toEqual([0, 30_000, 0])
  })

  it('usa o quadro sem o tempo quando a textura não aceita a cópia', async () => {
    const { handlers, posts, texture } = loadPreload({ stampFails: true })
    handlers['native-capture:textures'](null, { session: 1, request: 1, batch: 1, slots: 1 })
    await texture()
    handlers['native-capture:frame'](null, { session: 1, slot: 0, timestamp: 1_000_000 })
    expect(posts.map((item) => [item.kind, item.frame.origin])).toEqual([['frame', 'imported']])
  })
})
