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
  /** Início com o sistema: o mesmo ajuste do menu da bandeja. */
  getAutoStart: () => ipcRenderer.invoke('app:autostart'),
  setAutoStart: (on) => ipcRenderer.invoke('app:set-autostart', on),
  /** Sala de um link sinal:// que chegou antes de a página carregar (uma vez só). */
  takePendingRoom: () => ipcRenderer.invoke('app:take-room'),
  onOpenRoom: (callback) => {
    const handler = (_event, code) => callback(code)
    ipcRenderer.on('app:open-room', handler)
    return () => ipcRenderer.removeListener('app:open-room', handler)
  },
  /** Convite de amigo sinal://amigo/CODE que chegou antes de a página carregar. */
  takePendingFriend: () => ipcRenderer.invoke('app:take-friend'),
  /** Link sinal://amigo/CODE aberto com o app já em execução. */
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
  /** Login com Google: abre o navegador e devolve o ID token (ou o erro). */
  googleIdToken: () => ipcRenderer.invoke('auth:google'),
  /**
   * Endereço do servidor de contas de teste (scripts/dev-contas.mjs). Só vem
   * preenchido quando a variável é definida ao abrir o app pelo Electron fora do
   * pacote; o app instalado nunca a recebe.
   */
  devSignalingUrl: process.env.SINAL_DEV_SIGNALING_URL || '',
  /** Sessão opaca guardada no disco (DPAPI); null quando não há. */
  readSession: () => ipcRenderer.invoke('auth:read'),
  saveSession: (token, user) => ipcRenderer.invoke('auth:save', token, user),
  clearSession: () => ipcRenderer.invoke('auth:clear'),
  onRefit: (callback) => {
    const handler = () => callback()
    ipcRenderer.on('capture:refit', handler)
    return () => ipcRenderer.removeListener('capture:refit', handler)
  },
})
