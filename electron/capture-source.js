'use strict'

const SCREEN_CURSOR = true
const WINDOW_CURSOR = false

function parseSourceId(sourceId) {
  const id = String(sourceId || '')
  const windowMatch = /^window:(-?\d+):/.exec(id)
  if (windowMatch) {
    const hwnd = Number(windowMatch[1])
    if (!Number.isFinite(hwnd) || hwnd <= 0) return null
    return { kind: 'window', hwnd }
  }
  const screenMatch = /^screen:(-?\d+):/.exec(id)
  if (screenMatch) {
    const displayId = Number(screenMatch[1])
    if (!Number.isInteger(displayId) || displayId < 0) return null
    return { kind: 'screen', displayId }
  }
  return null
}

function nativeTarget(sourceId, displays = []) {
  const parsed = parseSourceId(sourceId)
  if (!parsed) return { error: 'fonte de captura não reconhecida' }
  if (parsed.kind === 'window') {
    return { options: { source: 'window', hwnd: parsed.hwnd, cursor: WINDOW_CURSOR } }
  }
  const display = Array.isArray(displays) ? displays[parsed.displayId] : null
  if (!display) return { error: `monitor ${parsed.displayId} não encontrado` }
  return {
    options: {
      source: 'monitor',
      monitor: String(display.label || ''),
      monitorIndex: parsed.displayId + 1,
      cursor: SCREEN_CURSOR,
    },
  }
}

function createDisplayMediaResponder(callback) {
  let answered = false
  return (value) => {
    if (answered) return false
    answered = true
    try {
      callback(value)
    } catch (err) {
      console.error('Falha ao responder ao pedido de captura:', err && err.message ? err.message : err)
    }
    return true
  }
}

module.exports = { parseSourceId, nativeTarget, createDisplayMediaResponder }
