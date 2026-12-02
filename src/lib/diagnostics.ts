// Diagnóstico do app: um histórico curto de eventos, métricas de captura e um
// relatório copiável. A ideia é que qualquer problema de transmissão ("a tela ficou
// preta", "o áudio sumiu") chegue com contexto: o que foi capturado, quais tracks
// abriram, o que o encoder produziu e onde o fluxo parou.
//
// Nada disso sai do computador: o histórico vive na memória (some ao fechar) e o
// relatório só é montado quando o usuário pede para copiar no painel de depuração.

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export type LogEvent = {
  id: number
  at: number
  level: LogLevel
  scope: string
  message: string
  data?: Record<string, unknown>
}

type MetricSample = {
  value: number
  at: number
  min: number
  max: number
  count: number
}

// Curto de propósito: o painel mostra os últimos eventos e o histórico não pode
// crescer sem limite em uma sessão de horas.
const MAX_EVENTS = 400

let nextEventId = 1
// A identidade do array só muda quando entra evento: é o snapshot que o painel lê
// com useSyncExternalStore.
let events: readonly LogEvent[] = []
const listeners = new Set<() => void>()
let metrics: Record<string, MetricSample> = {}

function emit() {
  for (const listener of listeners) listener()
}

function writeConsole(level: LogLevel, scope: string, message: string, data?: Record<string, unknown>) {
  const line = `[sinal:${scope}] ${message}`
  if (level === 'error') console.error(line, data ?? '')
  else if (level === 'warn') console.warn(line, data ?? '')
  else console.debug(line, data ?? '')
}

export function logEvent(level: LogLevel, scope: string, message: string, data?: Record<string, unknown>) {
  const event: LogEvent = { id: nextEventId, at: Date.now(), level, scope, message, data }
  nextEventId += 1
  events = events.length >= MAX_EVENTS ? [...events.slice(1 - MAX_EVENTS), event] : [...events, event]
  writeConsole(level, scope, message, data)
  emit()
}

export const debugLog = (scope: string, message: string, data?: Record<string, unknown>) =>
  logEvent('debug', scope, message, data)
export const infoLog = (scope: string, message: string, data?: Record<string, unknown>) =>
  logEvent('info', scope, message, data)
export const warnLog = (scope: string, message: string, data?: Record<string, unknown>) =>
  logEvent('warn', scope, message, data)
export const errorLog = (scope: string, message: string, data?: Record<string, unknown>) =>
  logEvent('error', scope, message, data)

/** Normaliza erro de qualquer origem para algo que o log/report aceite. */
export function describeError(error: unknown): { name: string; message: string } {
  if (error instanceof Error) return { name: error.name, message: error.message }
  if (error && typeof error === 'object' && 'message' in error) {
    const record = error as { name?: unknown; message?: unknown }
    return { name: String(record.name ?? 'Error'), message: String(record.message ?? error) }
  }
  return { name: 'Error', message: String(error) }
}

/** Métrica instantânea: guarda o último valor e o pior caso desde o início. */
export function recordMetric(name: string, value: number) {
  if (!Number.isFinite(value)) return
  const previous = metrics[name]
  metrics = {
    ...metrics,
    [name]: previous
      ? {
          value,
          at: Date.now(),
          min: Math.min(previous.min, value),
          max: Math.max(previous.max, value),
          count: previous.count + 1,
        }
      : { value, at: Date.now(), min: value, max: value, count: 1 },
  }
}

/** Contador monotônico (reconexões, recapturas, falhas). */
export function incrementMetric(name: string, by = 1) {
  const previous = metrics[name]
  recordMetric(name, (previous?.value ?? 0) + by)
}

export function readMetrics(): Readonly<Record<string, MetricSample>> {
  return metrics
}

export function subscribeDiagnostics(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getLogSnapshot(): readonly LogEvent[] {
  return events
}

export function clearDiagnostics() {
  events = []
  metrics = {}
  emit()
}

/**
 * Relatório em JSON para mandar junto com o relato do problema. `extra` é o estado
 * ao vivo que só quem chamou conhece (tracks, estatísticas do RTC, sala).
 */
export function buildDiagnosticReport(extra: Record<string, unknown> = {}): string {
  const inBrowser = typeof navigator !== 'undefined' && typeof location !== 'undefined'
  return JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      environment: inBrowser
        ? {
            userAgent: navigator.userAgent,
            platform: navigator.platform,
            language: navigator.language,
            origin: location.origin,
          }
        : { platform: 'desconhecida' },
      metrics,
      events: events.slice(-200),
      ...extra,
    },
    null,
    2,
  )
}
