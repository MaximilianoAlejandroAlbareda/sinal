// Controlador da tela. A regra é simples e simétrica: o teto de banda é alto e
// fixo, e quem decide a taxa real é o controle de congestionamento do navegador.
// O que o app adapta é a resolução (bits por pixel) e, só quando a máquina é o
// gargalo, o frame rate. Toda redução é reversível.
//
// Por que o teto não desce mais: baixar o teto nunca melhora a imagem, só a limita,
// e a estimativa de banda não é comparável com ele de forma confiável (nesta
// máquina ela marcou 24000 kb/s com teto de 24 e 10097 kb/s com teto de 3). O
// controlador antigo descia o teto quando a estimativa caía e só o devolvia com
// estimativa acima do teto; na prática era uma catraca, e cada rede apertada
// prendia a qualidade pelo resto da sessão. O teto é limite, não alvo: com ele alto,
// quem tem banda envia muito e quem não tem fica limitado pela estimativa, sem
// intervenção do app.
//
// Por que a resolução é o ajuste principal: com `maintain-resolution` o Chromium
// responde a falta de banda baixando o frame rate, e o QP sobe quando o alvo do
// encoder é pequeno para a quantidade de pixels. Menos pixels com o mesmo alvo
// devolve detalhe por pixel; voltar a 1080p é só esperar a folga e reverter.
//
// Este arquivo é puro: recebe números, devolve a próxima decisão. Quem lê o
// `getStats` e aplica no sender é o `useRoom`.

export type AdaptiveSample = {
  /** Momento da amostra, em ms (performance.now). */
  at: number
  /** Bits por segundo que o encoder realmente entregou na janela. */
  kbps: number
  /** Alvo atual do encoder (`outbound-rtp.targetBitrate`), em kb/s. */
  targetKbps: number | null
  /** Estimativa de banda (`candidate-pair.availableOutgoingBitrate`), em kb/s. */
  availableKbps: number | null
  /** QP médio por quadro na janela. Vale para H.264/H.265/VP8/VP9. */
  qp: number | null
  /** Codec em uso, sem o prefixo `video/` (ex.: `H264`). */
  codec: string
  /** `qualityLimitationReason`: none, bandwidth, cpu ou other. */
  limiter: string
  fps: number
  /** Papel do sender; a escala adaptativa só vale para a tela. */
  role: 'screen' | 'camera'
  /** Fps que a captura entrega de verdade (media-source), antes do encoder. */
  sourceFps: number
  /** `powerEfficientEncoder`; null quando o navegador não informa. */
  powerEfficient: boolean | null
  /** Tamanho codificado agora (outbound-rtp), já com a escala aplicada. */
  width: number
  height: number
  /** Teto de bits que o sender está aplicando agora, em kb/s (só diagnóstico). */
  capKbps: number
  rttMs: number | null
  lossPct: number | null
  /** O que o receptor relatou, pela sinalização da app. */
  receiverFps: number | null
  receiverJitterMs: number | null
  receiverLossPct: number | null
  receiverFreezes: number | null
  receiverDroppedFrames: number | null
  receiverFreezeMs: number | null
  /** Idade do último relatório do receptor; acima de 2 s não vale como prova. */
  receiverAgeMs: number | null
}

export type AdaptiveState = {
  /** Maior taxa já entregue com imagem aceitável. Prova de que a rede já teve folga. */
  highWaterKbps: number
  /** Quando o alvo começou a ficar travado (ms), ou null. */
  lowSince: number | null
  /** Último refazer de conexão (ms), para não entrar em laço. */
  lastResetAt: number
  /** Teto de frame rate aplicado pelo controlador (só limitado por CPU). */
  fpsCap: number
  /** Última mudança de frame rate (ms). */
  lastFpsChangeAt: number
  /** Desde quando o QP está alto sem parar (ms), ou null. */
  qpHighSince: number | null
  /** Desde quando o QP está confortável (folga para devolver resolução). */
  qpLowSince: number | null
  /** Quantas vezes já refez a conexão por estimativa travada. */
  recoveries: number
  /** Escala de resolução aplicada agora (1 = original, 2 = metade). */
  scale: number
  /** Última mudança de escala (ms), para dar histerese. */
  lastScaleChangeAt: number
  /** Última volta para a resolução original (ms); 0 quando nunca voltou. */
  lastRestoreAt: number
  /** Quando a última volta foi desfeita pela queda de qualidade (ms); 0 = nunca. */
  lastFailedRestoreAt: number
  /** Maior `freezeMs` acumulado já visto no relatório do receptor. */
  receiverFreezeMsSeen: number
  /** Última ação corretiva por limite do receptor (ms). */
  lastReceiverActionAt: number
  /** Desde quando o receptor está limitado sem interrupção; null quando saudável. */
  receiverWeakSince: number | null
  /** Último alvo do encoder visto (kb/s), para detectar a rampa. */
  targetPrevKbps: number | null
  /** Última vez que o alvo subiu (ms); null quando nunca subiu. */
  targetRiseSince: number | null
}

export type AdaptiveAction =
  | { kind: 'none'; reason: string }
  | { kind: 'fps'; maxFramerate: number; reason: string }
  | { kind: 'scale'; scale: number; reason: string }
  | { kind: 'recover'; reason: string }

export const INITIAL_FPS = 60
export const MIN_FPS = 20
export const FPS_STEP = 10
/** Abaixo disso a tela de 1080p já não fica legível e não vale culpar a rede. */
export const MIN_HIGH_WATER_KBPS = 2_000
/** QP acima disso indica blocos visíveis em H.264 (faixa 0–51). */
export const HIGH_QP = 32
/** QP abaixo disso indica imagem confortável, com margem para devolver pixels. */
export const LOW_QP = 24
/** O HEVC usa a mesma faixa 0–51, mas entrega o mesmo detalhe alguns pontos acima
 * do H.264. No teste real de tela pesada o HEVC ficou em QP 38,9 com 61 fps e a
 * imagem nítida no receptor; limitar pelo valor do H.264 cortaria um HEVC saudável. */
export const HIGH_QP_H265 = 42
export const LOW_QP_H265 = 32
/** Limite de QP adequado ao codec em uso. */
export function qpThresholdsFor(codec: string): { high: number; low: number } {
  return /H\.?265/i.test(codec) ? { high: HIGH_QP_H265, low: LOW_QP_H265 } : { high: HIGH_QP, low: LOW_QP }
}
/** Pixelização confirmada por dois segundos antes de ceder resolução. */
export const SCALE_CONFIRM_MS = 2_000
/** Confirmação curta com imagem boa antes de devolver a resolução original. Cinco
 * segundos dão três amostras do painel com QP, fps e bits por pixel favoráveis;
 * a metade não fica presa por um prazo longo com a máquina ociosa. */
export const SCALE_RECOVER_MS = 5_000
/** Só cede resolução com déficit grande de fps: 55 de 60 é 92% da fonte e não se vê
 * como travamento, mas perdia metade dos pixels — era o que fazia a escala pular
 * entre 1080p e metade numa máquina que entrega um pouco menos que a fonte.
 * Com 0,85 o corte passa a exigir perder mais de 9 quadros de 60. */
export const SCALE_FPS_RATIO = 0.85
/** A volta do 1080p exige o encoder colado na fonte; 0,92 devolvia pixels com o
 * encoder ainda entregando 58 de 60 e a redução voltava logo depois. */
export const RECOVER_FPS_RATIO = 0.95
/** Bits por pixel por quadro estimados na resolução nativa. Abaixo disto o alvo
 * atual não paga os pixels de volta e a troca só repetiria a queda. É o mesmo piso
 * de nitidez usado no diagnóstico: abaixo de ~0,06 o bloco aparece. */
export const MIN_RESTORE_BPP = 0.06
/** Bits por pixel por quadro que a imagem está recebendo agora. Com QP de
 * compressão, abaixo disto a tela tem blocos mesmo sem o QP bater no teto do codec:
 * medido a 2 Mb/s em 1350×760 a 60 fps (0,032 bit/px) o HEVC ficou em QP 39 e a
 * imagem borrada, abaixo do limiar de 42. */
export const STARVED_BPP = 0.04
/** QP a partir do qual poucos bits por pixel já significam blocos visíveis. */
export const STARVED_QP = 30
/** Redução até este tempo depois de uma volta significa que a nativa não se
 * sustentou; guarda o alvo daquela tentativa para comparar. */
export const FAILED_RESTORE_MS = 10_000
/** Trocar de resolução reconfigura encoder e decodificador: QP, fps de chegada e
 * jitter levam alguns segundos para assentar. Reduzir nessa janela desfazia a volta
 * boa e armava a pausa de retentativa à toa. */
export const SETTLE_AFTER_RESTORE_MS = 3_000
/** Pausa curta depois de uma volta desfeita. Só vale quando a nativa falhou de
 * verdade, e não segura a metade com folga comprovada. */
export const FAILED_RESTORE_RETRY_MS = 30_000

/** A conexão é considerada limpa com pouca perda e RTT baixo. */
export const CLEAN_LOSS_PCT = 1
export const CLEAN_RTT_MS = 150
/** O receptor manda no controlador: abaixo disto não há folga, mesmo que o sender
 * esteja a 60 fps e com QP baixo. */
export const RECEIVER_MIN_FPS = 50
/** O receptor precisa ficar fraco por dois segundos antes de agir. Uma troca de
 * resolução reconfigura o decodificador e derruba o fps de chegada por uma amostra;
 * reagir a essa amostra criava um quique a cada volta para a nativa. */
export const RECEIVER_CONFIRM_MS = 2_000
/** Congelamento contínuo que já conta como problema real. Um quadro perdido na
 * reconfiguração do decodificador — redimensionar ou mover a janela do receptor —
 * dura frações de segundo e não pode custar metade da resolução. */
export const RECEIVER_STALL_MS = 1_000
/** Jitter acima disto já antecipa buffer/atraso no receptor. */
export const RECEIVER_JITTER_MS = 150
/** Freio entre duas ações corretivas do receptor. */
export const RECEIVER_ACTION_MS = 5_000
/** Tempo de alvo baixo antes de refazer a conexão (último recurso). */
export const RECOVER_AFTER_MS = 12_000
/** Enquanto o alvo sobe, QP alto é consequência da rampa, não falta de pixels. */
export const RAMP_HOLD_MS = 6_000
/** Espera entre dois degraus de volta do frame rate. */
export const FPS_RECOVER_MS = 2_000
/** Intervalo mínimo entre dois refazer de conexão. */
export const RECOVER_COOLDOWN_MS = 60_000
/** Mais que isso e o problema não é um travamento isolado da estimativa. */
export const MAX_RECOVERIES = 2
/** Sem QP, só uma taxa muito baixa justifica refazer a conexão. */
export const SEVERE_KBPS = 300

export function initialAdaptiveState(): AdaptiveState {
  return {
    highWaterKbps: MIN_HIGH_WATER_KBPS,
    lowSince: null,
    lastResetAt: 0,
    fpsCap: INITIAL_FPS,
    lastFpsChangeAt: 0,
    qpHighSince: null,
    qpLowSince: null,
    recoveries: 0,
    scale: 1,
    lastScaleChangeAt: 0,
    lastRestoreAt: 0,
    lastFailedRestoreAt: 0,
    receiverFreezeMsSeen: 0,
    lastReceiverActionAt: 0,
    receiverWeakSince: null,
    targetPrevKbps: null,
    targetRiseSince: null,
  }
}

export function qpUsable(sample: AdaptiveSample): boolean {
  return (
    /H\.?264|H\.?265|VP8|VP9|AV1/i.test(sample.codec) &&
    sample.qp !== null &&
    Number.isFinite(sample.qp)
  )
}

function clampFps(value: number): number {
  return Math.max(MIN_FPS, Math.min(INITIAL_FPS, value))
}

/** Bits por pixel por quadro que a resolução nativa teria com o alvo atual.
 *
 * `scale` multiplica o tamanho codificado de volta ao nativo (684×384 → 1368×768
 * com o fator par). Abaixo de MIN_RESTORE_BPP a volta só repetiria a compressão.
 */
function estimatedNativeBpp(sample: AdaptiveSample, scale: number): number | null {
  if (!(sample.width > 0) || !(sample.height > 0) || !(sample.fps > 0)) return null
  if (sample.targetKbps === null || sample.targetKbps <= 0) return null
  const factor = Math.max(1, scale)
  const pixels = sample.width * sample.height * factor * factor * sample.fps
  return pixels > 0 ? (sample.targetKbps * 1000) / pixels : null
}

/** Aplica a meia resolução e registra se essa redução desfaz uma volta recente. */
function scaleDown(next: AdaptiveState, now: number): void {
  next.scale = 2
  next.qpHighSince = null
  next.qpLowSince = null
  next.lastScaleChangeAt = now
  // Reduzir até 10 s depois de devolver os pixels é a prova de que a nativa não
  // se sustentou; a próxima tentativa espera a pausa curta de confirmação.
  if (next.lastRestoreAt > 0 && now - next.lastRestoreAt <= FAILED_RESTORE_MS) {
    next.lastFailedRestoreAt = now
  }
  next.lastRestoreAt = 0
}

/**
 * Decide o próximo passo. `now` existe para os testes; em produção é a hora da
 * amostra. A função não aplica nada — devolve a ação e o estado atualizado.
 */
export function planAdaptive(
  sample: AdaptiveSample,
  state: AdaptiveState,
  now: number = sample.at,
): { state: AdaptiveState; action: AdaptiveAction } {
  const next: AdaptiveState = { ...state }
  const limits = qpThresholdsFor(sample.codec)

  // Rampa do alvo: enquanto ele sobe, o QP alto vem do alvo baixo do início, não de
  // pixels demais. Cortar resolução nessa janela deixava a transmissão em metade dos
  // pixels justamente nos primeiros segundos, que é o que se vê como pixelado.
  //
  // O carimbo guarda a última subida e não é apagado numa queda: medido, um degrau de
  // 10% para baixo no meio da rampa liberava o corte no mesmo segundo e prendia a tela
  // em metade dos pixels por 18 s. Com o carimbo intacto o corte só volta a valer
  // depois de RAMP_HOLD_MS sem nenhuma subida — que é o caso do aperto de verdade.
  if (sample.targetKbps !== null) {
    const previousTarget = next.targetPrevKbps
    if (previousTarget !== null && sample.targetKbps > previousTarget * 1.05) {
      next.targetRiseSince = now
    }
    next.targetPrevKbps = sample.targetKbps
  }
  const targetRising = next.targetRiseSince !== null && now - next.targetRiseSince <= RAMP_HOLD_MS
  const knownQp = qpUsable(sample)
  const highQp = knownQp && sample.qp! >= limits.high
  const comfortableQp = !knownQp || sample.qp! < limits.low
  const networkClean =
    (sample.lossPct === null || sample.lossPct < CLEAN_LOSS_PCT) &&
    (sample.rttMs === null || sample.rttMs < CLEAN_RTT_MS)

  // A maior taxa já vista é a referência do que a conexão consegue. Só conta
  // amostra com imagem aceitável: um pico de keyframe com QP alto não é prova.
  if (sample.kbps > next.highWaterKbps && (!knownQp || sample.qp! < limits.high)) {
    next.highWaterKbps = sample.kbps
  }

  const fpsBelowSource =
    sample.sourceFps > 0 && sample.fps < sample.sourceFps * SCALE_FPS_RATIO
  // Bits por pixel por quadro que a imagem recebe agora (tamanho codificado atual).
  const frameBpp =
    sample.width > 0 && sample.height > 0 && sample.fps > 0
      ? (sample.kbps * 1000) / (sample.width * sample.height * sample.fps)
      : null
  // Bit/px baixo com QP de compressão: a imagem já tem blocos, mesmo que o QP
  // ainda não tenha chegado ao teto do codec. Tela parada não entra aqui: o QP baixo
  // mostra que poucos bits bastam para o conteúdo.
  const starved =
    knownQp && sample.qp! >= STARVED_QP && frameBpp !== null && frameBpp < STARVED_BPP
  // Para devolver o 1080p o encoder tem de estar colado na fonte (ver
  // RECOVER_FPS_RATIO), não apenas acima do corte de redução.
  const fpsMatchesSource =
    sample.sourceFps <= 0 || sample.fps >= sample.sourceFps * RECOVER_FPS_RATIO
  const scaleEligible =
    sample.role === 'screen' &&
    /H\.?264|H\.?265/i.test(sample.codec) &&
    sample.powerEfficient !== false &&
    sample.limiter !== 'cpu'

  // Relatório do receptor: só vale o recente. Um número de 10 s atrás não prova o
  // presente, e um relatório velho não pode derrubar a resolução.
  const receiverKnown =
    sample.receiverAgeMs !== null && sample.receiverAgeMs <= 2_000 && sample.receiverFps !== null
  const receiverFps = sample.receiverFps ?? 0
  const receiverLoss = sample.receiverLossPct ?? 0
  const receiverJitter = sample.receiverJitterMs ?? 0
  const receiverDropped = sample.receiverDroppedFrames ?? 0
  // `freezeMs` é o total acumulado pelo receptor. O delta da amostra diz quanto
  // tempo a imagem ficou parada agora: 1 s já é travamento visível; um piscar de
  // 200–400 ms na reconfiguração da janela não é.
  const freezeMsDelta =
    sample.receiverFreezeMs !== null
      ? Math.max(0, sample.receiverFreezeMs - next.receiverFreezeMsSeen)
      : 0
  if (sample.receiverFreezeMs !== null) {
    next.receiverFreezeMsSeen = Math.max(next.receiverFreezeMsSeen, sample.receiverFreezeMs)
  }
  const receiverStalled = receiverKnown && freezeMsDelta >= RECEIVER_STALL_MS
  // Fps baixo do receptor, sozinho, não acusa problema: uma janela oculta ou
  // minimizada para de entregar quadros ao decodificador e o número cai sem perda,
  // sem descarte e sem congelamento. Numa sala real isso criava um laço de 6 s:
  // metade pelo fps baixo, volta pela folga, metade de novo. Só age com sinal real
  // de problema — congelamento, quadro descartado ou perda — e compara o fps só
  // como apoio do jitter.
  const receiverFpsFloor = Math.min(
    RECEIVER_MIN_FPS,
    Math.max(1, sample.fps || sample.sourceFps) * 0.85,
  )
  const receiverFpsLow = receiverKnown && receiverFps < receiverFpsFloor
  const receiverWeak =
    receiverKnown &&
    (receiverStalled ||
      receiverDropped > 0 ||
      receiverLoss >= CLEAN_LOSS_PCT ||
      (receiverJitter > RECEIVER_JITTER_MS && receiverFpsLow))
  // Sem relatório recente (cliente antigo, ou o peer parou de mandar) não há prova
  // de problema: bloquear a volta da resolução por falta de dado prenderia o vídeo
  // em metade dos pixels para sempre. Com relatório recente, ele precisa estar bom.
  const receiverHealthy =
    !receiverKnown ||
    (freezeMsDelta < RECEIVER_STALL_MS && receiverDropped === 0 && receiverLoss < CLEAN_LOSS_PCT)

  if (receiverWeak) {
    if (next.receiverWeakSince === null) next.receiverWeakSince = now
  } else {
    next.receiverWeakSince = null
  }

  // O Chromium pode cair para OpenH264 quando a escala gera uma dimensão que o
  // encoder de hardware não aceita. Se isso acontecer, volta para a resolução
  // original na hora: software nunca fica de pé nesta transmissão.
  if (next.scale > 1 && sample.powerEfficient === false) {
    next.scale = 1
    next.qpLowSince = null
    next.lastScaleChangeAt = now
    return { state: next, action: { kind: 'scale', scale: 1, reason: 'software' } }
  }

  // O receptor manda mais do que o sender. Menos pixels resolvem os dois lados:
  // menos pacotes na rede e menos trabalho para decodificar. O teto de banda não
  // entra aqui — baixá-lo não melhora a imagem, só a limita pelo resto da sessão.
  // Só conta sinal sustentado: a janela do receptor pode ser redimensionada ou
  // movida no meio da transmissão sem custar resolução.
  // Nenhum sinal isolado derruba a resolução: congelamento, descarte, perda e
  // jitter precisam se manter por 2 s. Era o congelamento único da reconfiguração
  // da janela do receptor que forçava metade sem problema real de rede ou decode.
  const receiverConfirmed =
    next.receiverWeakSince !== null && now - next.receiverWeakSince >= RECEIVER_CONFIRM_MS
  if (
    scaleEligible &&
    receiverWeak &&
    receiverConfirmed &&
    next.scale === 1 &&
    now - next.lastRestoreAt > SETTLE_AFTER_RESTORE_MS &&
    now - next.lastReceiverActionAt >= RECEIVER_ACTION_MS
  ) {
    scaleDown(next, now)
    next.lastReceiverActionAt = now
    return { state: next, action: { kind: 'scale', scale: 2, reason: 'receptor-limitado' } }
  }

  // CPU: o custo do encoder cai com menos quadros. A resolução fica intacta,
  // porque baixá-la borraria texto sem resolver o gargalo da máquina.
  if (sample.limiter === 'cpu') {
    if (next.fpsCap > MIN_FPS && now - next.lastFpsChangeAt >= 5_000) {
      const fps = clampFps(next.fpsCap - FPS_STEP)
      next.fpsCap = fps
      next.lastFpsChangeAt = now
      return { state: next, action: { kind: 'fps', maxFramerate: fps, reason: 'cpu' } }
    }
    return { state: next, action: { kind: 'none', reason: 'cpu' } }
  }

  // Um alvo muito abaixo do que a mesma conexão já entregou não melhora com
  // menos pixels: o problema é a estimativa de congestionamento. Isto vem antes
  // da escala, senão o controlador gastaria a confirmação de 2 s numa redução que
  // não resolve nada.
  const recovered = planRecovery(sample, next, now, {
    highQp,
    knownQp,
    limits,
    networkClean,
  })
  if (recovered.action.kind === 'recover' || recovered.action.reason === 'aguardando-recuperacao') {
    return recovered
  }
  Object.assign(next, recovered.state)

  // Imagem comprimida (QP alto) ou encoder cedendo frame rate enquanto o mesmo
  // alvo de bits cobre pixels demais: metade da resolução sobe os bits por pixel.
  // É o único caminho que devolve detalhe sem código de software e sem baixar o
  // teto. A decisão é reversível e espera confirmação para não oscilar.
  if (
    scaleEligible &&
    next.scale === 1 &&
    now - next.lastRestoreAt > SETTLE_AFTER_RESTORE_MS
  ) {
    // QP alto enquanto o alvo sobe é a rampa, não falta de pixels: cortar aí prendia a
    // tela em metade por dezenas de segundos. Medido: a 1080p com alvo a 1 Mb/s e QP 42
    // o corte não trouxe banda nenhuma.
    // Déficit de fps e bits por pixel baixos são outra coisa: o encoder já está
    // apertado neste tamanho, entrega 17 de 50 quadros e, como manda menos do que pode,
    // o estimador de banda do navegador para de subir. Aí a meia resolução devolve
    // quadros e destrava a rampa — medido: 17 fps em 1080p para 46 fps em 540p, com o
    // alvo subindo de 2 para 9 Mb/s nos 40 s seguintes.
    if ((highQp && !targetRising) || fpsBelowSource || starved) {
      if (next.qpHighSince === null) next.qpHighSince = now
      if (now - next.qpHighSince >= SCALE_CONFIRM_MS) {
        scaleDown(next, now)
        return { state: next, action: { kind: 'scale', scale: 2, reason: 'compressed' } }
      }
      return { state: next, action: { kind: 'none', reason: 'confirmando-compressao' } }
    }
    next.qpHighSince = null
  }

  // Folga medida pelo que a conexão já entrega, não pelo alvo do encoder. O alvo
  // chega atrasado: medido, a entrega estava em 5,0 Mb/s com alvo em 3,1 e estimativa
  // em 5,8, e a tela ficou presa em 960×540 com QP 42 mesmo com a rede limpa. Quando
  // a entrega já passa do alvo e a estimativa tem folga sobre ele, o alvo não é o
  // orçamento real: devolver os pixels é o que faz o encoder pedir mais e a
  // estimativa subir de novo. A volta continua sujeita a confirmação, rede limpa,
  // receptor saudável e encoder de hardware.
  const slackProven =
    sample.targetKbps !== null &&
    sample.targetKbps > 0 &&
    sample.kbps >= sample.targetKbps * 1.05 &&
    sample.availableKbps !== null &&
    sample.availableKbps >= sample.targetKbps * 1.5 &&
    sample.limiter === 'none'

  // A folga voltou: a imagem está confortável, o encoder acompanha a fonte, o
  // encoder é de hardware e o alvo atual paga os pixels da resolução nativa.
  // Devolve a nativa depois de uma confirmação curta — sem prazo longo em metade.
  if (next.scale > 1) {
    const nativeBpp = estimatedNativeBpp(sample, next.scale)
    const fitsNative = nativeBpp === null || nativeBpp >= MIN_RESTORE_BPP
    // Volta desfeita não se repete a cada confirmação: espera a pausa curta. Sem
    // isso, o alvo crescendo sozinho liberava uma tentativa nova a cada 6 s.
    const retryAllowed =
      next.lastFailedRestoreAt === 0 ||
      now - next.lastFailedRestoreAt >= FAILED_RESTORE_RETRY_MS
    // QP alto por conteúdo difícil (ruído) não pode prender a metade: o que decide é
    // o alvo pagar os pixels da nativa. O piso de MIN_RESTORE_BPP já é o ponto em que
    // o bloco deixa de aparecer; exigir QP baixo além dele prendia a tela em 960×540
    // com QP 42 e alvo de 6,1 Mb/s, que paga 0,059 bit/px em 1080p50.
    const canHoldNative = fitsNative
    if (
      (slackProven || canHoldNative) &&
      fpsMatchesSource &&
      sample.powerEfficient !== false &&
      retryAllowed &&
      networkClean &&
      receiverHealthy
    ) {
      if (next.qpLowSince === null) next.qpLowSince = now
      if (now - next.qpLowSince >= SCALE_RECOVER_MS) {
        next.scale = 1
        next.qpLowSince = null
        next.lastScaleChangeAt = now
        next.lastRestoreAt = now
        next.lastFailedRestoreAt = 0
        next.fpsCap = INITIAL_FPS
        next.lastFpsChangeAt = now
        return { state: next, action: { kind: 'scale', scale: 1, reason: 'folga' } }
      }
    } else {
      next.qpLowSince = null
    }
    // Meia resolução com QP alto: o problema é o alvo do encoder, não a escala.
    // Não cede mais nada aqui.
    return { state: next, action: { kind: 'none', reason: 'metade-da-resolucao' } }
  }

  // Devolve o frame rate cedido pela CPU quando o encoder acompanha a fonte de
  // novo. Só existe teto de fps quando a máquina foi o gargalo.
  if (
    comfortableQp &&
    next.fpsCap < INITIAL_FPS &&
    now - next.lastFpsChangeAt >= FPS_RECOVER_MS &&
    sample.limiter !== 'cpu'
  ) {
    const fps = clampFps(next.fpsCap + FPS_STEP)
    next.fpsCap = fps
    next.lastFpsChangeAt = now
    return { state: next, action: { kind: 'fps', maxFramerate: fps, reason: 'folga' } }
  }

  return { state: next, action: { kind: 'none', reason: 'ok' } }
}

/**
 * Último recurso: a estimativa de congestionamento travou muito abaixo do que a
 * mesma conexão já entregou, a rede está limpa e a imagem continua comprimida.
 * Nenhum parâmetro do sender destrava isso; a conexão nova começa a estimativa do
 * zero. Limitado a duas tentativas e a uma por minuto para não derrubar a imagem
 * em laço.
 */
function planRecovery(
  sample: AdaptiveSample,
  next: AdaptiveState,
  now: number,
  context: { highQp: boolean; knownQp: boolean; limits: { high: number; low: number }; networkClean: boolean },
): { state: AdaptiveState; action: AdaptiveAction } {
  const highWater = next.highWaterKbps
  const targetLow = sample.targetKbps !== null && highWater > 0 && sample.targetKbps < highWater * 0.5
  const actualLow = highWater > 0 && sample.kbps < highWater * 0.25
  const badPicture = context.knownQp ? context.highQp : sample.kbps < SEVERE_KBPS
  // Se a própria estimativa também está baixa, o problema é a conexão de verdade:
  // refazer não traz banda e só derruba a imagem por alguns segundos.
  const estimateHealthy =
    sample.availableKbps === null || sample.availableKbps > Math.max(1_000, (sample.targetKbps ?? 0) * 1.5)
  const canRecover =
    highWater >= MIN_HIGH_WATER_KBPS &&
    targetLow &&
    actualLow &&
    context.networkClean &&
    estimateHealthy &&
    badPicture &&
    sample.limiter === 'none' &&
    next.recoveries < MAX_RECOVERIES

  if (!canRecover) {
    next.lowSince = null
    if (sample.kbps >= MIN_HIGH_WATER_KBPS) next.recoveries = 0
    return { state: next, action: { kind: 'none', reason: 'ok' } }
  }

  if (next.lowSince === null) next.lowSince = now
  const cooldownOk = next.lastResetAt === 0 || now - next.lastResetAt >= RECOVER_COOLDOWN_MS
  if (now - next.lowSince >= RECOVER_AFTER_MS && cooldownOk) {
    next.lowSince = null
    next.lastResetAt = now
    next.recoveries += 1
    next.fpsCap = INITIAL_FPS
    next.lastFpsChangeAt = now
    next.qpHighSince = null
    return { state: next, action: { kind: 'recover', reason: 'alvo-travado' } }
  }
  return { state: next, action: { kind: 'none', reason: 'aguardando-recuperacao' } }
}
