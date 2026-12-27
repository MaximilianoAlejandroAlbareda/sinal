'use strict'

const SCREEN_CURSOR = true
const WINDOW_CURSOR = true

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

function monitorPoint(displayId, displays, toScreenPoint) {
  const id = String(displayId || '')
  const display = id
    ? displays.find((item) => String(item.id) === id)
    : displays.length === 1
      ? displays[0]
      : null
  if (!display) return null
  const { x, y, width, height } = display.bounds
  const point = toScreenPoint({ x: Math.round(x + width / 2), y: Math.round(y + height / 2) })
  return { x: Math.round(point.x), y: Math.round(point.y) }
}

function nativeTarget(sourceId, findMonitorPoint = () => null) {
  const parsed = parseSourceId(sourceId)
  if (!parsed) return { error: 'fonte de captura não reconhecida' }
  if (parsed.kind === 'window') {
    return { options: { source: 'window', hwnd: parsed.hwnd, cursor: WINDOW_CURSOR } }
  }
  const point = findMonitorPoint(String(sourceId))
  if (!point) return { error: `monitor ${parsed.displayId} não encontrado` }
  return {
    options: { source: 'monitor', monitorX: point.x, monitorY: point.y, cursor: SCREEN_CURSOR },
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

module.exports = { parseSourceId, monitorPoint, nativeTarget, createDisplayMediaResponder }
