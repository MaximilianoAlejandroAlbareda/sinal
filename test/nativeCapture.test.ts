import { describe, expect, it } from 'bun:test'
import {
  adaptiveSourceFps,
  createFpsCeiling,
  createFpsMeter,
  createFrameTiming,
  idleAfterMeasurement,
  idleRepeatDue,
  idleRepeatTiming,
  nextFrameTiming,
  recordFrameTime,
  resolveSourceFps,
  stepFpsCeiling,
  wokeUp,
} from '../src/lib/nativeCapture'
import {
  describeVideoTrack,
  isNativeTrack,
  isTrackIdle,
  needsTrackConstraints,
  setTrackHint,
  setTrackIdle,
  setTrackSourceInfo,
  sourceInfoFor,
} from '../src/lib/captureConfig'
import { qualityProfile } from '../src/lib/settings'
import { tuneVideoSender } from '../src/lib/webrtc'

describe('nextFrameTiming', () => {
  it('começa no zero e usa a diferença do Windows como duração', () => {
    const state = createFrameTiming()
    expect(nextFrameTiming(1_000_000, state)).toEqual({ timestamp: 0, duration: 16667 })
    expect(nextFrameTiming(1_010_000, state)).toEqual({ timestamp: 10000, duration: 10000 })
    expect(nextFrameTiming(1_020_000, state)).toEqual({ timestamp: 20000, duration: 10000 })
  })

  it('descarta timestamps inválidos, repetidos ou fora de ordem', () => {
    const state = createFrameTiming()
    expect(nextFrameTiming(0, state)).toBeNull()
    expect(nextFrameTiming(-10, state)).toBeNull()
    expect(nextFrameTiming(Number.NaN, state)).toBeNull()
    expect(nextFrameTiming(1_000_000, state)).not.toBeNull()
    expect(nextFrameTiming(1_000_000, state)).toBeNull()
    expect(nextFrameTiming(990_000, state)).toBeNull()
    const next = nextFrameTiming(1_016_667, state)
    expect(next?.timestamp).toBe(16667)
  })

  it('troca duração fora do plausível pelo padrão', () => {
    const state = createFrameTiming()
    nextFrameTiming(1_000_000, state)
    const next = nextFrameTiming(1_500_000, state)
    expect(next).toEqual({ timestamp: 500000, duration: 16667 })
  })
})

describe('recordFrameTime', () => {
  it('mede os quadros por segundo a cada segundo', () => {
    const meter = createFpsMeter()
    expect(recordFrameTime(0, meter)).toBeNull()
    let measured: number | null = null
    for (let i = 1; i <= 120; i += 1) {
      measured = recordFrameTime((i * 1000) / 120, meter)
    }
    expect(measured).toBe(120)
    expect(meter.fps).toBe(120)
  })

  it('devolve nulo antes de fechar um segundo', () => {
    const meter = createFpsMeter()
    recordFrameTime(0, meter)
    expect(recordFrameTime(500, meter)).toBeNull()
    expect(meter.fps).toBe(0)
  })
})

describe('retomada depois de uma pausa', () => {
  it('não mistura a pausa na conta de quadros', () => {
    const meter = createFpsMeter()
    for (let i = 0; i <= 45; i += 1) recordFrameTime((i * 1000) / 30, meter)
    const readings: number[] = []
    for (let i = 0; i <= 31; i += 1) {
      const fps = recordFrameTime(6000 + (i * 1000) / 30, meter)
      if (fps !== null) readings.push(fps)
    }
    expect(readings).toEqual([30])
  })

  it('percebe o movimento em um quarto de segundo e ignora o cursor piscando', () => {
    const moving = createFpsMeter()
    recordFrameTime(0, moving, 250)
    let woke = -1
    for (let i = 1; i <= 15 && woke < 0; i += 1) {
      recordFrameTime((i * 1000) / 30, moving, 250)
      if (wokeUp((i * 1000) / 30, moving)) woke = (i * 1000) / 30
    }
    expect(woke).toBeGreaterThan(0)
    expect(woke).toBeLessThanOrEqual(300)

    const cursor = createFpsMeter()
    for (let at = 0; at <= 5000; at += 500) {
      expect(recordFrameTime(at, cursor, 250)).toBeNull()
      expect(wokeUp(at, cursor)).toBe(false)
    }
  })
})

describe('dica de conteúdo da tela', () => {
  const fake = () => ({ contentHint: '' }) as unknown as MediaStreamTrack
  const native = () => {
    const track = fake()
    setTrackSourceInfo(track, { width: 1920, height: 1080, fps: 60 })
    return track
  }

  it('usa movimento na captura nativa, parada ou não', () => {
    for (const quality of ['auto', 'fluid'] as const) {
      const track = native()
      setTrackHint(track, qualityProfile(quality))
      setTrackIdle(track, true)
      expect(track.contentHint).toBe('motion')
    }
  })

  it('mantém texto em Nitidez e com a resolução reduzida', () => {
    const sharp = native()
    setTrackHint(sharp, qualityProfile('sharp'))
    expect(sharp.contentHint).toBe('text')
    const reduced = native()
    setTrackHint(reduced, qualityProfile('auto'), true)
    expect(reduced.contentHint).toBe('text')
  })

  it('não muda o envio quando a captura é do Chromium', () => {
    const track = fake()
    setTrackHint(track, qualityProfile('auto'))
    expect(track.contentHint).toBe('detail')
  })
})

describe('adaptiveSourceFps', () => {
  it('limita o fps da fonte ao teto do perfil', () => {
    expect(adaptiveSourceFps(100, 60)).toBe(60)
    expect(adaptiveSourceFps(100, 120)).toBe(100)
    expect(adaptiveSourceFps(0, 60)).toBe(0)
  })
})

describe('tela parada', () => {
  it('repete o último quadro logo que a imagem para, e menos vezes depois de três segundos', () => {
    expect(idleRepeatDue(0, 0, 5000)).toBe(false)
    expect(idleRepeatDue(1000, 0, 1150)).toBe(false)
    expect(idleRepeatDue(1000, 0, 1200)).toBe(true)
    expect(idleRepeatDue(1000, 1200, 1250)).toBe(false)
    expect(idleRepeatDue(1000, 1200, 1300)).toBe(true)
    expect(idleRepeatDue(1000, 4000, 4400)).toBe(false)
    expect(idleRepeatDue(1000, 4000, 4500)).toBe(true)
  })

  it('só sai da parada quando o fps medido mostra atividade', () => {
    expect(idleAfterMeasurement(true, null)).toBe(true)
    expect(idleAfterMeasurement(true, 2)).toBe(true)
    expect(idleAfterMeasurement(true, 5)).toBe(false)
    expect(idleAfterMeasurement(false, 4)).toBe(true)
    expect(idleAfterMeasurement(false, 60)).toBe(false)
  })

  it('mantém timestamps crescentes nos quadros repetidos', () => {
    const first = idleRepeatTiming({ timestamp: 10000, atMs: 1000 }, 2000)
    expect(first).toEqual({ timestamp: 1010000, duration: 16667, atMs: 2000 })
    expect(idleRepeatTiming({ timestamp: 1010000, atMs: 2000 }, 2000)).toBeNull()
    const next = idleRepeatTiming({ timestamp: 1010000, atMs: 2000 }, 2500)
    expect(next?.timestamp).toBe(1510000)
    expect(next?.atMs).toBe(2500)
  })
})

describe('teto de fps da fonte', () => {
  it('sobe quando o fps medido sobe e não fica preso na primeira leitura', () => {
    let state = createFpsCeiling()
    const first = stepFpsCeiling(state, 30)
    expect(first.ceiling).toBe(30)
    expect(first.changed).toBe(true)
    state = first.state
    const small = stepFpsCeiling(state, 32)
    expect(small.changed).toBe(false)
    const rising = stepFpsCeiling(small.state, 54)
    expect(rising.ceiling).toBe(30)
    const up = stepFpsCeiling(rising.state, 54)
    expect(up.ceiling).toBe(54)
    expect(up.changed).toBe(true)
    state = up.state
    const still = stepFpsCeiling(state, 78)
    expect(still.ceiling).toBe(54)
    const confirmed = stepFpsCeiling(still.state, 78)
    expect(confirmed.ceiling).toBe(78)
    expect(confirmed.changed).toBe(true)
  })

  it('só desce depois de várias medições baixas seguidas', () => {
    let state = createFpsCeiling()
    state = stepFpsCeiling(state, 100).state
    for (let i = 0; i < 19; i += 1) {
      const step = stepFpsCeiling(state, 60)
      expect(step.changed).toBe(false)
      state = step.state
    }
    const down = stepFpsCeiling(state, 60)
    expect(down.changed).toBe(true)
    expect(down.ceiling).toBe(60)
  })

  it('desce para a maior medição do período, não para a última', () => {
    let state = stepFpsCeiling(createFpsCeiling(), 100).state
    for (let i = 0; i < 19; i += 1) state = stepFpsCeiling(state, i === 4 ? 72 : 60).state
    expect(stepFpsCeiling(state, 24).ceiling).toBe(72)
  })
})

describe('fps da fonte para o envio', () => {
  it('na captura do Chromium, uma leitura baixa não prende o limite de envio', () => {
    let state = createFpsCeiling()
    let limit = 120
    for (const real of [15, 40, 90, 110, 110]) {
      const fps = resolveSourceFps(state, {
        native: false,
        trackFps: 120,
        measuredFps: Math.min(real, limit),
      })
      state = fps.state
      limit = fps.sendFps
      expect(limit).toBe(120)
      expect(fps.adaptiveFps).toBe(real)
    }
  })

  it('na captura do Chromium, usa o fps da track quando ainda não há medição', () => {
    const fps = resolveSourceFps(createFpsCeiling(), { native: false, trackFps: 60, measuredFps: 0 })
    expect(fps.sendFps).toBe(60)
    expect(fps.adaptiveFps).toBe(60)
  })

  it('na captura nativa, acompanha o fps medido pelo módulo e ignora o do WebRTC', () => {
    let state = createFpsCeiling()
    for (const real of [30, 90, 90]) {
      state = resolveSourceFps(state, { native: true, trackFps: real, measuredFps: 20 }).state
    }
    const fps = resolveSourceFps(state, { native: true, trackFps: 91, measuredFps: 20 })
    expect(fps.sendFps).toBe(90)
    expect(fps.adaptiveFps).toBe(90)
  })

  it('na captura nativa, uma queda curta não reduz o limite de envio', () => {
    let state = createFpsCeiling()
    for (const real of [100, 100, 24, 24, 24, 24, 43, 43, 98]) {
      const fps = resolveSourceFps(state, { native: true, trackFps: real, measuredFps: 0 })
      state = fps.state
      expect(fps.sendFps).toBe(100)
      expect(fps.adaptiveFps).toBe(real)
    }
  })
})

describe('metadados da fonte', () => {
  const generatedTrack = () =>
    ({ getSettings: () => ({ deviceId: 'gerada' }) }) as unknown as MediaStreamTrack

  it('guarda largura, altura e fps para a track gerada', () => {
    const track = generatedTrack()
    expect(sourceInfoFor(track)).toEqual({ width: 0, height: 0, fps: 0 })
    setTrackSourceInfo(track, { width: 1920, height: 1080, fps: 100 })
    expect(sourceInfoFor(track)).toEqual({ width: 1920, height: 1080, fps: 100 })
    setTrackSourceInfo(track, { fps: 120 })
    expect(sourceInfoFor(track)).toEqual({ width: 1920, height: 1080, fps: 120 })
  })

  it('ignora frameRate infinito vindo da track gerada', () => {
    const track = {
      label: '',
      readyState: 'live',
      muted: false,
      getSettings: () => ({ deviceId: 'gerada', frameRate: Infinity }),
    } as unknown as MediaStreamTrack
    setTrackSourceInfo(track, { width: 1920, height: 1080, fps: 100 })
    expect(sourceInfoFor(track)).toEqual({ width: 1920, height: 1080, fps: 100 })
    setTrackSourceInfo(track, { fps: Infinity })
    expect(sourceInfoFor(track).fps).toBe(100)
  })

  it('usa o tamanho da própria track e o fps medido pela captura nativa', () => {
    const track = {
      label: 'Tela 1',
      readyState: 'live',
      muted: false,
      getSettings: () => ({
        width: 1366,
        height: 768,
        frameRate: 60,
        displaySurface: 'monitor',
      }),
    } as unknown as MediaStreamTrack
    setTrackSourceInfo(track, { width: 1920, height: 1080, fps: 120 })
    expect(sourceInfoFor(track)).toEqual({ width: 1366, height: 768, fps: 120 })
    const stream = { getVideoTracks: () => [track] } as unknown as MediaStream
    const described = describeVideoTrack(stream)
    expect(described).toMatchObject({
      width: 1366,
      height: 768,
      frameRate: 120,
      displaySurface: 'monitor',
    })
  })

  it('descreve a track gerada com os metadados guardados', () => {
    const track = {
      label: '',
      readyState: 'live',
      muted: false,
      getSettings: () => ({ deviceId: 'gerada' }),
    } as unknown as MediaStreamTrack
    setTrackSourceInfo(track, { width: 2560, height: 1440, fps: 100 })
    const stream = { getVideoTracks: () => [track] } as unknown as MediaStream
    expect(describeVideoTrack(stream)).toMatchObject({ width: 2560, height: 1440, frameRate: 100 })
  })

  it('marca a track nativa, guarda pausa sem perder o fps e dispensa applyConstraints', () => {
    const id = { getSettings: () => ({ deviceId: 'gerada' }) } as unknown as MediaStreamTrack
    const chromium = { getSettings: () => ({ width: 1366, height: 768, frameRate: 60 }) } as unknown as MediaStreamTrack
    expect(isNativeTrack(id)).toBe(false)
    expect(needsTrackConstraints(chromium)).toBe(true)
    setTrackSourceInfo(id, { width: 1920, height: 1080, fps: 78 })
    expect(isNativeTrack(id)).toBe(true)
    expect(needsTrackConstraints(id)).toBe(false)
    setTrackIdle(id, true)
    expect(isTrackIdle(id)).toBe(true)
    expect(sourceInfoFor(id)).toEqual({ width: 1920, height: 1080, fps: 78 })
    setTrackIdle(id, false)
    expect(isTrackIdle(id)).toBe(false)
  })

  it('o ajuste de envio usa os metadados no lugar do frameRate vazio', async () => {
    const track = {
      getSettings: () => ({ deviceId: 'gerada' }),
    } as unknown as MediaStreamTrack
    setTrackSourceInfo(track, { width: 1920, height: 1080, fps: 100 })
    const info = sourceInfoFor(track)
    const params: RTCRtpSendParameters[] = []
    const sender = {
      track,
      getParameters: () => ({ encodings: [{}] }) as unknown as RTCRtpSendParameters,
      setParameters: async (next: RTCRtpSendParameters) => {
        params.push(next)
      },
    } as unknown as RTCRtpSender
    await tuneVideoSender(sender, 1, info.height, 'screen', 'fluid', {
      width: info.width,
      fps: info.fps,
    })
    expect(params[0]?.encodings?.[0]?.maxFramerate).toBe(100)
    expect(params[0]?.encodings?.[0]?.maxBitrate).toBe(16_000_000)
  })
})
