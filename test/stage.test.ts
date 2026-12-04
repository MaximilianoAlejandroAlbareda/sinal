import { describe, expect, it } from 'bun:test'
import { hasAudibleAudio, planStageTiles, type DeliveredRoles } from '../src/lib/stage'
import type { Peer } from '../src/lib/signaling'

// Streams de mentira no formato que o palco lê. Não existe MediaStream no `bun test`,
// e o que interessa aqui é a decisão — não o elemento de vídeo.
function fakeStream(opts: { video?: string[]; audio?: { readyState?: string; muted?: boolean }[] } = {}) {
  return {
    getVideoTracks: () => (opts.video ?? []).map((readyState) => ({ readyState })),
    getAudioTracks: () => opts.audio ?? [],
  } as unknown as MediaStream
}

function peer(over: Partial<Peer> = {}): Peer {
  return { id: 'p1', name: 'Max1', live: true, ...over }
}

function remote(opts: { screen?: string[]; camera?: string[] } = {}) {
  return {
    screen: fakeStream({ video: opts.screen ?? ['live'] }),
    camera: fakeStream({ video: opts.camera ?? ['live'] }),
    mic: fakeStream(),
  }
}

function roles(screen: boolean, camera: boolean): Map<string, DeliveredRoles> {
  return new Map([['p1', { screen, camera }]])
}

describe('planStageTiles', () => {
  it('quem transmite só a câmera tem a câmera no palco, sem tela preta e sem PiP', () => {
    const streams = new Map([['p1', remote()]])
    const tiles = planStageTiles({
      self: null,
      peers: [peer()],
      remoteStreams: streams,
      delivered: roles(false, true),
    })

    expect(tiles).toHaveLength(1)
    expect(tiles[0].stream).toBe(streams.get('p1')!.camera)
    expect(tiles[0].camera).toBeUndefined()
    expect(tiles[0].cameraOnly).toBe(true)
  })

  it('tela e câmera entregando mídia: a tela ocupa o palco e a câmera vira PiP', () => {
    const streams = new Map([['p1', remote()]])
    const tiles = planStageTiles({
      self: null,
      peers: [peer({ screen: true })],
      remoteStreams: streams,
      delivered: roles(true, true),
    })

    expect(tiles).toHaveLength(1)
    expect(tiles[0].stream).toBe(streams.get('p1')!.screen)
    expect(tiles[0].camera).toBe(streams.get('p1')!.camera)
    expect(tiles[0].cameraOnly).toBe(false)
  })

  it('tela no ar com a câmera sem nenhum frame não desenha o PiP', () => {
    const tiles = planStageTiles({
      self: null,
      peers: [peer({ screen: true })],
      remoteStreams: new Map([['p1', remote()]]),
      delivered: roles(true, false),
    })

    expect(tiles).toHaveLength(1)
    expect(tiles[0].camera).toBeUndefined()
  })

  it('quem só abriu o microfone não gera tile, mesmo com a track da tela viva (servidor antigo)', () => {
    // Servidor antigo: o `live` chega sem `video`/`screen`, então o peer não diz que
    // não tem vídeo — mas nenhum vídeo entregou bytes.
    const tiles = planStageTiles({
      self: null,
      peers: [peer()],
      remoteStreams: new Map([['p1', remote()]]),
      delivered: roles(false, false),
    })

    expect(tiles).toHaveLength(0)
  })

  it('peer que se declara sem vídeo não gera tile', () => {
    const tiles = planStageTiles({
      self: null,
      peers: [peer({ video: false })],
      remoteStreams: new Map([['p1', remote()]]),
      delivered: roles(true, true),
    })

    expect(tiles).toHaveLength(0)
  })

  it('tela anunciada como encerrada usa a câmera como principal', () => {
    const streams = new Map([['p1', remote()]])
    const tiles = planStageTiles({
      self: null,
      peers: [peer({ screen: false })],
      remoteStreams: streams,
      delivered: roles(true, true),
    })

    expect(tiles).toHaveLength(1)
    expect(tiles[0].stream).toBe(streams.get('p1')!.camera)
    expect(tiles[0].camera).toBeUndefined()
  })

  it('servidor antigo, sem o campo `screen`: a tela entregue ocupa o palco', () => {
    // O `live` sem `video`/`screen` deixa o papel desconhecido; quem manda é o que
    // chegou. Era aqui que o "sem tela" herdado de uma câmera sozinha escondia toda a
    // tela compartilhada depois dela.
    const streams = new Map([['p1', remote()]])
    const tiles = planStageTiles({
      self: null,
      peers: [peer()],
      remoteStreams: streams,
      delivered: roles(true, false),
    })

    expect(tiles).toHaveLength(1)
    expect(tiles[0].stream).toBe(streams.get('p1')!.screen)
    expect(tiles[0].cameraOnly).toBe(false)
  })

  it('tela anunciada como fora do ar não volta nem com bytes antigos', () => {
    const tiles = planStageTiles({
      self: null,
      peers: [peer({ screen: false })],
      remoteStreams: new Map([['p1', remote()]]),
      delivered: roles(true, false),
    })

    expect(tiles).toHaveLength(0)
  })

  it('track de vídeo já encerrada não vira tile', () => {
    const tiles = planStageTiles({
      self: null,
      peers: [peer()],
      remoteStreams: new Map([['p1', remote({ screen: ['ended'], camera: ['ended'] })]]),
      delivered: roles(true, true),
    })

    expect(tiles).toHaveLength(0)
  })

  it('preview local só com câmera aparece como principal e espelhado', () => {
    const camera = fakeStream({ video: ['live'] })
    const tiles = planStageTiles({
      self: { screen: null, camera, name: 'Max1', client: 'c1' },
      peers: [],
      remoteStreams: new Map(),
      delivered: new Map(),
    })

    expect(tiles).toHaveLength(1)
    expect(tiles[0].self).toBe(true)
    expect(tiles[0].stream).toBe(camera)
    expect(tiles[0].cameraOnly).toBe(true)
    expect(tiles[0].name).toBe('Max1 (você)')
  })

  it('preview local com tela e câmera mantém a câmera no PiP', () => {
    const screen = fakeStream({ video: ['live'] })
    const camera = fakeStream({ video: ['live'] })
    const tiles = planStageTiles({
      self: { screen, camera, name: 'Max1', client: 'c1' },
      peers: [],
      remoteStreams: new Map(),
      delivered: new Map(),
    })

    expect(tiles[0].stream).toBe(screen)
    expect(tiles[0].camera).toBe(camera)
    expect(tiles[0].cameraOnly).toBe(false)
  })
})

describe('hasAudibleAudio', () => {
  it('track muda (negociada sem mídia) não conta como som', () => {
    const stream = fakeStream({ audio: [{ readyState: 'live', muted: true }] })
    expect(hasAudibleAudio(stream)).toBe(false)
  })

  it('track recebendo conta como som', () => {
    const stream = fakeStream({ audio: [{ readyState: 'live', muted: false }] })
    expect(hasAudibleAudio(stream)).toBe(true)
  })

  it('track encerrada não conta', () => {
    const stream = fakeStream({ audio: [{ readyState: 'ended', muted: false }] })
    expect(hasAudibleAudio(stream)).toBe(false)
  })

  it('stream sem áudio nenhum não conta', () => {
    expect(hasAudibleAudio(fakeStream())).toBe(false)
  })
})
