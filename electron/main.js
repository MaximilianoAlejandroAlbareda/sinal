'use strict'

const { execFileSync } = require('node:child_process')
const { VelopackApp, UpdateManager, HttpSource } = require('velopack')
const { app, BrowserWindow, Menu, Tray, dialog, desktopCapturer, ipcMain, nativeImage, powerMonitor, safeStorage, screen, session, sharedTexture } = require('electron')

const NATIVE_CAPTURE = String(process.env.SINAL_CAPTURE_NATIVE || '').trim().toLowerCase() !== 'off'

app.commandLine.appendSwitch('disable-features', 'AllowWgcScreenCapturer')
app.commandLine.appendSwitch('force-fieldtrials', 'WebRTC-Bwe-ProbingConfiguration/alr_interval:30s/')
if (NATIVE_CAPTURE) app.commandLine.appendSwitch('enable-blink-features', 'VideoTrackGenerator,VideoTrackGeneratorInWindow')

const PROTOCOL = 'sinal'
const PROTOCOL_KEY = `HKCU\\Software\\Classes\\${PROTOCOL}`
const PROTOCOL_COMMAND_KEY = `${PROTOCOL_KEY}\\shell\\open\\command`

function registerProtocolAtInstall() {
  const command = `"${process.execPath}" "%1"`
  try {
    execFileSync('reg', ['add', PROTOCOL_KEY, '/v', 'URL Protocol', '/d', '', '/f'], { stdio: 'ignore' })
    execFileSync('reg', ['add', PROTOCOL_COMMAND_KEY, '/ve', '/d', command, '/f'], { stdio: 'ignore' })
  } catch (err) {
    console.warn(`Não foi possível registrar o link ${PROTOCOL}:// na instalação:`, err.message)
  }
}

function unregisterProtocolAtUninstall() {
  try {
    execFileSync('reg', ['delete', PROTOCOL_KEY, '/f'], { stdio: 'ignore' })
  } catch (err) {
    if (!/not find|não.*encontrad/i.test(String(err.message || ''))) {
      console.warn(`Não foi possível remover o link ${PROTOCOL}://:`, err.message)
    }
  }
}

VelopackApp.build()
  .onAfterInstallFastCallback(registerProtocolAtInstall)
  .onBeforeUninstallFastCallback(unregisterProtocolAtUninstall)
  .run()

const UPDATE_SOURCE = new HttpSource(
  'https://github.com/MaximilianoAlejandroAlbareda/sinal/releases/latest/download',
)

const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')
app.setAppUserModelId('com.sinal.desktop')
const { startServer } = require('../server/signaling')
const { signIn: googleSignIn } = require('./google-auth')
const { appLinkFromArgv, friendCodeFromLink, roomCodeFromLink } = require('./deep-link')
const { resolveSourceAudio, warmWindowMap } = require('./window-pids')
const { createNativeCapture, isDocumentNavigation } = require('./native-capture')
const { createDisplayMediaResponder, monitorPoint } = require('./capture-source')

let nativeCapture = null
const sourceDisplayIds = new Map()

function nativeAddonPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'sinal_capture_native.node')
    : path.join(__dirname, '..', 'build', 'native', 'sinal_capture_native.node')
}

const DEV_ACCOUNT = app.isPackaged ? '' : String(process.env.SINAL_DEV_ACCOUNT || '').trim().toLowerCase()
if (DEV_ACCOUNT) {
  app.setPath('userData', path.join(app.getPath('userData'), `dev-${DEV_ACCOUNT}`))
}

const requestedPort = Number(process.env.PORT)
const PORT = Number.isInteger(requestedPort) && requestedPort > 0 ? requestedPort : 8787
const HOST = '0.0.0.0'
const LOCAL = '127.0.0.1'
let activePort = PORT

let mainWindow = null
let tray = null
let quitting = false
const linkOnBoot = appLinkFromArgv(process.argv)
let pendingRoomCode = linkOnBoot?.kind === 'room' ? linkOnBoot.code : null
let pendingFriendCode = linkOnBoot?.kind === 'friend' ? linkOnBoot.code : null

const SESSION_FILE = 'session.json'
const sessionPath = () => path.join(app.getPath('userData'), SESSION_FILE)

function readSession() {
  try {
    const raw = fs.readFileSync(sessionPath(), 'utf8')
    if (raw.startsWith('dpapi:')) return JSON.parse(safeStorage.decryptString(Buffer.from(raw.slice(6), 'base64')))
    if (raw.startsWith('plain:')) return JSON.parse(Buffer.from(raw.slice(6), 'base64').toString('utf8'))
    return null
  } catch {
    return null
  }
}

function saveSession(token, user) {
  if (typeof token !== 'string' || !token || !user || typeof user !== 'object') return false
  try {
    const json = JSON.stringify({ token, user })
    const raw = safeStorage.isEncryptionAvailable()
      ? `dpapi:${safeStorage.encryptString(json).toString('base64')}`
      : `plain:${Buffer.from(json, 'utf8').toString('base64')}`
    fs.writeFileSync(sessionPath(), raw)
    return true
  } catch (err) {
    console.error('Falha ao guardar a sessão:', err.message)
    return false
  }
}

function clearSession() {
  try {
    fs.rmSync(sessionPath(), { force: true })
    return true
  } catch {
    return false
  }
}

function lanAddresses() {
  const found = []
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family !== 'IPv4' || entry.internal) continue
      found.push(entry.address)
    }
  }
  return found
}

const LOOPBACK_AUDIO_MODE = process.env.SINAL_LOOPBACK === 'padrao' ? 'loopback' : 'loopbackWithoutChrome'

let audioCapture = null
let audioCaptureTried = false
let audioDataBound = false

function getAudioCapture() {
  if (audioCaptureTried) return audioCapture
  audioCaptureTried = true
  try {
    audioCapture = require('process-audio-capture').audioCapture
  } catch (err) {
    console.error('Captura de áudio por aplicativo indisponível:', err.message)
    audioCapture = null
  }
  return audioCapture
}

function broadcastAudioData(data) {
  if (!data?.buffer) return
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    win.webContents.send('audio:data', {
      buffer: data.buffer,
      channels: Number(data.channels) || 1,
      sampleRate: Number(data.sampleRate) || 48000,
    })
  }
}

function bindAudioData(capture) {
  if (audioDataBound) return
  audioDataBound = true
  capture.on('audio-data', broadcastAudioData)
}

let pendingCapture = null

function resolveChoice(sources, choice) {
  if (!choice) return null
  const byId = sources.find((item) => item.id === choice.id)
  if (byId) return byId
  if (!choice.name) return null
  const kind = String(choice.id).startsWith('screen:') ? 'screen:' : 'window:'
  return sources.find((item) => item.name === choice.name && item.id.startsWith(kind)) ?? null
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 880,
    minHeight: 600,
    frame: false,
    backgroundColor: '#000000',
    title: 'Sinal',
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  })

  win.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    win.hide()
  })

  win.webContents.on('render-process-gone', () => nativeCapture?.stop(false))
  win.webContents.on('did-start-navigation', (_event, _url, isSameDocument, isMainFrame) => {
    if (isDocumentNavigation(isSameDocument, isMainFrame)) nativeCapture?.stop(false)
  })


  const devUrl = process.env.SINAL_DEV_URL
  win.loadURL(devUrl || `http://${LOCAL}:${activePort}/`)
  mainWindow = win
  return win
}

function registerProtocol() {
  if (!app.isPackaged) return
  if (!app.setAsDefaultProtocolClient(PROTOCOL)) {
    console.warn(`Não foi possível registrar o link ${PROTOCOL}://`)
  }
}

function openRoomFromLink(code) {
  if (!code) return
  pendingRoomCode = code
  showWindow()
  if (!app.isReady() || !mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.webContents.isLoading()) return
  mainWindow.webContents.send('app:open-room', code)
  pendingRoomCode = null
}

function openFriendFromLink(code) {
  if (!code) return
  pendingFriendCode = code
  showWindow()
  if (!app.isReady() || !mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.webContents.isLoading()) return
  mainWindow.webContents.send('app:add-friend', code)
  pendingFriendCode = null
}

function showWindow() {
  if (!app.isReady()) return
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function loginItem(openAtLogin) {
  const settings = { openAtLogin }
  if (!app.isPackaged) {
    settings.path = process.execPath
    settings.args = [app.getAppPath()]
  }
  return settings
}

function autoStartEnabled() {
  const current = app.isPackaged
    ? app.getLoginItemSettings()
    : app.getLoginItemSettings({ path: process.execPath, args: [app.getAppPath()] })
  return Boolean(current.openAtLogin)
}

let refreshTrayMenu = () => {}

function buildTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, '..', 'build', 'icon.ico'))
  tray = new Tray(icon)
  tray.setToolTip('Sinal')

  const refresh = () => {
    if (!tray || tray.isDestroyed()) return
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Abrir o Sinal', click: () => showWindow() },
        { type: 'separator' },
        {
          label: 'Iniciar com o sistema',
          type: 'checkbox',
          checked: autoStartEnabled(),
          click: (item) => {
            app.setLoginItemSettings(loginItem(item.checked))
            refresh()
          },
        },
        { type: 'separator' },
        { label: 'Sair', click: () => app.quit() },
      ]),
    )
  }

  refreshTrayMenu = refresh
  refresh()
  tray.on('click', () => showWindow())
  tray.on('double-click', () => showWindow())
}

async function listenOnFreePort() {
  for (let offset = 0; offset < 10; offset += 1) {
    const port = PORT + offset
    try {
      await startServer({ port, host: HOST })
      return port
    } catch (err) {
      if (err.code !== 'EADDRINUSE') throw err
      console.warn(`Porta ${port} em uso — tentando a ${port + 1}.`)
    }
  }
  throw new Error(`nenhuma porta livre entre ${PORT} e ${PORT + 9}`)
}

const hasSingleInstance = DEV_ACCOUNT !== '' || app.requestSingleInstanceLock()
if (!hasSingleInstance) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    const link = appLinkFromArgv(argv)
    if (link?.kind === 'room') openRoomFromLink(link.code)
    else if (link?.kind === 'friend') openFriendFromLink(link.code)
    else showWindow()
  })

  app.on('open-url', (event, url) => {
    event.preventDefault()
    const friend = friendCodeFromLink(url)
    if (friend) openFriendFromLink(friend)
    else openRoomFromLink(roomCodeFromLink(url))
  })
}

app.on('before-quit', () => {
  quitting = true
  nativeCapture?.stop(false)
})

app.whenReady().then(async () => {
  if (!hasSingleInstance) return

  registerProtocol()

  const indexFile = path.join(__dirname, '..', 'dist', 'index.html')
  if (!fs.existsSync(indexFile)) {
    dialog.showErrorBox(
      'Interface não compilada',
      'Rode "bun run build" (ou "bun run app") para compilar a interface antes de abrir o app.',
    )
    app.quit()
    return
  }

  try {
    activePort = await listenOnFreePort()
  } catch (err) {
    dialog.showErrorBox('Falha ao abrir a sala', `Não foi possível abrir a porta: ${err.message}`)
    app.quit()
    return
  }

  for (const address of lanAddresses()) console.log(`Sala acessível na rede em http://${address}:${activePort}/`)

  ipcMain.handle('audio:list', () => {
    const capture = getAudioCapture()
    if (!capture) return []
    try {
      const list = capture.getProcessList() || []
      return list
        .map((item) => ({ pid: item.pid, name: String(item.name || item.description || '').trim() }))
        .filter((item) => item.name.length > 0)
    } catch (err) {
      console.error('Falha ao listar aplicativos com áudio:', err.message)
      return []
    }
  })

  ipcMain.handle('audio:resolve', async (_event, sourceId) => {
    const capture = getAudioCapture()
    if (!capture) return null
    try {
      const resolved = await resolveSourceAudio(String(sourceId || ''), capture.getProcessList() || [])
      if (!resolved || resolved.pid === process.pid) return null
      return resolved
    } catch (err) {
      console.error('Falha ao identificar o áudio da janela:', err.message)
      return null
    }
  })

  ipcMain.handle('audio:start', (_event, pid) => {
    const capture = getAudioCapture()
    if (!capture) return false
    try {
      bindAudioData(capture)
      if (capture.isCapturing) capture.stopCapture()
      return Boolean(capture.startCapture(Number(pid)))
    } catch (err) {
      console.error('Falha ao capturar o áudio do aplicativo:', err.message)
      return false
    }
  })

  ipcMain.handle('audio:stop', () => {
    const capture = getAudioCapture()
    if (!capture) return false
    try {
      return Boolean(capture.stopCapture())
    } catch {
      return false
    }
  })

  session.defaultSession.setDisplayMediaRequestHandler(
    async (request, callback) => {
      const choice = pendingCapture
      pendingCapture = null
      const respond = createDisplayMediaResponder(callback)
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] })
        const source = resolveChoice(sources, choice)
        if (!source) {
          console.error('A fonte escolhida não está mais na lista de capturas:', choice)
          respond({})
          return
        }
        if (choice?.audio) respond({ video: source, audio: LOOPBACK_AUDIO_MODE })
        else respond({ video: source })
      } catch (err) {
        console.error('Falha ao capturar a tela:', err)
        respond({})
      }
    },
    { useSystemPicker: false },
  )

  const isAppOrigin = (url) => {
    try {
      const parsed = new URL(url)
      if (parsed.protocol === 'file:') return true
      return parsed.hostname === LOCAL || parsed.hostname === 'localhost'
    } catch {
      return false
    }
  }
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (permission !== 'media') {
      callback(true)
      return
    }
    callback(isAppOrigin(details?.requestingUrl || webContents.getURL()))
  })
  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    if (permission === 'media') return isAppOrigin(requestingOrigin)
    return true
  })

  ipcMain.handle('capture:list', async () => {
    warmWindowMap()
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 180 },
      fetchWindowIcons: false,
    })
    for (const source of sources) {
      if (source.id.startsWith('screen:')) sourceDisplayIds.set(source.id, source.display_id)
    }
    return sources
      .filter((source) => source.name)
      .map((source) => ({
        id: source.id,
        name: source.name,
        thumbnail: source.thumbnail?.isEmpty() ? '' : source.thumbnail.toDataURL(),
      }))
  })

  ipcMain.handle('capture:select', (_event, payload) => {
    const id = String(payload?.id || '')
    pendingCapture = { id, name: String(payload?.name || ''), audio: Boolean(payload?.audio) }
  })

  ipcMain.handle('capture:clear', () => {
    pendingCapture = null
  })

  if (NATIVE_CAPTURE) {
    nativeCapture = createNativeCapture({
      loadAddon: () => require(nativeAddonPath()),
      importTexture: (options) => sharedTexture.importSharedTexture(options),
      sendTexture: async (webContents, imported) => {
        await sharedTexture.sendSharedTexture({
          frame: webContents.mainFrame,
          importedSharedTexture: imported,
        })
      },
      findMonitorPoint: (sourceId) =>
        monitorPoint(sourceDisplayIds.get(sourceId), screen.getAllDisplays(), (point) =>
          screen.dipToScreenPoint(point),
        ),
      send: (webContents, channel, payload) => {
        if (webContents && !webContents.isDestroyed()) webContents.send(channel, payload)
      },
      log: (message, data) => console.warn(`[sinal:capture] ${message}`, data ?? ''),
    })
    ipcMain.handle('native-capture:start', (event, sourceId, requestId) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win || win.isDestroyed()) return { ok: false, reason: 'janela indisponível' }
      return nativeCapture.start(win.webContents, String(sourceId || ''), Number(requestId) || 0)
    })
    ipcMain.on('native-capture:textures-ready', (_event, payload) => {
      nativeCapture.confirmTextures(payload)
    })
    ipcMain.handle('native-capture:stop', () => nativeCapture.stop(true))
    powerMonitor.on('unlock-screen', () => nativeCapture.onUnlock())
  }

  ipcMain.handle('app:lan', () => ({ port: activePort, addresses: lanAddresses() }))

  ipcMain.handle('app:autostart', () => autoStartEnabled())
  ipcMain.handle('app:set-autostart', (_event, on) => {
    app.setLoginItemSettings(loginItem(Boolean(on)))
    refreshTrayMenu()
    return autoStartEnabled()
  })

  ipcMain.handle('app:take-room', () => {
    const code = pendingRoomCode
    pendingRoomCode = null
    return code
  })

  ipcMain.handle('app:take-friend', () => {
    const code = pendingFriendCode
    pendingFriendCode = null
    return code
  })

  ipcMain.handle('auth:google', async () => {
    if (DEV_ACCOUNT) return { ok: true, idToken: `dev:${DEV_ACCOUNT}` }
    try {
      return { ok: true, idToken: (await googleSignIn()).idToken }
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) }
    }
  })
  ipcMain.handle('auth:read', () => readSession())
  ipcMain.handle('auth:save', (_event, token, user) => saveSession(token, user))
  ipcMain.handle('auth:clear', () => clearSession())

  const windowOf = (event) => BrowserWindow.fromWebContents(event.sender)
  ipcMain.handle('window:minimize', (event) => windowOf(event)?.minimize())
  ipcMain.handle('window:toggle-maximize', (event) => {
    const win = windowOf(event)
    if (!win) return false
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
    return win.isMaximized()
  })
  ipcMain.handle('window:close', (event) => windowOf(event)?.close())
  ipcMain.handle('window:fullscreen', (event, on) => {
    const win = windowOf(event)
    if (!win) return
    const target = Boolean(on)
    if (win.isFullScreen() === target) return
    win.setFullScreen(target)
  })

  ipcMain.handle('velopack:get-version', () => {
    try {
      return new UpdateManager(UPDATE_SOURCE).getCurrentVersion()
    } catch (err) {
      return `Não instalado (${err && err.message ? err.message : err})`
    }
  })
  ipcMain.handle('velopack:check-for-update', async () => {
    try {
      const manager = new UpdateManager(UPDATE_SOURCE)
      return { ok: true, update: await manager.checkForUpdatesAsync() }
    } catch (err) {
      const message = err && err.message ? err.message : String(err)
      console.error('Falha ao checar atualizações:', message)
      return { ok: false, error: message }
    }
  })
  ipcMain.handle('velopack:download-update', async (_event, updateInfo) => {
    try {
      const manager = new UpdateManager(UPDATE_SOURCE)
      await manager.downloadUpdateAsync(updateInfo)
      return true
    } catch (err) {
      console.error('Falha ao baixar atualização:', err && err.message ? err.message : err)
      return false
    }
  })
  ipcMain.handle('velopack:apply-update', async (_event, updateInfo) => {
    try {
      const manager = new UpdateManager(UPDATE_SOURCE)
      manager.waitExitThenApplyUpdate(updateInfo)
      app.quit()
      return true
    } catch (err) {
      console.error('Falha ao aplicar atualização:', err && err.message ? err.message : err)
      return false
    }
  })

  Menu.setApplicationMenu(null)
  createWindow()
  buildTray()
  const sendWindowState = () => {
    if (mainWindow.isDestroyed()) return
    mainWindow.webContents.send('window:state', { maximized: mainWindow.isMaximized(), fullscreen: mainWindow.isFullScreen() })
  }
  mainWindow.on('maximize', sendWindowState)
  mainWindow.on('unmaximize', sendWindowState)
  mainWindow.on('enter-full-screen', sendWindowState)
  mainWindow.on('leave-full-screen', sendWindowState)

  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow()
    else showWindow()
  })
})

app.on('window-all-closed', () => {
  if (quitting) app.quit()
})
