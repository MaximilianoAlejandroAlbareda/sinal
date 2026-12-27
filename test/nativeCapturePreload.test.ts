import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const source = readFileSync(join(import.meta.dir, '..', 'electron', 'preload.js'), 'utf8')

function loadPreload() {
  const handlers: Record<string, (event: unknown, payload: any) => void> = {}
  const posts: any[] = []
  const sent: any[] = []
  const invoked: any[] = []
  const api: Record<string, any> = {}
  let receive: (data: any) => Promise<void> = async () => {}
  const electron = {
    contextBridge: { exposeInMainWorld: (name: string, value: any) => (api[name] = value) },
    sharedTexture: { setSharedTextureReceiver: (handler: typeof receive) => (receive = handler) },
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
    { env: { SINAL_CAPTURE_NATIVE: 'on' } },
    { postMessage: (message: any) => posts.push(message) },
  )
  const texture = () =>
    receive({ importedSharedTexture: { release() {}, getVideoFrame: () => ({ close() {} }) } })
  return { handlers, posts, sent, invoked, api, texture }
}

describe('preload da captura nativa', () => {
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
})
