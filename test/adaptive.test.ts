import { describe, expect, it } from 'bun:test'
import {
  FAILED_RESTORE_RETRY_MS,
  INITIAL_FPS,
  MIN_FPS,
  SCALE_CONFIRM_MS,
  SCALE_RECOVER_MS,
  initialAdaptiveState,
  planAdaptive,
  type AdaptiveSample,
  type AdaptiveState,
} from '../src/lib/adaptive'
import { viewerProfile } from '../src/lib/webrtc'

function sample(patch: Partial<AdaptiveSample> = {}): AdaptiveSample {
  return {
    at: 10_000,
    kbps: 6_000,
    targetKbps: 6_000,
    availableKbps: 8_000,
    qp: 22,
    codec: 'H264',
    limiter: 'none',
    fps: 60,
    role: 'screen',
    width: 640,
    height: 360,
    sourceFps: 60,
    powerEfficient: true,
    capKbps: 24_000,
    rttMs: 20,
    lossPct: 0,
    receiverFps: 60,
    receiverJitterMs: 20,
    receiverLossPct: 0,
    receiverFreezes: 0,
    receiverDroppedFrames: 0,
    receiverFreezeMs: 0,
    receiverAgeMs: 500,
    ...patch,
  }
}

function state(patch: Partial<AdaptiveState> = {}): AdaptiveState {
  return { ...initialAdaptiveState(), ...patch }
}

describe('planAdaptive', () => {
  it('não mexe em conexão saudável e não mexe no teto de banda', () => {
    const plan = planAdaptive(sample(), state())
    expect(plan.action).toEqual({ kind: 'none', reason: 'ok' })
    expect(plan.state.highWaterKbps).toBe(6_000)
    expect(Object.keys(plan.state)).not.toContain('capKbps')
  })

  it('baixa o frame rate em CPU sem tocar na resolução', () => {
    const plan = planAdaptive(sample({ limiter: 'cpu', qp: 20, kbps: 3_000 }), state())
    expect(plan.action).toEqual({ kind: 'fps', maxFramerate: 50, reason: 'cpu' })
    expect(plan.state.scale).toBe(1)
  })

  it('não cede resolução enquanto o alvo do encoder está subindo', () => {
    const first = planAdaptive(
      sample({ at: 10_000, targetKbps: 3_000, kbps: 2_900, qp: 40 }),
      state({ qpHighSince: 9_000 }),
    )
    const plan = planAdaptive(
      sample({ at: 10_500, targetKbps: 4_000, kbps: 3_800, qp: 40 }),
      first.state,
    )
    expect(plan.action.kind).toBe('none')
    expect(plan.state.scale).toBe(1)
  })

  describe('quando o envio mantém a resolução', () => {
    function run(
      initial: AdaptiveState,
      seconds: number,
      at: number,
      patch: (elapsed: number) => Partial<AdaptiveSample>,
    ) {
      let current = initial
      const changes: { at: number; scale: number }[] = []
      for (let elapsed = 0; elapsed <= seconds * 1000; elapsed += 500) {
        const now = at + elapsed
        const plan = planAdaptive(
          sample({ at: now, width: 1920, height: 1080, keepsResolution: true, ...patch(elapsed) }),
          current,
        )
        current = plan.state
        if (plan.action.kind === 'scale') changes.push({ at: elapsed, scale: plan.action.scale })
      }
      return { state: current, changes }
    }

    const ramp = (elapsed: number): Partial<AdaptiveSample> => {
      const target = Math.min(13_000, 1_500 * Math.pow(1.04, elapsed / 500))
      const settled = target >= 9_000
      return {
        targetKbps: target,
        kbps: target,
        qp: settled ? 26 : 46,
        fps: settled ? 82 : 60,
        sourceFps: 85,
      }
    }

    it('não cede resolução no começo, enquanto a banda ainda cresce devagar', () => {
      expect(run(state({ fpsCeiling: 120, fpsCap: 120 }), 40, 10_000, ramp).changes).toEqual([])
    })

    it('sem manter a resolução, o começo continua cedendo como antes', () => {
      const { changes } = run(state({ fpsCeiling: 120, fpsCap: 120 }), 40, 10_000, (elapsed) => ({
        ...ramp(elapsed),
        keepsResolution: false,
      }))
      expect(changes[0]?.scale).toBe(2)
    })

    it('ainda cede resolução quando a banda para de crescer e a imagem segue comprimida', () => {
      const { changes, state: last } = run(state({ fpsCeiling: 120, fpsCap: 120 }), 20, 10_000, () => ({
        targetKbps: 3_000,
        kbps: 3_000,
        qp: 44,
        fps: 75,
        sourceFps: 85,
      }))
      expect(changes).toHaveLength(1)
      expect(changes[0].scale).toBe(2)
      expect(changes[0].at).toBeLessThanOrEqual(10_000)
      expect(last.scale).toBe(2)
    })

    const nitida = { targetKbps: 12_000, kbps: 11_000, qp: 16, fps: 72, sourceFps: 102 }

    it('com a imagem boa, não cede resolução numa queda curta de fps', () => {
      const patch = (elapsed: number) => (elapsed < 5_000 ? nitida : { ...nitida, fps: 100 })
      expect(run(state({ fpsCeiling: 120, fpsCap: 120 }), 12, 30_000, patch).changes).toEqual([])
    })

    it('com a imagem boa, ainda cede resolução se o fps segue baixo', () => {
      const { changes } = run(state({ fpsCeiling: 120, fpsCap: 120 }), 20, 30_000, () => nitida)
      expect(changes[0]?.scale).toBe(2)
      expect(changes[0]?.at).toBeGreaterThanOrEqual(8_000)
    })

    it('volta à resolução cheia enviando 90% do fps da fonte', () => {
      const half = state({ scale: 2, fpsCeiling: 120, fpsCap: 120 })
      const patch = { width: 960, height: 540, targetKbps: 13_000, kbps: 13_000, qp: 21, fps: 77, sourceFps: 85 }
      expect(run(half, 6, 10_000, () => patch).changes).toEqual([{ at: 5_000, scale: 1 }])
      expect(run(half, 6, 10_000, () => ({ ...patch, keepsResolution: false })).changes).toEqual([])
    })

    it('com três espectadores, volta a 1080p60 com o teto de 6 Mb/s e não com o de 4 Mb/s', () => {
      const metade = (kbps: number) => () => ({
        width: 960,
        height: 540,
        targetKbps: kbps,
        kbps,
        availableKbps: 9_000,
        qp: 27,
        fps: 60,
        sourceFps: 60,
      })
      const teto = (raised: boolean) => viewerProfile(3, 'auto', raised).maxBitrate / 1000
      expect(run(state({ scale: 2 }), 60, 10_000, metade(teto(false))).changes).toEqual([])
      expect(run(state({ scale: 2 }), 6, 10_000, metade(teto(true))).changes).toEqual([{ at: 5_000, scale: 1 }])
    })

    it('não volta com banda baixa', () => {
      const half = state({ scale: 2, fpsCeiling: 120, fpsCap: 120 })
      const { changes } = run(half, 20, 10_000, () => ({
        width: 960,
        height: 540,
        targetKbps: 4_000,
        kbps: 4_000,
        qp: 27,
        fps: 80,
        sourceFps: 85,
      }))
      expect(changes).toEqual([])
    })
  })

  it('devolve a nativa com QP alto quando o alvo paga muitos bits por pixel', () => {
    const plan = planAdaptive(
      sample({ at: 20_000, kbps: 20_000, targetKbps: 24_000, qp: 36, scale: 2, width: 683, height: 346 }),
      state({ scale: 2, lastScaleChangeAt: 0, qpLowSince: 20_000 - SCALE_RECOVER_MS }),
    )
    expect(plan.action).toEqual({ kind: 'scale', scale: 1, reason: 'folga' })
  })

  it('não baixa o frame rate abaixo do mínimo', () => {
    const plan = planAdaptive(
      sample({ limiter: 'cpu', qp: 20, kbps: 2_000 }),
      state({ fpsCap: MIN_FPS, lastFpsChangeAt: 0 }),
    )
    expect(plan.action.kind).toBe('none')
    expect(plan.state.fpsCap).toBe(MIN_FPS)
  })

  it('cede resolução depois de o QP ficar alto por alguns segundos', () => {
    const first = planAdaptive(sample({ qp: 35 }), state())
    expect(first.action.kind).toBe('none')
    expect(first.state.qpHighSince).toBe(10_000)

    const second = planAdaptive(
      sample({ at: 10_000 + SCALE_CONFIRM_MS, qp: 35 }),
      first.state,
    )
    expect(second.action).toEqual({ kind: 'scale', scale: 2, reason: 'compressed' })
  })

  it('cede resolução quando o encoder não acompanha a fonte, mesmo com QP baixo', () => {
    const first = planAdaptive(sample({ fps: 24, qp: 20 }), state())
    expect(first.action.kind).toBe('none')

    const second = planAdaptive(sample({ at: 12_000, fps: 24, qp: 20 }), first.state)
    expect(second.action).toEqual({ kind: 'scale', scale: 2, reason: 'compressed' })
  })

  it('não cede resolução quando a máquina entrega um pouco menos que a fonte', () => {
    let stateNow = state()
    for (let at = 10_000; at <= 14_000; at += 500) {
      const plan = planAdaptive(sample({ at, fps: 55, qp: 22 }), stateNow)
      expect(plan.action.kind).toBe('none')
      stateNow = plan.state
    }
    expect(stateNow.scale).toBe(1)
  })

  it('não volta para 1080p com o encoder ainda abaixo da fonte', () => {
    const plan = planAdaptive(
      sample({ at: 40_000, qp: 18, fps: 56, receiverFps: 60 }),
      state({ scale: 2, qpLowSince: 0 }),
    )
    expect(plan.action.kind).toBe('none')
    expect(plan.state.scale).toBe(2)
  })

  it('não volta quando o alvo não paga os pixels da resolução nativa', () => {
    const plan = planAdaptive(
      sample({ at: 40_000, qp: 12, fps: 50, sourceFps: 50, width: 640, height: 360, kbps: 900, availableKbps: 1_200, targetKbps: 1_000 }),
      state({ scale: 2, qpLowSince: 0 }),
    )
    expect(plan.action.kind).toBe('none')
    expect(plan.state.scale).toBe(2)
  })

  it('na captura nativa, volta com menos banda quando a metade está pouco comprimida', () => {
    const metade = { at: 40_000, fps: 95, sourceFps: 95, width: 960, height: 540, kbps: 7_400, targetKbps: 7_500, availableKbps: 9_000 }
    const volta = planAdaptive(sample({ ...metade, qp: 27, keepsResolution: true }), state({ scale: 2, qpLowSince: 30_000 }))
    expect(volta.action).toEqual({ kind: 'scale', scale: 1, reason: 'folga' })
    const comprimida = planAdaptive(sample({ ...metade, qp: 35, keepsResolution: true }), state({ scale: 2, qpLowSince: 30_000 }))
    expect(comprimida.state.scale).toBe(2)
    const semQp = planAdaptive(sample({ ...metade, qp: null, keepsResolution: true }), state({ scale: 2, qpLowSince: 30_000 }))
    expect(semQp.state.scale).toBe(2)
    const poucaBanda = planAdaptive(sample({ ...metade, qp: 27, kbps: 5_900, targetKbps: 6_000, keepsResolution: true }), state({ scale: 2, qpLowSince: 30_000 }))
    expect(poucaBanda.state.scale).toBe(2)
    const chromium = planAdaptive(sample({ ...metade, qp: 27 }), state({ scale: 2, qpLowSince: 30_000 }))
    expect(chromium.state.scale).toBe(2)
  })

  it('na captura nativa, só reduz a resolução com compressão muito alta', () => {
    const cheia = { at: 40_000, fps: 95, sourceFps: 95, width: 1920, height: 1080, kbps: 7_000, targetKbps: 7_000 }
    const antes = { qpHighSince: 30_000, targetPrevKbps: 7_000, targetPeakKbps: 7_000, targetPeakAt: 0 }
    expect(planAdaptive(sample({ ...cheia, qp: 37, keepsResolution: true }), state(antes)).state.scale).toBe(1)
    expect(planAdaptive(sample({ ...cheia, qp: 41, keepsResolution: true }), state(antes)).state.scale).toBe(2)
    expect(planAdaptive(sample({ ...cheia, qp: 37 }), state(antes)).state.scale).toBe(2)
  })

  it('volta da metade quando a entrega já passa do alvo e a estimativa tem folga', () => {
    const plan = planAdaptive(
      sample({
        at: 40_000,
        kbps: 5_000,
        targetKbps: 3_100,
        availableKbps: 5_800,
        qp: 42,
        fps: 50,
        sourceFps: 50,
        width: 960,
        height: 540,
      }),
      state({ scale: 2, lastScaleChangeAt: 0, qpLowSince: 20_000 }),
    )
    expect(plan.action).toEqual({ kind: 'scale', scale: 1, reason: 'folga' })
    expect(plan.state.scale).toBe(1)
  })

  it('não repete uma volta desfeita antes da pausa curta', () => {
    const restored = planAdaptive(
      sample({ at: 25_000, qp: 18, fps: 60, targetKbps: 6_000 }),
      state({ scale: 2, qpLowSince: 0 }),
    )
    expect(restored.action).toEqual({ kind: 'scale', scale: 1, reason: 'folga' })

    const first = planAdaptive(sample({ at: 29_500, qp: 34, fps: 40 }), restored.state)
    const down = planAdaptive(sample({ at: 31_500, qp: 34, fps: 40 }), first.state)
    expect(down.action).toEqual({ kind: 'scale', scale: 2, reason: 'compressed' })
    expect(down.state.lastFailedRestoreAt).toBe(31_500)

    const held = planAdaptive(sample({ at: 40_000, qp: 14, fps: 60 }), down.state)
    expect(held.action.kind).toBe('none')
    expect(held.state.scale).toBe(2)

    const later = planAdaptive(
      sample({ at: 31_500 + FAILED_RESTORE_RETRY_MS + 500, qp: 14, fps: 60 }),
      down.state,
    )
    expect(later.action.kind).toBe('none')
    expect(later.state.scale).toBe(2)
    const retried = planAdaptive(
      sample({ at: 31_500 + FAILED_RESTORE_RETRY_MS + 500 + SCALE_RECOVER_MS, qp: 14, fps: 60 }),
      later.state,
    )
    expect(retried.action).toEqual({ kind: 'scale', scale: 1, reason: 'folga' })
  })

  it('ignora a compressão imediatamente após a volta (assentamento)', () => {
    const plan = planAdaptive(
      sample({ at: 26_000, qp: 40, fps: 40, targetKbps: 3_000 }),
      state({ scale: 1, lastRestoreAt: 25_000 }),
    )
    expect(plan.action.kind).toBe('none')
    expect(plan.state.scale).toBe(1)
  })

  it('cede resolução com poucos bits por pixel e QP de compressão', () => {
    const first = planAdaptive(
      sample({ at: 10_000, qp: 31, fps: 60, kbps: 2_000, width: 1350, height: 760 }),
      state(),
    )
    expect(first.action.kind).toBe('none')
    const second = planAdaptive(
      sample({ at: 12_000, qp: 31, fps: 60, kbps: 2_000, width: 1350, height: 760 }),
      first.state,
    )
    expect(second.action).toEqual({ kind: 'scale', scale: 2, reason: 'compressed' })
  })

  it('não cede com QP baixo mesmo com poucos bits por pixel (tela parada)', () => {
    const plan = planAdaptive(
      sample({ at: 12_000, qp: 10, fps: 60, kbps: 400, width: 1350, height: 760 }),
      state({ qpHighSince: 0 }),
    )
    expect(plan.action.kind).toBe('none')
  })

  it('no perfil de 120 fps não corta resolução por compressão quando o limitador é a banda', () => {
    const first = planAdaptive(
      sample({ at: 10_000, qp: 40, targetKbps: 5_000, kbps: 4_500, limiter: 'bandwidth' }),
      initialAdaptiveState(120),
    )
    expect(first.action.kind).toBe('none')
    expect(first.state.qpHighSince).toBeNull()

    let stateNow = first.state
    for (let at = 10_500; at <= 14_000; at += 500) {
      const plan = planAdaptive(
        sample({ at, qp: 40, targetKbps: 5_000, kbps: 4_500, limiter: 'bandwidth' }),
        stateNow,
      )
      expect(plan.action.kind).toBe('none')
      stateNow = plan.state
    }
    expect(stateNow.scale).toBe(1)
  })

  it('no perfil de 120 fps ainda corta resolução por compressão sem limitador de banda', () => {
    const first = planAdaptive(
      sample({ at: 10_000, qp: 40, targetKbps: 5_000, kbps: 4_500, limiter: 'none' }),
      initialAdaptiveState(120),
    )
    expect(first.action.kind).toBe('none')
    const second = planAdaptive(
      sample({ at: 10_000 + SCALE_CONFIRM_MS, qp: 40, targetKbps: 5_000, kbps: 4_500, limiter: 'none' }),
      first.state,
    )
    expect(second.action).toEqual({ kind: 'scale', scale: 2, reason: 'compressed' })
  })

  it('nos perfis de 60 fps o limitador de banda não impede o corte por compressão', () => {
    const first = planAdaptive(
      sample({ at: 10_000, qp: 35, targetKbps: 5_000, kbps: 4_500, limiter: 'bandwidth' }),
      state(),
    )
    expect(first.action.kind).toBe('none')
    const second = planAdaptive(
      sample({ at: 10_000 + SCALE_CONFIRM_MS, qp: 35, targetKbps: 5_000, kbps: 4_500, limiter: 'bandwidth' }),
      first.state,
    )
    expect(second.action).toEqual({ kind: 'scale', scale: 2, reason: 'compressed' })
  })

  it('não reduz resolução em software nem na câmera', () => {
    const software = planAdaptive(
      sample({ at: 14_000, qp: 38, powerEfficient: false }),
      state({ qpHighSince: 0 }),
    )
    expect(software.action.kind).toBe('none')

    const camera = planAdaptive(
      sample({ at: 14_000, qp: 38, role: 'camera' }),
      state({ qpHighSince: 0 }),
    )
    expect(camera.action.kind).toBe('none')
  })

  it('volta para 1080p se o encoder cair para software', () => {
    const plan = planAdaptive(
      sample({ at: 8_000, qp: 33, fps: 58, powerEfficient: false }),
      state({ scale: 2, lastScaleChangeAt: 0 }),
    )
    expect(plan.action).toEqual({ kind: 'scale', scale: 1, reason: 'software' })
  })

  it('devolve 1080p e 60 fps quando a imagem fica confortável por tempo suficiente', () => {
    const first = planAdaptive(
      sample({ at: 20_000, qp: 20, fps: 60, kbps: 8_000, targetKbps: 9_000 }),
      state({ scale: 2, lastScaleChangeAt: 0, qpLowSince: 16_000, fpsCap: 40 }),
    )
    expect(first.action.kind).toBe('none')
    expect(first.state.scale).toBe(2)

    const second = planAdaptive(
      sample({ at: 20_000 + SCALE_RECOVER_MS, qp: 20, fps: 60, kbps: 8_000, targetKbps: 9_000 }),
      first.state,
    )
    expect(second.action).toEqual({ kind: 'scale', scale: 1, reason: 'folga' })
    expect(second.state.fpsCap).toBe(INITIAL_FPS)
  })

  it('devolve 1080p sem relatório de receptor (cliente que não manda feedback)', () => {
    const plan = planAdaptive(
      sample({ at: 20_000, qp: 20, receiverFps: null, receiverAgeMs: null }),
      state({ scale: 2, lastScaleChangeAt: 0, qpLowSince: 0 }),
    )
    expect(plan.action).toEqual({ kind: 'scale', scale: 1, reason: 'folga' })
  })

  it('não devolve 1080p com o receptor descartando quadros', () => {
    const plan = planAdaptive(
      sample({ at: 40_000, qp: 20, fps: 60, receiverDroppedFrames: 2 }),
      state({ scale: 2, lastScaleChangeAt: 0, qpLowSince: 0 }),
    )
    expect(plan.action.kind).not.toBe('scale')
    expect(plan.state.scale).toBe(2)
  })

  it('devolve o frame rate cedido quando a imagem melhora', () => {
    const plan = planAdaptive(
      sample({ at: 25_000, qp: 20 }),
      state({ fpsCap: 40, lastFpsChangeAt: 0 }),
    )
    expect(plan.action).toEqual({ kind: 'fps', maxFramerate: 50, reason: 'folga' })
  })

  it('não sobe o frame rate acima do teto', () => {
    const plan = planAdaptive(
      sample({ at: 25_000, qp: 20 }),
      state({ fpsCap: INITIAL_FPS, lastFpsChangeAt: 0 }),
    )
    expect(plan.action.kind).toBe('none')
    expect(plan.state.fpsCap).toBe(INITIAL_FPS)
  })

  it('só usa o histórico de banda com imagem aceitável', () => {
    const compressed = planAdaptive(sample({ kbps: 9_000, qp: 45 }), state())
    expect(compressed.state.highWaterKbps).toBe(2_000)

    const good = planAdaptive(sample({ at: 12_000, kbps: 9_000, qp: 22 }), compressed.state)
    expect(good.state.highWaterKbps).toBe(9_000)
  })
})

describe('capacidade real do receptor', () => {
  it('não reduz só porque o fps do receptor cai (janela oculta ou minimizada)', () => {
    let stateNow = state()
    for (let at = 20_000; at <= 26_000; at += 1_000) {
      const plan = planAdaptive(
        sample({ at, kbps: 20_900, targetKbps: 19_420, qp: 20, fps: 60, receiverFps: 44 }),
        stateNow,
      )
      expect(plan.action.kind).toBe('none')
      stateNow = plan.state
    }
    expect(stateNow.scale).toBe(1)
  })

  it('reduz quando o receptor descarta quadros por 2 s, sem baixar o teto', () => {
    const first = planAdaptive(
      sample({ at: 20_000, kbps: 20_900, targetKbps: 19_420, qp: 26, fps: 60, receiverDroppedFrames: 3 }),
      state(),
    )
    expect(first.action.kind).toBe('none')
    expect(first.state.receiverWeakSince).toBe(20_000)

    const plan = planAdaptive(
      sample({ at: 22_000, kbps: 20_900, targetKbps: 19_420, qp: 26, fps: 60, receiverDroppedFrames: 3 }),
      first.state,
    )
    expect(plan.action).toEqual({ kind: 'scale', scale: 2, reason: 'receptor-limitado' })
    expect(plan.state.lastReceiverActionAt).toBe(22_000)
  })

  it('não reage a uma queda de uma única amostra do receptor', () => {
    const first = planAdaptive(
      sample({ at: 20_000, qp: 10, fps: 60, receiverFps: 45 }),
      state(),
    )
    const healthy = planAdaptive(
      sample({ at: 21_000, qp: 10, fps: 60, receiverFps: 60 }),
      first.state,
    )
    expect(healthy.action.kind).toBe('none')
    expect(healthy.state.receiverWeakSince).toBeNull()
    expect(healthy.state.scale).toBe(1)
  })

  it('não reage a um congelamento isolado (redimensionar a janela do receptor)', () => {
    const first = planAdaptive(
      sample({ at: 18_000, qp: 25, fps: 60, receiverFps: 60, receiverFreezeMs: 400 }),
      state({ receiverFreezeMsSeen: 0 }),
    )
    expect(first.action.kind).toBe('none')
    expect(first.state.receiverWeakSince).toBeNull()

    const healthy = planAdaptive(
      sample({ at: 19_000, qp: 25, fps: 60, receiverFps: 60, receiverFreezeMs: 400 }),
      first.state,
    )
    expect(healthy.action.kind).toBe('none')
    expect(healthy.state.scale).toBe(1)
  })

  it('reduz com congelamento sustentado por 2 s, mesmo com QP baixo', () => {
    const first = planAdaptive(
      sample({ at: 18_000, qp: 25, fps: 60, receiverFps: 60, receiverFreezeMs: 1_400 }),
      state({ receiverFreezeMsSeen: 0 }),
    )
    expect(first.action.kind).toBe('none')
    expect(first.state.receiverWeakSince).toBe(18_000)

    const plan = planAdaptive(
      sample({ at: 20_000, qp: 25, fps: 60, receiverFps: 60, receiverFreezeMs: 2_800 }),
      first.state,
    )
    expect(plan.action).toEqual({ kind: 'scale', scale: 2, reason: 'receptor-limitado' })
  })

  it('não repete a correção no mesmo episódio', () => {
    const plan = planAdaptive(
      sample({ at: 19_000, qp: 25, fps: 60, receiverFps: 60, receiverFreezeMs: 2_000 }),
      state({ scale: 2, receiverFreezeMsSeen: 1_000, lastReceiverActionAt: 18_000 }),
    )
    expect(plan.action.kind).not.toBe('scale')
    expect(plan.state.scale).toBe(2)
  })

  it('não trata tela parada como receptor fraco: compara com o fps do sender', () => {
    const plan = planAdaptive(
      sample({ at: 20_000, qp: 12, fps: 20, sourceFps: 20, receiverFps: 18 }),
      state(),
    )
    expect(plan.action.kind).toBe('none')
    expect(plan.state.scale).toBe(1)
  })

  it('devolve 1080p com tela parada saudável', () => {
    const plan = planAdaptive(
      sample({ at: 20_000, qp: 12, fps: 20, sourceFps: 20, receiverFps: 19 }),
      state({ scale: 2, qpLowSince: 0 }),
    )
    expect(plan.action).toEqual({ kind: 'scale', scale: 1, reason: 'folga' })
  })

  it('não devolve resolução quando os fps caem para 1 ou 2', () => {
    for (const fps of [1, 2]) {
      const plan = planAdaptive(
        sample({
          at: 20_000,
          qp: null,
          fps,
          sourceFps: fps,
          receiverFps: fps,
          kbps: 3_000,
          targetKbps: 3_262,
          availableKbps: 3_534,
        }),
        state({ scale: 2, lastScaleChangeAt: 0, qpLowSince: 16_000 }),
      )
      expect(plan.action.kind).toBe('none')
      expect(plan.state.scale).toBe(2)
    }
  })

  it('relatório velho do receptor não derruba a resolução', () => {
    const plan = planAdaptive(
      sample({ at: 20_000, qp: 22, receiverFps: 30, receiverAgeMs: 5_000 }),
      state(),
    )
    expect(plan.action.kind).toBe('none')
    expect(plan.state.scale).toBe(1)
  })
})

describe('estimativa travada', () => {
  it('refaz a conexão quando o alvo trava e a imagem fica comprimida', () => {
    const startingState = state({ highWaterKbps: 20_000, lastFpsChangeAt: 30_000 })
    const first = planAdaptive(
      sample({ at: 10_000, kbps: 72, targetKbps: 72, qp: 45, limiter: 'none' }),
      startingState,
    )
    expect(first.action.kind).toBe('none')
    expect(first.state.lowSince).toBe(10_000)

    const second = planAdaptive(
      sample({ at: 22_000, kbps: 72, targetKbps: 72, qp: 45, limiter: 'none' }),
      first.state,
    )
    expect(second.action).toEqual({ kind: 'recover', reason: 'alvo-travado' })
    expect(second.state.recoveries).toBe(1)
  })

  it('não refaz a conexão com perda ou RTT alto', () => {
    const plan = planAdaptive(
      sample({ at: 30_000, kbps: 72, targetKbps: 72, qp: 45, lossPct: 8, rttMs: 300 }),
      state({ highWaterKbps: 20_000, lowSince: 0 }),
    )
    expect(plan.action.kind).toBe('none')
  })

  it('não refaz a conexão quando a estimativa também confirma banda baixa', () => {
    const plan = planAdaptive(
      sample({ at: 30_000, kbps: 72, targetKbps: 72, availableKbps: 72, qp: 45 }),
      state({ highWaterKbps: 20_000, lowSince: 0 }),
    )
    expect(plan.action.kind).toBe('none')
    expect(plan.state.recoveries).toBe(0)
  })

  it('não refaz a conexão com QP baixo (conteúdo parado)', () => {
    const plan = planAdaptive(
      sample({ at: 30_000, kbps: 72, targetKbps: 72, qp: 20 }),
      state({ highWaterKbps: 20_000, lowSince: 0 }),
    )
    expect(plan.action.kind).toBe('none')
  })

  it('não fica refazendo a conexão para sempre', () => {
    const plan = planAdaptive(
      sample({ at: 60_000, kbps: 72, targetKbps: 72, qp: 45 }),
      state({ highWaterKbps: 20_000, lowSince: 0, recoveries: 2 }),
    )
    expect(plan.action.kind).toBe('none')
    expect(plan.state.recoveries).toBe(2)
  })

  it('zera as tentativas quando a conexão volta a entregar', () => {
    const plan = planAdaptive(sample({ kbps: 4_000, qp: 22 }), state({ recoveries: 2 }))
    expect(plan.state.recoveries).toBe(0)
  })
})

describe('QP por codec', () => {
  it('trata QP 40,9 de H.265 como saudável (limiar alto 42)', () => {
    const plan = planAdaptive(sample({ qp: 40.9, codec: 'H265', kbps: 6_628 }), state())
    expect(plan.action).toEqual({ kind: 'none', reason: 'ok' })
    expect(plan.state.highWaterKbps).toBe(6_628)
  })

  it('ainda reage quando o H.265 passa do limiar', () => {
    const first = planAdaptive(sample({ qp: 43, codec: 'H265' }), state())
    expect(first.action.kind).toBe('none')

    const second = planAdaptive(sample({ at: 12_000, qp: 43, codec: 'H265' }), first.state)
    expect(second.action).toEqual({ kind: 'scale', scale: 2, reason: 'compressed' })
  })

  it('devolve o frame rate quando o H.265 sai do QP alto', () => {
    const plan = planAdaptive(
      sample({ at: 10_000, qp: 30, codec: 'H265' }),
      state({ fpsCap: 50, lastFpsChangeAt: 0 }),
    )
    expect(plan.action).toEqual({ kind: 'fps', maxFramerate: 60, reason: 'folga' })
  })
})

describe('teto de fps por perfil', () => {
  it('o estado inicial usa o teto pedido e o padrão continua 60', () => {
    expect(initialAdaptiveState().fpsCap).toBe(INITIAL_FPS)
    expect(initialAdaptiveState().fpsCeiling).toBe(INITIAL_FPS)
    expect(initialAdaptiveState(120).fpsCap).toBe(120)
    expect(initialAdaptiveState(120).fpsCeiling).toBe(120)
  })

  it('baixa o frame rate em CPU de 10 em 10 a partir de 120', () => {
    const plan = planAdaptive(
      sample({ at: 10_000, limiter: 'cpu', qp: 20, kbps: 3_000, fps: 120, sourceFps: 120, receiverFps: 120 }),
      initialAdaptiveState(120),
    )
    expect(plan.action).toEqual({ kind: 'fps', maxFramerate: 110, reason: 'cpu' })
    expect(plan.state.fpsCap).toBe(110)
    expect(plan.state.fpsCeiling).toBe(120)
  })

  it('em CPU, para de baixar quando o envio já acompanha o limite', () => {
    let current = initialAdaptiveState(120)
    for (let at = 10_000; at <= 130_000; at += 500) {
      const fps = Math.min(43, current.fpsCap)
      current = planAdaptive(sample({ at, limiter: 'cpu', qp: 26, fps, sourceFps: 66 }), current).state
    }
    expect(current.fpsCap).toBe(50)
  })

  it('sobe o frame rate pela folga até o teto do perfil e para nele', () => {
    let stateNow = { ...initialAdaptiveState(120), fpsCap: 100, lastFpsChangeAt: 0 }
    let at = 10_000
    const seen: number[] = []
    for (let step = 0; step < 3; step += 1) {
      const plan = planAdaptive(
        sample({ at, qp: 20, fps: 120, sourceFps: 120, receiverFps: 120 }),
        stateNow,
      )
      if (plan.action.kind === 'fps') seen.push(plan.action.maxFramerate)
      stateNow = plan.state
      at += 2_500
    }
    expect(seen).toEqual([110, 120])
    expect(stateNow.fpsCap).toBe(120)
  })

  it('devolve resolução e volta o frame rate ao teto do perfil', () => {
    const first = planAdaptive(
      sample({ at: 20_000, qp: 20, fps: 120, sourceFps: 120, receiverFps: 120, kbps: 8_000, targetKbps: 9_000 }),
      { ...initialAdaptiveState(120), scale: 2, lastScaleChangeAt: 0, qpLowSince: 16_000, fpsCap: 60 },
    )
    expect(first.action.kind).toBe('none')

    const second = planAdaptive(
      sample({
        at: 20_000 + SCALE_RECOVER_MS,
        qp: 20,
        fps: 120,
        sourceFps: 120,
        receiverFps: 120,
        kbps: 8_000,
        targetKbps: 9_000,
      }),
      first.state,
    )
    expect(second.action).toEqual({ kind: 'scale', scale: 1, reason: 'folga' })
    expect(second.state.fpsCap).toBe(120)
  })

  it('recuperação de alvo travado volta o frame rate ao teto do perfil', () => {
    const starting = { ...initialAdaptiveState(120), highWaterKbps: 20_000, lastFpsChangeAt: 30_000, fpsCap: 80 }
    const first = planAdaptive(
      sample({ at: 10_000, kbps: 72, targetKbps: 72, qp: 45, limiter: 'none', fps: 120, sourceFps: 120, receiverFps: 120 }),
      starting,
    )
    expect(first.action.kind).toBe('none')

    const second = planAdaptive(
      sample({ at: 22_000, kbps: 72, targetKbps: 72, qp: 45, limiter: 'none', fps: 120, sourceFps: 120, receiverFps: 120 }),
      first.state,
    )
    expect(second.action).toEqual({ kind: 'recover', reason: 'alvo-travado' })
    expect(second.state.fpsCap).toBe(120)
  })
})
