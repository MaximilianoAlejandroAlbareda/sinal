'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('velopackApi', {
  getVersion: () => ipcRenderer.invoke('velopack:get-version'),
  checkForUpdates: () => ipcRenderer.invoke('velopack:check-for-update'),
  downloadUpdates: (updateInfo) => ipcRenderer.invoke('velopack:download-update', updateInfo),
  applyUpdates: (updateInfo) => ipcRenderer.invoke('velopack:apply-update', updateInfo),
})

contextBridge.exposeInMainWorld('sinal', {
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
})
