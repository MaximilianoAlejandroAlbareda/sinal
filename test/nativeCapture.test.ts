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
  stepFpsCeiling,
} from '../src/lib/nativeCapture'
import {
  describeVideoTrack,
  isNativeTrack,
  isTrackIdle,
  needsTrackConstraints,
  setTrackIdle,
  setTrackSourceInfo,
  sourceInfoFor,
} from '../src/lib/captureConfig'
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

describe('adaptiveSourceFps', () => {
  it('limita o fps da fonte ao teto do perfil', () => {
    expect(adaptiveSourceFps(100, 60)).toBe(60)
    expect(adaptiveSourceFps(100, 120)).toBe(100)
    expect(adaptiveSourceFps(0, 60)).toBe(0)
  })
})

describe('tela parada', () => {
  it('repete o último quadro depois de um segundo e depois a cada 500 ms', () => {
    expect(idleRepeatDue(0, 0, 5000)).toBe(false)
    expect(idleRepeatDue(1000, 0, 1500)).toBe(false)
    expect(idleRepeatDue(1000, 0, 2000)).toBe(true)
    expect(idleRepeatDue(1000, 2000, 2400)).toBe(false)
    expect(idleRepeatDue(1000, 2000, 2500)).toBe(true)
    expect(idleRepeatDue(1000, 2000, 3000)).toBe(true)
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
    let state = { ceiling: 100, rise: 0, fall: 0 }
    for (let i = 0; i < 3; i += 1) {
      const step = stepFpsCeiling(state, 60)
      expect(step.changed).toBe(false)
      state = step.state
    }
    const down = stepFpsCeiling(state, 60)
    expect(down.changed).toBe(true)
    expect(down.ceiling).toBe(60)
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

  it('prefere os valores da própria track quando existem', () => {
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
    expect(sourceInfoFor(track)).toEqual({ width: 1366, height: 768, fps: 60 })
    const stream = { getVideoTracks: () => [track] } as unknown as MediaStream
    const described = describeVideoTrack(stream)
    expect(described).toMatchObject({
      width: 1366,
      height: 768,
      frameRate: 60,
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
