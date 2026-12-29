'use strict'

const { contextBridge, ipcRenderer } = require('electron')

const NATIVE = String(process.env.SINAL_CAPTURE_NATIVE || '').trim().toLowerCase() !== 'off'

let currentRequest = 0
let currentSession = 0
let activeImports = []
let incoming = []
let pendingMeta = null
let timestampBase = null

if (NATIVE) {
  const { sharedTexture } = require('electron')

  function releaseImports(list) {
    for (const imported of list || []) {
      try {
        imported.release()
      } catch {
      }
    }
  }

  function stampedVideoFrame(imported, timestamp) {
    let stamped
    try {
      const transfer = imported.subtle.startTransferSharedTexture()
      stamped = sharedTexture.subtle.finishTransferSharedTexture({ ...transfer, timestamp })
      return stamped.getVideoFrame()
    } catch {
      return imported.getVideoFrame()
    } finally {
      if (stamped) releaseImports([stamped])
    }
  }

  function promoteBatch() {
    if (!pendingMeta || incoming.length < pendingMeta.slots) return
    const meta = pendingMeta
    const imports = incoming.splice(0, meta.slots)
    pendingMeta = null
    const previous = activeImports
    activeImports = imports
    currentSession = meta.session
    currentRequest = meta.request
    releaseImports(previous)
    ipcRenderer.send('native-capture:textures-ready', { session: meta.session, batch: meta.batch })
  }

  sharedTexture.setSharedTextureReceiver(async (data) => {
    const imported = data && data.importedSharedTexture
    if (!imported) return
    if (incoming.length >= 64) {
      releaseImports([imported])
      return
    }
    incoming.push(imported)
    promoteBatch()
  })

  ipcRenderer.on('native-capture:textures', (_event, meta) => {
    if (!meta || !Number.isInteger(meta.slots) || meta.slots <= 0) return
    if (pendingMeta) {
      releaseImports(incoming)
      incoming = []
    }
    pendingMeta = {
      session: Number(meta.session) || 0,
      request: Number(meta.request) || 0,
      batch: Number(meta.batch) || 0,
      slots: Number(meta.slots) || 0,
    }
    promoteBatch()
  })

  ipcRenderer.on('native-capture:frame', (_event, info) => {
    if (!info || !activeImports.length) return
    if (Number(info.session) !== currentSession) return
    const imported = activeImports[Number(info.slot)]
    if (!imported) return
    const timestamp = Number(info.timestamp) || 0
    if (timestampBase === null) timestampBase = timestamp
    let frame
    try {
      frame = stampedVideoFrame(imported, Math.max(0, Math.round(timestamp - timestampBase)))
    } catch {
      return
    }
    try {
      window.postMessage(
        {
          __sinalNative: true,
          kind: 'frame',
          requestId: currentRequest,
          session: currentSession,
          slot: Number(info.slot) || 0,
          timestamp,
          frame,
        },
        '*',
        [frame],
      )
    } catch {
      try {
        frame.close()
      } catch {
      }
    }
  })

  function clearNativeState() {
    releaseImports(activeImports)
    releaseImports(incoming)
    activeImports = []
    incoming = []
    pendingMeta = null
    currentSession = 0
    currentRequest = 0
    timestampBase = null
  }

  function terminate(kind, info) {
    const session = Number(info && info.session) || 0
    const requestId = Number(info && info.request) || 0
    if (currentSession === 0 || session === currentSession) clearNativeState()
    const reason = String((info && info.reason) || 'captura encerrada')
    window.postMessage({ __sinalNative: true, kind, requestId, session, reason }, '*')
  }

  ipcRenderer.on('native-capture:stopped', (_event, info) => terminate('stopped', info))

  ipcRenderer.on('native-capture:ended', (_event, info) => terminate('ended', info))
}

async function startNativeCapture(sourceId, requestId) {
  try {
    const result = await ipcRenderer.invoke(
      'native-capture:start',
      String(sourceId || ''),
      Number(requestId) || 0,
    )
    return result || { ok: false, reason: 'captura nativa falhou' }
  } catch (err) {
    return { ok: false, reason: err && err.message ? err.message : String(err) }
  }
}

const velopackApi = {
  getVersion: () => ipcRenderer.invoke('velopack:get-version'),
  checkForUpdates: () => ipcRenderer.invoke('velopack:check-for-update'),
  downloadUpdates: (updateInfo) => ipcRenderer.invoke('velopack:download-update', updateInfo),
  applyUpdates: (updateInfo) => ipcRenderer.invoke('velopack:apply-update', updateInfo),
}

const sinalApi = {
  isDesktop: true,
  listSources: () => ipcRenderer.invoke('capture:list'),
  selectSource: (id, audio, name) => ipcRenderer.invoke('capture:select', { id, audio, name }),
  clearSource: () => ipcRenderer.invoke('capture:clear'),
  lanInfo: () => ipcRenderer.invoke('app:lan'),
  getAutoStart: () => ipcRenderer.invoke('app:autostart'),
  setAutoStart: (on) => ipcRenderer.invoke('app:set-autostart', on),
  takePendingRoom: () => ipcRenderer.invoke('app:take-room'),
  onOpenRoom: (callback) => {
    const handler = (_event, code) => callback(code)
    ipcRenderer.on('app:open-room', handler)
    return () => ipcRenderer.removeListener('app:open-room', handler)
  },
  takePendingFriend: () => ipcRenderer.invoke('app:take-friend'),
  onAddFriend: (callback) => {
    const handler = (_event, code) => callback(code)
    ipcRenderer.on('app:add-friend', handler)
    return () => ipcRenderer.removeListener('app:add-friend', handler)
  },
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('window:toggle-maximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  setWindowFullscreen: (on) => ipcRenderer.invoke('window:fullscreen', on),
  onWindowState: (callback) => {
    const handler = (_event, state) => callback(state)
    ipcRenderer.on('window:state', handler)
    return () => ipcRenderer.removeListener('window:state', handler)
  },
  listAudioProcesses: () => ipcRenderer.invoke('audio:list'),
  resolveAudioForSource: (sourceId) => ipcRenderer.invoke('audio:resolve', sourceId),
  startAudioCapture: (pid) => ipcRenderer.invoke('audio:start', pid),
  stopAudioCapture: () => ipcRenderer.invoke('audio:stop'),
  onAudioData: (callback) => {
    const handler = (_event, data) => callback(data)
    ipcRenderer.on('audio:data', handler)
    return () => ipcRenderer.removeListener('audio:data', handler)
  },
  googleIdToken: () => ipcRenderer.invoke('auth:google'),
  devSignalingUrl: process.env.SINAL_DEV_SIGNALING_URL || '',
  readSession: () => ipcRenderer.invoke('auth:read'),
  saveSession: (token, user) => ipcRenderer.invoke('auth:save', token, user),
  clearSession: () => ipcRenderer.invoke('auth:clear'),
  onRefit: (callback) => {
    const handler = () => callback()
    ipcRenderer.on('capture:refit', handler)
    return () => ipcRenderer.removeListener('capture:refit', handler)
  },
}

if (NATIVE) {
  sinalApi.nativeCapture = true
  sinalApi.startNativeCapture = (sourceId, requestId) => startNativeCapture(sourceId, requestId)
  sinalApi.stopNativeCapture = () => ipcRenderer.invoke('native-capture:stop')
}

contextBridge.exposeInMainWorld('velopackApi', velopackApi)
contextBridge.exposeInMainWorld('sinal', sinalApi)
