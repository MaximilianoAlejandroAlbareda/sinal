export type AdaptiveSample = {
  at: number
  kbps: number
  targetKbps: number | null
  availableKbps: number | null
  qp: number | null
  codec: string
  limiter: string
  fps: number
  role: 'screen' | 'camera'
  sourceFps: number
  powerEfficient: boolean | null
  width: number
  height: number
  capKbps: number
  rttMs: number | null
  lossPct: number | null
  receiverFps: number | null
  receiverJitterMs: number | null
  receiverLossPct: number | null
  receiverFreezes: number | null
  receiverDroppedFrames: number | null
  receiverFreezeMs: number | null
  receiverAgeMs: number | null
  keepsResolution?: boolean
}

export type AdaptiveState = {
  highWaterKbps: number
  lowSince: number | null
  lastResetAt: number
  fpsCap: number
  fpsCeiling: number
  lastFpsChangeAt: number
  qpHighSince: number | null
  qpLowSince: number | null
  recoveries: number
  scale: number
  lastScaleChangeAt: number
  lastRestoreAt: number
  lastFailedRestoreAt: number
  receiverFreezeMsSeen: number
  lastReceiverActionAt: number
  receiverWeakSince: number | null
  targetPrevKbps: number | null
  targetRiseSince: number | null
  targetPeakKbps: number
  targetPeakAt: number | null
}

export type AdaptiveAction =
  | { kind: 'none'; reason: string }
  | { kind: 'fps'; maxFramerate: number; reason: string }
  | { kind: 'scale'; scale: number; reason: string }
  | { kind: 'recover'; reason: string }

export const INITIAL_FPS = 60
export const MIN_FPS = 20
export const FPS_STEP = 10
export const MIN_HIGH_WATER_KBPS = 2_000
export const HIGH_QP = 32
export const LOW_QP = 24
export const HIGH_QP_H265 = 42
export const LOW_QP_H265 = 32
export function qpThresholdsFor(codec: string): { high: number; low: number } {
  return /H\.?265/i.test(codec) ? { high: HIGH_QP_H265, low: LOW_QP_H265 } : { high: HIGH_QP, low: LOW_QP }
}
export const SCALE_CONFIRM_MS = 2_000
export const SCALE_CONFIRM_SHARP_MS = 8_000
export const SCALE_RECOVER_MS = 5_000
export const SCALE_FPS_RATIO = 0.85
export const CPU_KEEPS_UP_RATIO = 0.85
export const RECOVER_FPS_RATIO = 0.95
export const RECOVER_FPS_RATIO_KEEPING = 0.85
export const MIN_RESTORE_BPP = 0.06
export const EARLY_RESTORE_BPP = 0.035
export const EARLY_RESTORE_QP_MARGIN = 6
export const KEEPING_QP_MARGIN = 8
export const STARVED_BPP = 0.04
export const STARVED_QP = 30
export const FAILED_RESTORE_MS = 10_000
export const SETTLE_AFTER_RESTORE_MS = 3_000
export const FAILED_RESTORE_RETRY_MS = 30_000

export const CLEAN_LOSS_PCT = 1
export const CLEAN_RTT_MS = 150
export const RECEIVER_MIN_FPS = 50
export const RECEIVER_CONFIRM_MS = 2_000
export const RECEIVER_STALL_MS = 1_000
export const RECEIVER_JITTER_MS = 150
export const RECEIVER_ACTION_MS = 5_000
export const RECOVER_AFTER_MS = 12_000
export const RAMP_HOLD_MS = 6_000
export const FPS_RECOVER_MS = 2_000
export const RECOVER_COOLDOWN_MS = 60_000
export const MAX_RECOVERIES = 2
export const SEVERE_KBPS = 300

export function initialAdaptiveState(fpsCeiling: number = INITIAL_FPS): AdaptiveState {
  return {
    highWaterKbps: MIN_HIGH_WATER_KBPS,
    lowSince: null,
    lastResetAt: 0,
    fpsCap: fpsCeiling,
    fpsCeiling,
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
    targetPeakKbps: 0,
    targetPeakAt: null,
  }
}

export function qpUsable(sample: AdaptiveSample): boolean {
  return (
    /H\.?264|H\.?265|VP8|VP9|AV1/i.test(sample.codec) &&
    sample.qp !== null &&
    Number.isFinite(sample.qp)
  )
}

function clampFps(value: number, ceiling: number): number {
  return Math.max(MIN_FPS, Math.min(ceiling, value))
}

function estimatedNativeBpp(sample: AdaptiveSample, scale: number): number | null {
  if (!(sample.width > 0) || !(sample.height > 0) || !(sample.fps > 0)) return null
  if (sample.targetKbps === null || sample.targetKbps <= 0) return null
  const factor = Math.max(1, scale)
  const pixels = sample.width * sample.height * factor * factor * sample.fps
  return pixels > 0 ? (sample.targetKbps * 1000) / pixels : null
}

function scaleDown(next: AdaptiveState, now: number): void {
  next.scale = 2
  next.qpHighSince = null
  next.qpLowSince = null
  next.lastScaleChangeAt = now
  if (next.lastRestoreAt > 0 && now - next.lastRestoreAt <= FAILED_RESTORE_MS) {
    next.lastFailedRestoreAt = now
  }
  next.lastRestoreAt = 0
}

export function planAdaptive(
  sample: AdaptiveSample,
  state: AdaptiveState,
  now: number = sample.at,
): { state: AdaptiveState; action: AdaptiveAction } {
  const next: AdaptiveState = { ...state }
  const limits = qpThresholdsFor(sample.codec)

  if (sample.targetKbps !== null) {
    const previousTarget = next.targetPrevKbps
    if (previousTarget !== null && sample.targetKbps > previousTarget * 1.05) {
      next.targetRiseSince = now
    }
    next.targetPrevKbps = sample.targetKbps
    if (sample.targetKbps > next.targetPeakKbps * 1.05) {
      next.targetPeakKbps = sample.targetKbps
      next.targetPeakAt = now
    }
  }
  const keepsResolution = sample.keepsResolution === true
  const rampingUp =
    keepsResolution && next.targetPeakAt !== null && now - next.targetPeakAt <= RAMP_HOLD_MS
  const recoverFpsRatio = keepsResolution ? RECOVER_FPS_RATIO_KEEPING : RECOVER_FPS_RATIO
  const targetRising = next.targetRiseSince !== null && now - next.targetRiseSince <= RAMP_HOLD_MS
  const knownQp = qpUsable(sample)
  const highQp = knownQp && sample.qp! >= limits.high
  const comfortableQp = !knownQp || sample.qp! < limits.low
  const networkClean =
    (sample.lossPct === null || sample.lossPct < CLEAN_LOSS_PCT) &&
    (sample.rttMs === null || sample.rttMs < CLEAN_RTT_MS)

  if (sample.kbps > next.highWaterKbps && (!knownQp || sample.qp! < limits.high)) {
    next.highWaterKbps = sample.kbps
  }

  const fpsBelowSource =
    sample.sourceFps > 0 && sample.fps < sample.sourceFps * SCALE_FPS_RATIO
  const frameBpp =
    sample.width > 0 && sample.height > 0 && sample.fps > 0
      ? (sample.kbps * 1000) / (sample.width * sample.height * sample.fps)
      : null
  const scaleQpHigh = keepsResolution ? limits.high + KEEPING_QP_MARGIN : limits.high
  const scaleHighQp = knownQp && sample.qp! >= scaleQpHigh
  const starved =
    knownQp &&
    sample.qp! >= (keepsResolution ? scaleQpHigh : STARVED_QP) &&
    frameBpp !== null &&
    frameBpp < STARVED_BPP
  const fpsMatchesSource =
    sample.fps >= MIN_FPS &&
    (sample.sourceFps <= 0 || sample.fps >= sample.sourceFps * recoverFpsRatio)
  const scaleEligible =
    sample.role === 'screen' &&
    /H\.?264|H\.?265/i.test(sample.codec) &&
    sample.powerEfficient !== false &&
    sample.limiter !== 'cpu'

  const receiverKnown =
    sample.receiverAgeMs !== null && sample.receiverAgeMs <= 2_000 && sample.receiverFps !== null
  const receiverFps = sample.receiverFps ?? 0
  const receiverLoss = sample.receiverLossPct ?? 0
  const receiverJitter = sample.receiverJitterMs ?? 0
  const receiverDropped = sample.receiverDroppedFrames ?? 0
  const freezeMsDelta =
    sample.receiverFreezeMs !== null
      ? Math.max(0, sample.receiverFreezeMs - next.receiverFreezeMsSeen)
      : 0
  if (sample.receiverFreezeMs !== null) {
    next.receiverFreezeMsSeen = Math.max(next.receiverFreezeMsSeen, sample.receiverFreezeMs)
  }
  const receiverStalled = receiverKnown && freezeMsDelta >= RECEIVER_STALL_MS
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
  const receiverHealthy =
    !receiverKnown ||
    (freezeMsDelta < RECEIVER_STALL_MS && receiverDropped === 0 && receiverLoss < CLEAN_LOSS_PCT)

  if (receiverWeak) {
    if (next.receiverWeakSince === null) next.receiverWeakSince = now
  } else {
    next.receiverWeakSince = null
  }

  if (next.scale > 1 && sample.powerEfficient === false) {
    next.scale = 1
    next.qpLowSince = null
    next.lastScaleChangeAt = now
    return { state: next, action: { kind: 'scale', scale: 1, reason: 'software' } }
  }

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

  if (sample.limiter === 'cpu') {
    const keepsUp =
      next.fpsCap <= next.fpsCeiling / 2 && sample.fps >= next.fpsCap * CPU_KEEPS_UP_RATIO
    if (!keepsUp && next.fpsCap > MIN_FPS && now - next.lastFpsChangeAt >= 5_000) {
      const fps = clampFps(next.fpsCap - FPS_STEP, next.fpsCeiling)
      next.fpsCap = fps
      next.lastFpsChangeAt = now
      return { state: next, action: { kind: 'fps', maxFramerate: fps, reason: 'cpu' } }
    }
    return { state: next, action: { kind: 'none', reason: 'cpu' } }
  }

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

  const bandwidthHandled = next.fpsCeiling > INITIAL_FPS && sample.limiter === 'bandwidth'
  if (
    scaleEligible &&
    next.scale === 1 &&
    now - next.lastRestoreAt > SETTLE_AFTER_RESTORE_MS
  ) {
    if (bandwidthHandled || rampingUp) {
      next.qpHighSince = null
    } else if ((scaleHighQp && !targetRising) || fpsBelowSource || starved) {
      if (next.qpHighSince === null) next.qpHighSince = now
      const sharpPicture = keepsResolution && knownQp && comfortableQp && !starved
      const confirmMs = sharpPicture ? SCALE_CONFIRM_SHARP_MS : SCALE_CONFIRM_MS
      if (now - next.qpHighSince >= confirmMs) {
        scaleDown(next, now)
        return { state: next, action: { kind: 'scale', scale: 2, reason: 'compressed' } }
      }
      return { state: next, action: { kind: 'none', reason: 'confirmando-compressao' } }
    }
    next.qpHighSince = null
  }

  const slackProven =
    sample.targetKbps !== null &&
    sample.targetKbps > 0 &&
    sample.kbps >= sample.targetKbps * 1.05 &&
    sample.availableKbps !== null &&
    sample.availableKbps >= sample.targetKbps * 1.5 &&
    sample.limiter === 'none'

  if (next.scale > 1) {
    const nativeBpp = estimatedNativeBpp(sample, next.scale)
    const fitsNative = nativeBpp === null || nativeBpp >= MIN_RESTORE_BPP
    const retryAllowed =
      next.lastFailedRestoreAt === 0 ||
      now - next.lastFailedRestoreAt >= FAILED_RESTORE_RETRY_MS
    const fitsEarly =
      keepsResolution &&
      knownQp &&
      sample.qp! <= limits.low + EARLY_RESTORE_QP_MARGIN &&
      nativeBpp !== null &&
      nativeBpp >= EARLY_RESTORE_BPP
    const canHoldNative = fitsNative || fitsEarly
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
        next.fpsCap = next.fpsCeiling
        next.lastFpsChangeAt = now
        return { state: next, action: { kind: 'scale', scale: 1, reason: 'folga' } }
      }
    } else {
      next.qpLowSince = null
    }
    return { state: next, action: { kind: 'none', reason: 'metade-da-resolucao' } }
  }

  if (
    comfortableQp &&
    next.fpsCap < next.fpsCeiling &&
    now - next.lastFpsChangeAt >= FPS_RECOVER_MS &&
    sample.limiter !== 'cpu'
  ) {
    const fps = clampFps(next.fpsCap + FPS_STEP, next.fpsCeiling)
    next.fpsCap = fps
    next.lastFpsChangeAt = now
    return { state: next, action: { kind: 'fps', maxFramerate: fps, reason: 'folga' } }
  }

  return { state: next, action: { kind: 'none', reason: 'ok' } }
}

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
    next.fpsCap = next.fpsCeiling
    next.lastFpsChangeAt = now
    next.qpHighSince = null
    return { state: next, action: { kind: 'recover', reason: 'alvo-travado' } }
  }
  return { state: next, action: { kind: 'none', reason: 'aguardando-recuperacao' } }
}
