import { describe, expect, it } from 'bun:test'
import { createDisplayMediaResponder, monitorPoint, nativeTarget, parseSourceId } from '../electron/capture-source'
import { createNativeCapture, isDocumentNavigation } from '../electron/native-capture'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function texturesInfo(generation = 1, width = 1920, height = 1080, slots = 3) {
  const handles = Buffer.alloc(slots * 8)
  for (let i = 0; i < slots; i += 1) handles.writeBigInt64LE(BigInt(100 + i), i * 8)
  return { generation, handles, width, height, slots, cursor: 'with_cursor' }
}

function setup(overrides: Record<string, unknown> = {}) {
  const sent: { channel: string; payload: any }[] = []
  const webContents = {
    destroyed: false,
    isDestroyed() {
      return this.destroyed
    },
    send(channel: string, payload: any) {
      sent.push({ channel, payload })
    },
  }
  const released: string[] = []
  const sentTextures: any[] = []
  const calls = {
    create: [] as any[],
    arm: 0,
    stop: 0,
    textures: [] as any[],
    released,
    sentTextures,
    handles: [] as string[],
  }
  const addon = {
    createCapture(options: any, onFrame: any, onTextures: any, onEnded: any) {
      calls.create.push({ options, onFrame, onTextures, onEnded })
    },
    armCapture() {
      calls.arm += 1
    },
    releaseHandles(generation: number) {
      calls.handles.push(`fecha-${generation}`)
    },
    stopCapture() {
      calls.stop += 1
      return { frames: 0, emitted: 0, errors: 0, copyAvgMs: 0, copyMaxMs: 0, width: 0, height: 0, cursor: '' }
    },
  }
  let textureId = 0
  const service = createNativeCapture({
    loadAddon: () => addon,
    importTexture: (options: any) => {
      textureId += 1
      const id = `tex-${textureId}`
      calls.handles.push(id)
      return {
        id,
        options,
        release() {
          released.push(id)
        },
      }
    },
    sendTexture: async (_webContents: any, imported: any) => {
      sentTextures.push(imported.id)
    },
    findMonitorPoint: (sourceId: string) =>
      (({ 'screen:0:0': { x: 960, y: 540 }, 'screen:1:0': { x: 2603, y: 384 } }) as Record<string, any>)[sourceId] ?? null,
    send: (target: any, channel: string, payload: any) => {
      if (!target.isDestroyed()) target.send(channel, payload)
    },
    firstFrameTimeoutMs: 60,
    ...overrides,
  })
  const channelPayloads = (channel: string) => sent.filter((item) => item.channel === channel).map((item) => item.payload)
  const lastCreate = () => calls.create[calls.create.length - 1]
  async function deliverTextures(info: any = texturesInfo()) {
    lastCreate().onTextures(null, info)
    await flush()
    const meta = channelPayloads('native-capture:textures').at(-1)
    return meta
  }
  return { service, webContents, sent, calls, addon, channelPayloads, lastCreate, deliverTextures }
}

describe('navegação da janela', () => {
  it('para a captura em carga de documento e não na troca de rota em hash', () => {
    expect(isDocumentNavigation(false, true)).toBe(true)
    expect(isDocumentNavigation(true, true)).toBe(false)
    expect(isDocumentNavigation(false, false)).toBe(false)
  })
})

describe('capture-source', () => {
  it('lê o handle da janela e o display do id do Chromium', () => {
    expect(parseSourceId('window:12345:0')).toEqual({ kind: 'window', hwnd: 12345 })
    expect(parseSourceId('screen:1:0')).toEqual({ kind: 'screen', displayId: 1 })
    expect(parseSourceId('screen:abc:0')).toBeNull()
    expect(parseSourceId('window:0:0')).toBeNull()
    expect(parseSourceId('outro:1')).toBeNull()
  })

  it('monta a fonte nativa pelo monitor escolhido e pelo handle da janela', () => {
    const find = (id: string) => (id === 'screen:1:0' ? { x: 2603, y: 384 } : null)
    expect(nativeTarget('screen:1:0', find)).toEqual({
      options: { source: 'monitor', monitorX: 2603, monitorY: 384, cursor: true },
    })
    expect(nativeTarget('window:777:0', find)).toEqual({
      options: { source: 'window', hwnd: 777, cursor: true },
    })
    expect(nativeTarget('screen:5:0', find).error).toContain('monitor 5')
    expect(nativeTarget('invalido', find).error).toContain('não reconhecida')
  })

  it('acha o monitor pelo display_id mesmo com nomes iguais e lista em outra ordem', () => {
    const displays = [
      { id: 22, label: 'DELL', bounds: { x: 1920, y: 0, width: 1280, height: 720 } },
      { id: 11, label: 'DELL', bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    ]
    const same = (point: { x: number; y: number }) => point
    const scaled = (point: { x: number; y: number }) => ({ x: point.x * 1.5, y: point.y * 1.5 })
    expect(monitorPoint('11', displays, same)).toEqual({ x: 960, y: 540 })
    expect(monitorPoint('22', displays, same)).toEqual({ x: 2560, y: 360 })
    expect(monitorPoint('22', displays, scaled)).toEqual({ x: 3840, y: 540 })
    expect(monitorPoint('33', displays, same)).toBeNull()
    expect(monitorPoint('', displays, same)).toBeNull()
    expect(monitorPoint('', displays.slice(1), same)).toEqual({ x: 960, y: 540 })
  })
})

describe('createNativeCapture', () => {
  it('devolve falha clara quando o módulo nativo não carrega', async () => {
    const { service, webContents, calls } = setup({
      loadAddon: () => {
        throw new Error('módulo ausente')
      },
    })
    const result = await service.start(webContents, 'screen:0:0')
    expect(result).toEqual({ ok: false, reason: 'módulo nativo indisponível: módulo ausente' })
    expect(calls.create.length).toBe(0)
  })

  it('inicia, importa texturas e só arma depois do aviso do renderer', async () => {
    const { service, webContents, calls, channelPayloads, lastCreate, deliverTextures } = setup()
    const promise = service.start(webContents, 'screen:1:0')
    expect(calls.create.length).toBe(1)
    expect(lastCreate().options).toEqual({
      source: 'monitor',
      monitorX: 2603,
      monitorY: 384,
      cursor: true,
      pool: 3,
    })
    const meta = await deliverTextures()
    expect(calls.sentTextures).toEqual(['tex-1', 'tex-2', 'tex-3'])
    expect(meta).toEqual({ session: 1, batch: 1, slots: 3, width: 1920, height: 1080, cursor: 'with_cursor' })
    expect(calls.arm).toBe(0)
    lastCreate().onFrame(null, { slot: 0, timestamp: 1000, generation: 1 })
    expect(channelPayloads('native-capture:frame').length).toBe(0)
    expect(service.confirmTextures({ session: 1, batch: 1 })).toBe(true)
    expect(calls.arm).toBe(1)
    const result = await promise
    expect(result).toEqual({ ok: true, session: 1, width: 1920, height: 1080, cursor: 'with_cursor' })
    lastCreate().onFrame(null, { slot: 2, timestamp: 2000, generation: 1 })
    lastCreate().onFrame(null, { slot: 1, timestamp: 3000, generation: 9 })
    expect(channelPayloads('native-capture:frame')).toEqual([
      { session: 1, slot: 2, timestamp: 2000 },
    ])
  })

  it('ignora confirmação e avisos de uma captura antiga depois de trocar a fonte', async () => {
    const { service, webContents, calls, channelPayloads, lastCreate, deliverTextures } = setup()
    const first = service.start(webContents, 'screen:0:0')
    await deliverTextures()
    expect(service.confirmTextures({ session: 1, batch: 1 })).toBe(true)
    await first
    const oldCreate = calls.create[0]
    const second = service.start(webContents, 'window:777:0')
    expect(calls.stop).toBe(1)
    expect(channelPayloads('native-capture:stopped')).toContainEqual({ session: 1 })
    expect(lastCreate().options).toEqual({ source: 'window', hwnd: 777, cursor: true, pool: 3 })
    expect(service.confirmTextures({ session: 1, batch: 1 })).toBe(false)
    oldCreate.onEnded(null, 'encerrada')
    expect(channelPayloads('native-capture:ended').filter((item) => item.session === 1).length).toBe(0)
    await deliverTextures(texturesInfo(1, 1280, 720, 3))
    expect(service.confirmTextures({ session: 2, batch: 2 })).toBe(true)
    const result = await second
    expect(result.ok).toBe(true)
    expect(result.session).toBe(2)
  })

  it('avisa cada pedido pelo número dele quando a fonte troca durante o início', async () => {
    const { service, webContents, channelPayloads, lastCreate, deliverTextures } = setup()
    const first = service.start(webContents, 'window:777:0', 11)
    const second = service.start(webContents, 'window:888:0', 12)
    expect(await first).toEqual({ ok: false, interrupted: true, reason: 'captura interrompida' })
    expect(channelPayloads('native-capture:stopped')).toEqual([{ session: 1, request: 11 }])
    const meta = await deliverTextures()
    expect(meta).toMatchObject({ session: 2, request: 12 })
    expect(service.confirmTextures({ session: 2, batch: meta.batch })).toBe(true)
    expect((await second).ok).toBe(true)
    lastCreate().onEnded(null, 'a janela foi fechada')
    expect(channelPayloads('native-capture:ended')).toEqual([
      { session: 2, request: 12, reason: 'a janela foi fechada' },
    ])
  })

  it('gera fallback quando a captura termina sozinha e libera texturas', async () => {
    const { service, webContents, calls, channelPayloads, lastCreate, deliverTextures } = setup()
    const promise = service.start(webContents, 'screen:0:0')
    await deliverTextures()
    service.confirmTextures({ session: 1, batch: 1 })
    await promise
    lastCreate().onEnded(null, 'a janela foi fechada')
    expect(channelPayloads('native-capture:ended')).toContainEqual({
      session: 1,
      reason: 'a janela foi fechada',
    })
    expect(calls.stop).toBe(1)
    expect(calls.released).toEqual(['tex-1', 'tex-2', 'tex-3'])
    lastCreate().onFrame(null, { slot: 0, timestamp: 10, generation: 1 })
    expect(channelPayloads('native-capture:frame').length).toBe(0)
  })

  it('cai para o Chromium quando a fonte é HDR ou 10 bits', async () => {
    const { service, webContents, calls, channelPayloads, addon } = setup()
    addon.createCapture = (options: any, _onFrame: any, _onTextures: any, onEnded: any) => {
      calls.create.push({ options, onFrame: _onFrame, onTextures: _onTextures, onEnded })
      onEnded(null, 'HDR ou 10 bits não suportado pela captura nativa')
    }
    const result = await service.start(webContents, 'screen:1:0')
    expect(result).toEqual({ ok: false, reason: 'HDR ou 10 bits não suportado pela captura nativa' })
    expect(calls.arm).toBe(0)
    expect(channelPayloads('native-capture:ended')).toContainEqual({
      session: 1,
      reason: 'HDR ou 10 bits não suportado pela captura nativa',
    })
    expect(channelPayloads('native-capture:textures').length).toBe(0)
  })

  it('desiste quando não vem o primeiro quadro em 5 s', async () => {
    const { service, webContents, calls, channelPayloads } = setup({ firstFrameTimeoutMs: 20 })
    const result = await service.start(webContents, 'window:777:0')
    expect(result).toEqual({ ok: false, reason: 'sem primeiro quadro em 5 s' })
    expect(calls.stop).toBe(1)
    expect(channelPayloads('native-capture:ended')).toContainEqual({
      session: 1,
      reason: 'sem primeiro quadro em 5 s',
    })
  })

  it('para a captura e avisa o renderer', async () => {
    const { service, webContents, calls, channelPayloads, lastCreate, deliverTextures } = setup()
    const promise = service.start(webContents, 'screen:0:0')
    await deliverTextures()
    service.confirmTextures({ session: 1, batch: 1 })
    await promise
    expect(service.stop()).toBe(true)
    expect(calls.stop).toBe(1)
    expect(channelPayloads('native-capture:stopped')).toEqual([{ session: 1 }])
    expect(calls.released).toEqual(['tex-1', 'tex-2', 'tex-3'])
    lastCreate().onEnded(null, 'travei')
    expect(channelPayloads('native-capture:ended').length).toBe(0)
  })

  it('entrega o quadro guardado quando a captura é armada numa fonte parada', async () => {
    const { service, webContents, channelPayloads, addon, lastCreate, deliverTextures } = setup()
    addon.armCapture = () => {
      lastCreate().onFrame(null, { slot: 1, timestamp: 5000, generation: 1 })
    }
    const promise = service.start(webContents, 'window:777:0')
    await deliverTextures()
    expect(service.confirmTextures({ session: 1, batch: 1 })).toBe(true)
    expect(channelPayloads('native-capture:frame')).toEqual([
      { session: 1, slot: 1, timestamp: 5000 },
    ])
    expect((await promise).ok).toBe(true)
  })

  it('troca as texturas quando a janela redimensiona, guarda o quadro novo e descarta o antigo', async () => {
    const { service, webContents, calls, channelPayloads, lastCreate, deliverTextures } = setup()
    const promise = service.start(webContents, 'window:777:0')
    await deliverTextures(texturesInfo(1, 1280, 720, 3))
    service.confirmTextures({ session: 1, batch: 1 })
    await promise
    const meta = await deliverTextures(texturesInfo(2, 1600, 900, 3))
    expect(meta).toMatchObject({ session: 1, batch: 2, width: 1600, height: 900 })
    lastCreate().onFrame(null, { slot: 0, timestamp: 10, generation: 2 })
    expect(channelPayloads('native-capture:frame').length).toBe(0)
    expect(service.confirmTextures({ session: 1, batch: 2 })).toBe(true)
    expect(calls.released).toEqual(['tex-1', 'tex-2', 'tex-3'])
    lastCreate().onFrame(null, { slot: 0, timestamp: 20, generation: 2 })
    lastCreate().onFrame(null, { slot: 0, timestamp: 30, generation: 1 })
    expect(channelPayloads('native-capture:frame')).toEqual([
      { session: 1, slot: 0, timestamp: 10 },
      { session: 1, slot: 0, timestamp: 20 },
    ])
  })

  it('entrega o último quadro da janela que fica parada depois de redimensionar duas vezes', async () => {
    const { service, webContents, channelPayloads, lastCreate, deliverTextures } = setup()
    const promise = service.start(webContents, 'window:777:0')
    await deliverTextures(texturesInfo(1, 1280, 720, 3))
    service.confirmTextures({ session: 1, batch: 1 })
    await promise
    lastCreate().onTextures(null, texturesInfo(2, 1400, 800, 3))
    lastCreate().onFrame(null, { slot: 0, timestamp: 10, generation: 2 })
    lastCreate().onTextures(null, texturesInfo(3, 1600, 900, 3))
    lastCreate().onFrame(null, { slot: 0, timestamp: 20, generation: 3 })
    for (let i = 0; i < 3 && channelPayloads('native-capture:textures').length < 2; i += 1) await flush()
    service.confirmTextures({ session: 1, batch: 2 })
    await flush()
    service.confirmTextures({ session: 1, batch: 3 })
    expect(channelPayloads('native-capture:frame')).toEqual([
      { session: 1, slot: 0, timestamp: 20 },
    ])
  })

  it('fecha os handles de cada troca de textura só depois de importar todas', async () => {
    const { service, webContents, calls, deliverTextures } = setup()
    void service.start(webContents, 'window:777:0')
    await deliverTextures(texturesInfo(1, 1280, 720, 3))
    service.confirmTextures({ session: 1, batch: 1 })
    await deliverTextures(texturesInfo(2, 1600, 900, 3))
    expect(calls.handles).toEqual(['tex-1', 'tex-2', 'tex-3', 'fecha-1', 'tex-4', 'tex-5', 'tex-6', 'fecha-2'])
  })

  it('religa a captura nativa depois do bloqueio de tela', async () => {
    const { service, webContents, calls, channelPayloads, lastCreate, deliverTextures } = setup()
    const promise = service.start(webContents, 'screen:0:0')
    await deliverTextures()
    service.confirmTextures({ session: 1, batch: 1 })
    await promise
    service.onUnlock()
    expect(calls.stop).toBe(1)
    expect(calls.create.length).toBe(2)
    const meta = await deliverTextures(texturesInfo(1, 1920, 1080, 3))
    expect(meta).toMatchObject({ session: 1, batch: 2 })
    expect(service.confirmTextures({ session: 1, batch: 2 })).toBe(true)
    lastCreate().onFrame(null, { slot: 0, timestamp: 100, generation: 1 })
    expect(channelPayloads('native-capture:frame')).toEqual([
      { session: 1, slot: 0, timestamp: 100 },
    ])
  })

  it('responde ao pedido de captura uma vez só e não deixa o erro escapar', () => {
    const seen: unknown[] = []
    const respond = createDisplayMediaResponder((value: unknown) => {
      seen.push(value)
      if (seen.length === 1) throw new Error('já respondido')
    })
    expect(respond({ video: 'tela' })).toBe(true)
    expect(respond({})).toBe(false)
    expect(respond({})).toBe(false)
    expect(seen).toEqual([{ video: 'tela' }])
  })

  it('cai para o Chromium quando o módulo falha no meio da transmissão', async () => {
    const { service, webContents, channelPayloads, lastCreate, deliverTextures } = setup()
    const promise = service.start(webContents, 'screen:0:0')
    await deliverTextures()
    service.confirmTextures({ session: 1, batch: 1 })
    await promise
    lastCreate().onEnded(null, 'acesso negado')
    expect(channelPayloads('native-capture:ended')).toContainEqual({
      session: 1,
      reason: 'acesso negado',
    })
    const again = service.start(webContents, 'screen:0:0')
    const meta = await deliverTextures(texturesInfo(1, 1920, 1080, 3))
    expect(meta.session).toBe(2)
    expect(service.confirmTextures({ session: 2, batch: meta.batch })).toBe(true)
    expect((await again).ok).toBe(true)
  })
})
