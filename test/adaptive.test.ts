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
    // Nenhuma ação existe para baixar o teto: era isso que prendia a qualidade.
    expect(Object.keys(plan.state)).not.toContain('capKbps')
  })

  it('baixa o frame rate em CPU sem tocar na resolução', () => {
    const plan = planAdaptive(sample({ limiter: 'cpu', qp: 20, kbps: 3_000 }), state())
    expect(plan.action).toEqual({ kind: 'fps', maxFramerate: 50, reason: 'cpu' })
    expect(plan.state.scale).toBe(1)
  })

  it('não cede resolução enquanto o alvo do encoder está subindo', () => {
    // Alvo subindo do arranque: o QP alto vem do alvo baixo, não de pixels demais.
    // Cortar nessa janela deixava a transmissão em metade dos pixels nos primeiros
    // segundos, que é justamente o que se vê como pixelado.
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

  it('devolve a nativa com QP alto quando o alvo paga muitos bits por pixel', () => {
    // QP alto em tela de ruído não significa falta de bits: com 24 Mb/s em 1366×692
    // sobram ~0,4 bit/px e o bloco não aparece. Exigir QP baixo prendia a metade.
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
    // Caso do 1080p60 com alvo pequeno e maintain-resolution: o Chromium derruba
    // o frame rate em vez de subir o QP, e a imagem fica travada.
    const first = planAdaptive(sample({ fps: 24, qp: 20 }), state())
    expect(first.action.kind).toBe('none')

    const second = planAdaptive(sample({ at: 12_000, fps: 24, qp: 20 }), first.state)
    expect(second.action).toEqual({ kind: 'scale', scale: 2, reason: 'compressed' })
  })

  it('não cede resolução quando a máquina entrega um pouco menos que a fonte', () => {
    // 55 de 60 fps era 92% da fonte e disparava a meia resolução: a imagem perdia
    // metade dos pixels por um déficit que quase não se vê.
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
    // Metade de 1280×720 a 50 fps com alvo de 1 Mb/s: a nativa ficaria em 0,006
    // bit/px. Voltar ali só trocaria metade nítida por nativa blocosa.
    const plan = planAdaptive(
      sample({ at: 40_000, qp: 12, fps: 50, sourceFps: 50, width: 640, height: 360, kbps: 900, availableKbps: 1_200, targetKbps: 1_000 }),
      state({ scale: 2, qpLowSince: 0 }),
    )
    expect(plan.action.kind).toBe('none')
    expect(plan.state.scale).toBe(2)
  })

  it('volta da metade quando a entrega já passa do alvo e a estimativa tem folga', () => {
    // Preso em 960×540 com QP 42 e alvo em 3,1 Mb/s enquanto a conexão entregava
    // 5,0 Mb/s e a estimativa marcava 5,8: o alvo era atraso, não orçamento. Devolver
    // os pixels é o que faz o encoder pedir mais e a imagem sair do bloco.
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

    // A nativa não se sustenta depois do assentamento: queda registra a falha.
    const first = planAdaptive(sample({ at: 29_500, qp: 34, fps: 40 }), restored.state)
    const down = planAdaptive(sample({ at: 31_500, qp: 34, fps: 40 }), first.state)
    expect(down.action).toEqual({ kind: 'scale', scale: 2, reason: 'compressed' })
    expect(down.state.lastFailedRestoreAt).toBe(31_500)

    // Com folga e poucos segundos depois, não tenta de novo.
    const held = planAdaptive(sample({ at: 40_000, qp: 14, fps: 60 }), down.state)
    expect(held.action.kind).toBe('none')
    expect(held.state.scale).toBe(2)

    // A pausa curta libera a tentativa; a confirmação de 5 s segue valendo.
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
    // 2 Mb/s em 1350×760 a 60 fps = 0,032 bit/px; o HEVC ficou em QP 39 e borrado,
    // abaixo do limite de 42. Menos pixels devolvem detalhe sem baixar o teto.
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
    // A janela oculta para de entregar quadros ao decodificador sem perda, sem
    // descarte e sem congelamento. Era esse número que fazia a escala pular a cada
    // 6 s numa sala real.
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
    // Trocar de resolução reconfigura o decodificador e derruba o fps por uma
    // amostra; isso derrubava a nativa de novo logo depois de voltar.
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
    // Fechar, mover ou redimensionar o painel do receptor reconfigura o
    // decodificador e registra um congelamento curto. Isso não é problema de rede
    // nem de decode e não pode custar metade da resolução.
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
    // Desktop estático entrega 20 quadros dos dois lados. Com o piso fixo de 50, a
    // sala real caía para 540p em 3 s e nunca voltava.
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
