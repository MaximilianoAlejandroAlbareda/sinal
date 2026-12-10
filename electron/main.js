'use strict'

const { execFileSync } = require('node:child_process')
const { VelopackApp, UpdateManager, HttpSource } = require('velopack')
const { app, BrowserWindow, Menu, Tray, dialog, desktopCapturer, ipcMain, nativeImage, safeStorage, session } = require('electron')

// Esquema do link do app (sinal://sala/ABCD). É o que o Windows entrega na linha de
// comando quando alguém clica no convite com o Sinal instalado.
const PROTOCOL = 'sinal'
// Chave do protocolo no registro do usuário: a instalação é por usuário, sem admin.
// O comando que o Windows executa fica em shell\open\command; o valor padrão da raiz
// é a descrição da classe, não o comando.
const PROTOCOL_KEY = `HKCU\\Software\\Classes\\${PROTOCOL}`
const PROTOCOL_COMMAND_KEY = `${PROTOCOL_KEY}\\shell\\open\\command`

/**
 * Registra o sinal:// já na instalação, para quem instala e clica num convite antes de
 * abrir o app uma vez cair na sala. O hook do Velopack roda antes de qualquer janela
 * existir (e o processo é encerrado logo depois), então a API do Electron não serve
 * aqui: ela só registra com o app pronto, e chamá-la neste ponto travava o instalador.
 * A escrita é a mesma que ela faria, com o executável da versão recém-instalada.
 */
function registerProtocolAtInstall() {
  const command = `"${process.execPath}" "%1"`
  try {
    execFileSync('reg', ['add', PROTOCOL_KEY, '/v', 'URL Protocol', '/d', '', '/f'], { stdio: 'ignore' })
    execFileSync('reg', ['add', PROTOCOL_COMMAND_KEY, '/ve', '/d', command, '/f'], { stdio: 'ignore' })
  } catch (err) {
    console.warn(`Não foi possível registrar o link ${PROTOCOL}:// na instalação:`, err.message)
  }
}

/**
 * Tira o sinal:// do registro na desinstalação. Sem isso a chave fica órfã logo depois
 * de a pasta da versão ser apagada, e o Windows passa a abrir um executável que não
 * existe mais — em vez de avisar que o app não está instalado. Mesmo hook síncrono da
 * instalação, pelo mesmo motivo: roda antes de o app ficar pronto.
 */
function unregisterProtocolAtUninstall() {
  try {
    execFileSync('reg', ['delete', PROTOCOL_KEY, '/f'], { stdio: 'ignore' })
  } catch (err) {
    // Chave já ausente (ou nunca criada): a desinstalação segue.
    if (!/not find|não.*encontrad/i.test(String(err.message || ''))) {
      console.warn(`Não foi possível remover o link ${PROTOCOL}://:`, err.message)
    }
  }
}

// Velopack precisa rodar primeiro: pode reiniciar o processo para aplicar
// atualizações ou executar hooks de instalação/desinstalação.
VelopackApp.build()
  .onAfterInstallFastCallback(registerProtocolAtInstall)
  .onBeforeUninstallFastCallback(unregisterProtocolAtUninstall)
  .run()

// O feed aponta para o download do último release, e não para a lista de releases da
// API do GitHub. Ela já ficou fora de sincronia uma vez (a 0.6.3 existia, mas não
// aparecia na listagem, e o app não oferecia a atualização) e o acesso anônimo é
// limitado a 60 consultas por hora por IP — um número fácil de esgotar com o app
// aberto o dia todo, o que some com o aviso de versão nova silenciosamente. Este
// endereço é servido pela CDN de assets e entrega o mesmo releases.win.json do
// release mais recente, então a checagem não depende da listagem nem tem esse teto.
const UPDATE_SOURCE = new HttpSource(
  'https://github.com/MaximilianoAlejandroAlbareda/sinal/releases/latest/download',
)

const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')
// Sem o AppUserModelID os avisos e o agrupamento na barra de tarefas usam o nome do
// electron.exe em vez do app; tem que ser o mesmo appId do empacotador.
app.setAppUserModelId('com.sinal.desktop')
// Ícone da marca (as mesmas barras de sinal do app), usado pela janela e pelo
// empacotador. Gerado por scripts/make-icon.mjs.
const { startServer } = require('../server/signaling')
const { signIn: googleSignIn } = require('./google-auth')
const { appLinkFromArgv, friendCodeFromLink, roomCodeFromLink } = require('./deep-link')
const { resolveSourceAudio, warmWindowMap } = require('./window-pids')

// Conta de teste do desenvolvimento: o app abre já "logado" nela (SINAL_DEV_ACCOUNT=ana)
// e fala com o servidor de scripts/dev-contas.mjs, que aceita o token dev:ana no lugar
// do Google. Só vale rodando pelo Electron fora do pacote: o app instalado ignora.
const DEV_ACCOUNT = app.isPackaged ? '' : String(process.env.SINAL_DEV_ACCOUNT || '').trim().toLowerCase()
if (DEV_ACCOUNT) {
  // Perfil por conta: duas janelas de teste precisam de sessões separadas (e do
  // próprio cadeado de instância única, senão a segunda se encerra na abertura).
  app.setPath('userData', path.join(app.getPath('userData'), `dev-${DEV_ACCOUNT}`))
}

const requestedPort = Number(process.env.PORT)
const PORT = Number.isInteger(requestedPort) && requestedPort > 0 ? requestedPort : 8787
// O servidor escuta em todas as interfaces para que o link da sala funcione na rede
// local; a janela do app continua abrindo pelo loopback.
const HOST = '0.0.0.0'
const LOCAL = '127.0.0.1'
// Preenchida no boot: se a porta padrão estiver ocupada por outra instância, a janela
// sobe em outra porta em vez de carregar a página daquela instância.
let activePort = PORT

// Janela única do app. Com a bandeja ela pode ficar escondida sem ser destruída, e o
// "Sair" da bandeja é o único caminho que realmente encerra o processo.
let mainWindow = null
let tray = null
let quitting = false
// Sala pedida por um link que chegou antes de o renderer poder receber (abertura pelo
// link, com a página ainda carregando). Fica guardada até o React pedir em app:take-room.
// O convite de amigo segue o mesmo caminho, em app:take-friend.
const linkOnBoot = appLinkFromArgv(process.argv)
let pendingRoomCode = linkOnBoot?.kind === 'room' ? linkOnBoot.code : null
let pendingFriendCode = linkOnBoot?.kind === 'friend' ? linkOnBoot.code : null

// Sessão da conta no disco (userData), criptografada pelo DPAPI via safeStorage:
// o token dá acesso à conta e não pode ficar em texto no perfil do Windows. Sem o
// DPAPI (raro) o arquivo fica em base64, com um prefixo que sabe lê-lo de volta.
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

/** IPv4 desta máquina na rede local, usado no link que os convidados abrem. */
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

// O loopback clássico ("loopback") captura apenas o dispositivo de saída padrão do
// Windows. Com uma saída virtual (SteelSeries Sonar, Voicemod, NVIDIA) selecionada, a
// captura sai muda e a saída precisa ser trocada na mão para transmitir. O modo por
// processo ("loopbackWithoutChrome", Chromium 138+) captura o áudio dos outros apps
// independente de onde ele está saindo, e deixa de fora o som do próprio app — que era
// justamente o que voltava como retorno, porque o preview local era recapturado.
const LOOPBACK_AUDIO_MODE = process.env.SINAL_LOOPBACK === 'padrao' ? 'loopback' : 'loopbackWithoutChrome'

// Áudio de um aplicativo só (WASAPI process loopback, a mesma técnica que o Discord
// e o OBS usam): captura o processo escolhido e seus filhos, sem o resto do PC. É o
// que evita o espectador ouvir a call do Discord junto com o vídeo compartilhado.
// O addon é carregado tarde e de forma tolerante: se ele não carregar, o app segue
// com o áudio de sistema do getDisplayMedia.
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

/**
 * Reencontra na lista atual a fonte que a pessoa escolheu no seletor do app.
 *
 * O id do desktopCapturer é "window:<hwnd>:0": quando o jogo recria a janela
 * (alternar entre janelas, trocar o modo de exibição, sair e voltar do foco) o hwnd
 * muda e o id antigo deixa de existir. O nome visto no seletor é a segunda chance,
 * restrita ao mesmo tipo (janela/tela) para não casar com uma tela homônima.
 *
 * Nunca devolve outra fonte: antes, um id que sumia caía em `sources[0]` — que é
 * sempre a primeira tela — e a transmissão da janela do jogo virava a tela inteira
 * no primeiro refit, sem aviso nenhum. Falhar é melhor: quem chama mantém no ar a
 * captura que já está funcionando.
 */
function resolveChoice(sources, choice) {
  if (!choice) return null
  const byId = sources.find((item) => item.id === choice.id)
  if (byId) return byId
  if (!choice.name) return null
  const kind = String(choice.id).startsWith('screen:') ? 'screen:' : 'window:'
  return sources.find((item) => item.name === choice.name && item.id.startsWith(kind)) ?? null
}

// A proporção da janela compartilhada é vigiada pelo próprio renderer (o preview do
// vídeo avisa quando o frame muda de tamanho, ver refit() em Room.tsx). Aqui não se
// enumera mais a tela a cada 1,5 s: getSources com miniatura trava o processo
// principal por dezenas de ms e é justamente ele que repassa o áudio capturado,
// então cada varredura virava um corte de som de 20-90 ms em quem assiste.

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 880,
    minHeight: 600,
    // Sem moldura: a topbar do próprio app faz o arrasto e os botões da janela.
    frame: false,
    backgroundColor: '#000000',
    title: 'Sinal',
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // A janela pode ficar escondida na bandeja com uma transmissão no ar. Com o
      // throttling ligado (padrão) o Chromium freia timers e o keepalive da
      // sinalização, e quem está assistindo perde a sala enquanto o app está oculto.
      backgroundThrottling: false,
    },
  })

  // Fechar a janela não encerra o app: ele continua na bandeja (e transmitindo).
  // Só o "Sair" da bandeja, ou a atualização do Velopack, destrói a janela.
  win.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    win.hide()
  })


  // Em desenvolvimento, SINAL_DEV_URL abre a janela no Vite (ex.: http://127.0.0.1:5173),
  // que tem o mesmo preload do app mas recarrega a cada edição. Sem a variável, abre o
  // dist embutido, servido pelo servidor local do app.
  const devUrl = process.env.SINAL_DEV_URL
  win.loadURL(devUrl || `http://${LOCAL}:${activePort}/`)
  mainWindow = win
  return win
}

/**
 * Registra o sinal:// no sistema. Só vale para o app instalado: fora do pacote o alvo
 * seria o electron.exe e o registro apontaria para um executável que não é o Sinal.
 * Roda na instalação (para o primeiro convite já funcionar antes de abrir o app) e a
 * cada boot, porque o Velopack instala em pasta versionada — depois de uma atualização
 * o caminho antigo deixa de existir e o link abriria nada.
 */
function registerProtocol() {
  if (!app.isPackaged) return
  if (!app.setAsDefaultProtocolClient(PROTOCOL)) {
    console.warn(`Não foi possível registrar o link ${PROTOCOL}://`)
  }
}

/**
 * Abre a sala de um link sinal://sala/CODE: traz a janela da bandeja e entrega o
 * código ao renderer. Com a página carregada basta o evento; durante o boot ele se
 * perde, então o código também fica em pendingRoomCode para o React buscar ao montar.
 */
function openRoomFromLink(code) {
  if (!code) return
  pendingRoomCode = code
  showWindow()
  if (!app.isReady() || !mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.webContents.isLoading()) return
  mainWindow.webContents.send('app:open-room', code)
  pendingRoomCode = null
}

/**
 * Convite de amigo sinal://amigo/CODE: mesma entrega da sala — janela na frente e o
 * código para o React. Sem conta o app guarda o código e mostra a tela inicial; o
 * convite só sai quando alguém entra, porque amizade precisa de identidade.
 */
function openFriendFromLink(code) {
  if (!code) return
  pendingFriendCode = code
  showWindow()
  if (!app.isReady() || !mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.webContents.isLoading()) return
  mainWindow.webContents.send('app:add-friend', code)
  pendingFriendCode = null
}

/** Traz a janela de volta da bandeja, recriando-a se ela já tiver sido destruída. */
function showWindow() {
  // Um segundo lançamento durante o boot não deve abrir janela antes da sala subir.
  if (!app.isReady()) return
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

// "Iniciar com o sistema" é uma entrada de inicialização do Windows. Fora do pacote o
// alvo é o electron.exe com a pasta do app — sem isso o teste no dev registraria um
// caminho sem app nenhum; no pacote é o próprio Sinal.exe, sem argumentos.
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

/**
 * Bandeja do sistema: abrir a janela, ligar/desligar o início com o sistema e sair de
 * verdade. O ícone é o mesmo da janela e do instalador.
 */
// Refeita pelo menu e pela tela de configurações: o checkbox da bandeja não pode
// mostrar o estado antigo depois de o ajuste mudar por outro caminho.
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
            // O Windows pode recusar (política da máquina): o menu mostra o que vale.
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

/**
 * Sobe a sala na primeira porta livre a partir de PORT. A versão anterior reaproveitava
 * o servidor de quem já estava rodando, e a janela nova carregava a página daquela
 * instância: quem abria a versão atualizada via o código velho — sem as correções —
 * quando uma instância anterior (instalador ou portable) ainda estava aberta.
 */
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

// Uma instância só: com o app na bandeja, abrir o atalho (ou o início com o sistema)
// traz a janela que já existe em vez de subir outra instância e outra porta de sala.
// Nas contas de teste isso é justamente o que não pode acontecer: duas contas são
// duas janelas.
const hasSingleInstance = DEV_ACCOUNT !== '' || app.requestSingleInstanceLock()
if (!hasSingleInstance) {
  app.quit()
} else {
    // No Windows o link chega aqui, nos argumentos da segunda instância.
  app.on('second-instance', (_event, argv) => {
    const link = appLinkFromArgv(argv)
    if (link?.kind === 'room') openRoomFromLink(link.code)
    else if (link?.kind === 'friend') openFriendFromLink(link.code)
    else showWindow()
  })

  // No macOS o link chega por este evento, e não pela linha de comando.
  app.on('open-url', (event, url) => {
    event.preventDefault()
    const friend = friendCodeFromLink(url)
    if (friend) openFriendFromLink(friend)
    else openRoomFromLink(roomCodeFromLink(url))
  })
}

// "Sair" da bandeja, atualização do Velopack e encerramento do sistema passam por
// aqui antes de fechar a janela; é o que diferencia fechar de esconder.
app.on('before-quit', () => {
  quitting = true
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

  // Qual processo entrega o áudio da janela escolhida: exato, sem depender do nome.
  // Com o app pausado a sessão de áudio não está ativa, mas o dono da janela serve
  // de alvo e o loopback passa a receber som quando ele voltar a tocar.
  ipcMain.handle('audio:resolve', async (_event, sourceId) => {
    const capture = getAudioCapture()
    if (!capture) return null
    try {
      const resolved = await resolveSourceAudio(String(sourceId || ''), capture.getProcessList() || [])
      // Capturar o próprio Sinal devolveria o áudio do app como retorno.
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

  // Tela/ventana escolhida no app + áudio do sistema (loopback) no Windows.
  session.defaultSession.setDisplayMediaRequestHandler(
    async (request, callback) => {
      const choice = pendingCapture
      pendingCapture = null
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] })
        const source = resolveChoice(sources, choice)
        if (!source) {
          // Capturar outra coisa seria pior do que falhar: o renderer mantém a captura
          // atual (refit) ou mostra o erro (início da transmissão).
          console.error('A fonte escolhida não está mais na lista de capturas:', choice)
          callback({})
          return
        }
        if (choice?.audio) callback({ video: source, audio: LOOPBACK_AUDIO_MODE })
        else callback({ video: source })
      } catch (err) {
        console.error('Falha ao capturar a tela:', err)
        callback({})
      }
    },
    { useSystemPicker: false },
  )

  // Câmera e microfone: sem um handler explícito o app empacotado nega mídia, e o
  // getUserMedia do preview da câmera falhava com NotAllowedError. A permissão vale
  // só para a página do próprio app (loopback, arquivo local ou o Vite de
  // desenvolvimento); as outras permissões seguem como o Electron já as tratava.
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
    // Aquece o mapa janela -> processo enquanto o seletor está aberto: quando a
    // pessoa escolhe a janela, o áudio do app já pode ser identificado na hora.
    warmWindowMap()
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 180 },
      fetchWindowIcons: false,
    })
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
    // O nome acompanha a escolha porque o id de uma janela pode deixar de existir
    // quando o app recria o próprio HWND (ver resolveChoice).
    pendingCapture = { id, name: String(payload?.name || ''), audio: Boolean(payload?.audio) }
  })

  ipcMain.handle('capture:clear', () => {
    pendingCapture = null
  })

  ipcMain.handle('app:lan', () => ({ port: activePort, addresses: lanAddresses() }))

  // Início com o sistema: a tela de configurações e o menu da bandeja gravam o mesmo
  // ajuste do Windows. A resposta é o valor que vale de fato — uma política da máquina
  // pode recusar o pedido, e aí a tela mostra o estado real em vez do desejado.
  ipcMain.handle('app:autostart', () => autoStartEnabled())
  ipcMain.handle('app:set-autostart', (_event, on) => {
    app.setLoginItemSettings(loginItem(Boolean(on)))
    refreshTrayMenu()
    return autoStartEnabled()
  })

  // Entrega uma única vez a sala do link que chegou antes do renderer montar.
  ipcMain.handle('app:take-room', () => {
    const code = pendingRoomCode
    pendingRoomCode = null
    return code
  })

  // Mesma ideia para o convite de amigo: só a primeira leitura recebe o código.
  ipcMain.handle('app:take-friend', () => {
    const code = pendingFriendCode
    pendingFriendCode = null
    return code
  })

  // Conta Google: o login abre o navegador no processo principal (o renderer não
  // pode abrir janela nem receber o retorno do loopback), e o renderer manda o ID
  // token para o servidor da conta.
  ipcMain.handle('auth:google', async () => {
    // Conta de teste: o servidor local reconhece este token sem falar com o Google.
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

  // Janela sem moldura: os controles da topbar fazem o que a barra do Windows faria.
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
  // Modo imersivo do dock: a janela inteira em tela cheia, sem a moldura do app.
  // No Windows a transição é assíncrona: isFullScreen() logo depois do pedido ainda
  // responde o estado antigo, e devolver isso fazia a topbar desencontrar da janela.
  // Por isso a resposta aqui é vazia — quem informa o resultado é o evento
  // 'window:state' (enter/leave-full-screen), que o renderer já escuta.
  ipcMain.handle('window:fullscreen', (event, on) => {
    const win = windowOf(event)
    if (!win) return
    const target = Boolean(on)
    if (win.isFullScreen() === target) return
    win.setFullScreen(target)
  })

  // Auto-update (Velopack). Falhas são reportadas ao renderer como { ok: false } e
  // não derrubam o app — a checagem é não-bloqueante e tolera ausência de rede. O
  // renderer diferencia isso de "não há versão nova" (que vem como ok + update null)
  // para saber quando vale retentar.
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
  // A topbar precisa saber se a janela está maximizada para desenhar o ícone certo.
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

// A janela só é destruída no encerramento; escondida na bandeja ela continua viva e
// este evento não dispara. Fica como rede de segurança para uma janela perdida.
app.on('window-all-closed', () => {
  if (quitting) app.quit()
})
