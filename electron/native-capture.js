'use strict'

const { nativeTarget } = require('./capture-source')

const FIRST_FRAME_TIMEOUT_MS = 5000

function createNativeCapture(deps) {
  const {
    loadAddon,
    importTexture,
    sendTexture,
    findMonitorPoint = () => null,
    send = (webContents, channel, payload) => {
      if (webContents && !webContents.isDestroyed()) webContents.send(channel, payload)
    },
    log = () => {},
    firstFrameTimeoutMs = FIRST_FRAME_TIMEOUT_MS,
    poolSize = 3,
  } = deps

  let addon = null
  let addonLoaded = false
  let addonError = ''
  let nextSessionId = 1
  let nextBatchId = 1
  let session = null

  function ensureAddon() {
    if (addon) return ''
    if (!addonLoaded) {
      addonLoaded = true
      try {
        addon = loadAddon()
      } catch (err) {
        addonError = err && err.message ? err.message : String(err)
        addon = null
      }
    }
    return addon ? '' : addonError || 'módulo nativo indisponível'
  }

  function releaseImports(imports) {
    for (const imported of imports || []) {
      try {
        imported.release?.()
      } catch {
      }
    }
  }

  function clearTimer(current) {
    if (!current.timer) return
    clearTimeout(current.timer)
    current.timer = 0
  }

  function isCurrent(current, runId) {
    return Boolean(current && session === current && current.runId === runId)
  }

  function finishStart(current, result) {
    if (!current.resolveStart) return
    const resolve = current.resolveStart
    current.resolveStart = null
    resolve(result)
  }

  function stopAddon() {
    if (!addon) return null
    try {
      return addon.stopCapture()
    } catch {
      return null
    }
  }

  function cleanupSession(current) {
    clearTimer(current)
    current.runId += 1
    const stats = stopAddon()
    if (stats && (stats.errors > 0 || stats.repeated > 0)) {
      log('captura nativa parada com erros', { session: current.id, errors: stats.errors, busy: stats.busy, repeated: stats.repeated })
    }
    releaseImports(current.pendingBatch?.imports)
    releaseImports(current.activeBatch?.imports)
    current.pendingBatch = null
    current.activeBatch = null
    current.activeRustGeneration = null
    current.heldFrame = null
    current.armed = false
    return stats
  }

  function failSession(current, reason) {
    if (session !== current) return
    current.stopping = true
    cleanupSession(current)
    session = null
    finishStart(current, { ok: false, reason })
    send(current.webContents, 'native-capture:ended', { session: current.id, request: current.requestId, reason })
  }

  function armTimer(current, reason) {
    clearTimer(current)
    current.timer = setTimeout(() => {
      current.timer = 0
      if (session !== current) return
      failSession(current, reason)
    }, firstFrameTimeoutMs)
  }

  function handleTextures(current, runId, err, info) {
    if (!isCurrent(current, runId)) return
    if (err) {
      failSession(current, `falha ao receber texturas: ${err && err.message ? err.message : err}`)
      return
    }
    if (!info) return
    current.queue = current.queue
      .then(() => applyTextures(current, runId, info))
      .catch((error) => {
        if (isCurrent(current, runId)) {
          failSession(current, `falha ao importar texturas: ${error && error.message ? error.message : error}`)
        }
      })
  }

  async function applyTextures(current, runId, info) {
    if (!isCurrent(current, runId)) return
    const width = Number(info.width) || 0
    const height = Number(info.height) || 0
    const slots = Number(info.slots) || 0
    if (!(width > 0) || !(height > 0) || !(slots > 0)) {
      failSession(current, 'texturas inválidas da captura nativa')
      return
    }
    const handles = Buffer.from(info.handles)
    const imports = []
    for (let i = 0; i < slots; i += 1) {
      if (handles.length < (i + 1) * 8) {
        releaseImports(imports)
        failSession(current, 'lista de texturas incompleta')
        return
      }
      const ntHandle = Buffer.from(handles.subarray(i * 8, i * 8 + 8))
      try {
        const imported = importTexture({
          textureInfo: {
            codedSize: { width, height },
            visibleRect: { x: 0, y: 0, width, height },
            pixelFormat: 'bgra',
            colorSpace: { primaries: 'bt709', transfer: 'srgb', matrix: 'rgb', range: 'full' },
            timestamp: 0,
            handle: { ntHandle },
          },
          allReferencesReleased: () => {},
        })
        imports.push(imported)
      } catch (error) {
        releaseImports(imports)
        failSession(current, `falha ao importar textura: ${error && error.message ? error.message : error}`)
        return
      }
    }
    addon.releaseHandles(Number(info.generation) || 0)
    const batch = {
      batchId: nextBatchId,
      rustGeneration: Number(info.generation) || 0,
      imports,
      width,
      height,
      slots,
      cursor: String(info.cursor || ''),
    }
    nextBatchId += 1
    current.pendingBatch = batch
    if (!current.started) {
      armTimer(current, 'sem primeiro quadro em 5 s')
    } else {
      armTimer(current, 'sem novas texturas em 5 s')
    }
    send(current.webContents, 'native-capture:textures', {
      session: current.id,
      request: current.requestId,
      batch: batch.batchId,
      slots,
      width,
      height,
      cursor: batch.cursor,
    })
    for (const imported of imports) {
      if (!isCurrent(current, runId)) {
        releaseImports(imports)
        return
      }
      try {
        await sendTexture(current.webContents, imported)
      } catch (error) {
        if (isCurrent(current, runId)) {
          failSession(current, `falha ao enviar textura: ${error && error.message ? error.message : error}`)
        } else {
          releaseImports(imports)
        }
        return
      }
    }
    if (!isCurrent(current, runId)) releaseImports(imports)
  }

  function handleFrame(current, runId, err, frame) {
    if (!isCurrent(current, runId)) return
    if (err || !frame) return
    if (!current.armed || !current.activeBatch) return
    const generation = Number(frame.generation)
    if (generation > current.activeRustGeneration) {
      current.heldFrame = frame
      return
    }
    if (generation !== current.activeRustGeneration) return
    const slot = Number(frame.slot)
    if (!Number.isInteger(slot) || slot < 0 || slot >= current.activeBatch.slots) return
    send(current.webContents, 'native-capture:frame', {
      session: current.id,
      slot,
      timestamp: Number(frame.timestamp) || 0,
    })
  }

  function handleEnded(current, runId, err, message) {
    if (!isCurrent(current, runId)) return
    if (current.stopping) return
    const reason = String(message || (err && err.message) || 'captura encerrada')
    failSession(current, reason)
  }

  function createAddonCapture(current) {
    current.runId += 1
    const runId = current.runId
    current.armed = false
    current.activeRustGeneration = null
    current.heldFrame = null
    clearTimer(current)
    armTimer(current, current.started ? 'sem novas texturas em 5 s' : 'sem primeiro quadro em 5 s')
    try {
      addon.createCapture(
        { ...current.target, pool: poolSize },
        (err, frame) => handleFrame(current, runId, err, frame),
        (err, info) => handleTextures(current, runId, err, info),
        (err, message) => handleEnded(current, runId, err, message),
      )
    } catch (error) {
      failSession(current, `falha ao iniciar a captura: ${error && error.message ? error.message : error}`)
    }
  }

  function stop(notify = true) {
    if (!session) return true
    const current = session
    current.stopping = true
    cleanupSession(current)
    session = null
    finishStart(current, { ok: false, interrupted: true, reason: 'captura interrompida' })
    if (notify) send(current.webContents, 'native-capture:stopped', { session: current.id, request: current.requestId })
    return true
  }

  function start(webContents, sourceId, requestId) {
    stop(true)
    if (!webContents || webContents.isDestroyed()) {
      return Promise.resolve({ ok: false, reason: 'janela indisponível' })
    }
    const target = nativeTarget(sourceId, findMonitorPoint)
    if (target.error) {
      return Promise.resolve({ ok: false, reason: target.error })
    }
    const missing = ensureAddon()
    if (missing) {
      return Promise.resolve({ ok: false, reason: `módulo nativo indisponível: ${missing}` })
    }
    const current = {
      id: nextSessionId,
      requestId,
      runId: 0,
      webContents,
      sourceId: String(sourceId),
      target: target.options,
      pendingBatch: null,
      activeBatch: null,
      activeRustGeneration: null,
      heldFrame: null,
      armed: false,
      stopping: false,
      started: false,
      timer: 0,
      queue: Promise.resolve(),
      resolveStart: null,
    }
    nextSessionId += 1
    session = current
    const promise = new Promise((resolve) => {
      current.resolveStart = resolve
    })
    createAddonCapture(current)
    return promise
  }

  function confirmTextures(payload) {
    const current = session
    if (!current || !payload) return false
    if (Number(payload.session) !== current.id) return false
    const batch = current.pendingBatch
    if (!batch || Number(payload.batch) !== batch.batchId) return false
    clearTimer(current)
    const previous = current.activeBatch
    current.pendingBatch = null
    current.activeBatch = batch
    current.activeRustGeneration = batch.rustGeneration
    if (!current.armed) {
      current.armed = true
      try {
        addon.armCapture()
      } catch (error) {
        current.armed = false
        failSession(current, `falha ao ligar a captura: ${error && error.message ? error.message : error}`)
        return false
      }
    }
    if (previous) releaseImports(previous.imports)
    const held = current.heldFrame
    if (held && Number(held.generation) <= batch.rustGeneration) {
      current.heldFrame = null
      handleFrame(current, current.runId, null, held)
    }
    if (!current.started) {
      current.started = true
      finishStart(current, {
        ok: true,
        session: current.id,
        width: batch.width,
        height: batch.height,
        cursor: batch.cursor,
      })
    }
    return true
  }

  function onUnlock() {
    const current = session
    if (!current || current.stopping) return
    current.runId += 1
    stopAddon()
    releaseImports(current.pendingBatch?.imports)
    releaseImports(current.activeBatch?.imports)
    current.pendingBatch = null
    current.activeBatch = null
    current.activeRustGeneration = null
    current.armed = false
    log('captura nativa religando depois do bloqueio', { session: current.id })
    createAddonCapture(current)
  }

  function stopForWebContents(webContents) {
    if (session && session.webContents === webContents) stop(false)
  }

  return { start, stop, confirmTextures, onUnlock, stopForWebContents }
}

function isDocumentNavigation(isSameDocument, isMainFrame) {
  return Boolean(isMainFrame) && !isSameDocument
}

module.exports = { createNativeCapture, isDocumentNavigation }
