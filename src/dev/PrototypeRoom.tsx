import { useEffect, useState } from 'react'
import StageTile from '../components/room/StageTile'
import { CameraIcon, CollapseIcon, ExpandIcon, EyeIcon, MicIcon, ScreenIcon } from '../components/room/icons'
import { Logo } from '../pages/Home'

/**
 * Rota de desenvolvimento da sala (#/proto/palco): a moldura, o CSS e o StageTile
 * do app, com participantes e transmissões falsas. O vídeo sai de um canvas
 * animado — nada vem de rede nem de captura de tela. App.tsx importa este arquivo
 * só no modo de dev, então ele não entra no bundle de produção.
 */

type Kind = 'screen' | 'camera'

type Tile = {
  id: string
  name: string
  self: boolean
  stream: MediaStream
  camera?: MediaStream
  cameraOnly?: boolean
  mirror?: boolean
}

const LINK_DA_SALA = 'sinal://sala/7K2Q'

function initials(name: string): string {
  // "Ana (você)" vira "A", sem o parêntese entrar no avatar.
  const parts = name.replace(/\([^)]*\)/g, ' ').trim().split(/\s+/).filter(Boolean)
  return `${(parts[0]?.[0] ?? '?').toUpperCase()}${(parts[1]?.[0] ?? '').toUpperCase()}`
}

function fillRound(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, r)
  else ctx.rect(x, y, w, h)
  ctx.fill()
}

/** Janela de programa falsa: barra de título, blocos de conteúdo e uma barra que anda. */
function paintScreen(ctx: CanvasRenderingContext2D, label: string, time: number) {
  const { width, height } = ctx.canvas
  const bg = ctx.createLinearGradient(0, 0, width, height)
  bg.addColorStop(0, '#101216')
  bg.addColorStop(1, '#1a2130')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, width, height)

  const pad = Math.round(width * 0.05)
  const winW = width - pad * 2
  const winH = height - pad * 2
  ctx.fillStyle = '#0b0d11'
  fillRound(ctx, pad, pad, winW, winH, 14)

  const barH = Math.round(winH * 0.1)
  ctx.fillStyle = 'rgba(255, 255, 255, 0.06)'
  ctx.fillRect(pad, pad, winW, barH)
  ctx.fillStyle = 'rgba(255, 255, 255, 0.22)'
  for (let index = 0; index < 3; index += 1) {
    ctx.beginPath()
    ctx.arc(pad + 18 + index * 16, pad + barH / 2, 4, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.fillStyle = 'rgba(255, 255, 255, 0.45)'
  ctx.font = `600 ${Math.round(barH * 0.36)}px system-ui, sans-serif`
  ctx.fillText(label, pad + Math.round(winW * 0.07), pad + barH * 0.64)

  const contentTop = pad + barH + Math.round(winH * 0.09)
  const lineH = Math.round(winH * 0.055)
  const colors = ['rgba(196, 181, 253, 0.55)', 'rgba(255, 255, 255, 0.16)', 'rgba(255, 255, 255, 0.1)']
  for (let index = 0; index < 4; index += 1) {
    ctx.fillStyle = colors[index % colors.length]
    fillRound(ctx, pad + Math.round(winW * 0.07), contentTop + index * (lineH + 12), winW * (0.62 - index * 0.09), lineH, 6)
  }

  const phase = (time % 3200) / 3200
  ctx.fillStyle = 'rgba(139, 92, 246, 0.85)'
  fillRound(ctx, pad + Math.round(winW * 0.07), height - pad - Math.round(winH * 0.22), Math.max(26, winW * 0.45 * phase), 10, 5)
  ctx.fillStyle = 'rgba(255, 255, 255, 0.35)'
  ctx.font = `500 ${Math.round(height * 0.032)}px system-ui, sans-serif`
  ctx.fillText('transmissão de teste', pad + Math.round(winW * 0.07), height - pad - Math.round(winH * 0.1))
}

/** Câmera falsa: avatar de iniciais com um anel que pulsa, para a imagem se mexer. */
function paintCamera(ctx: CanvasRenderingContext2D, label: string, time: number) {
  const { width, height } = ctx.canvas
  const bg = ctx.createRadialGradient(width / 2, height * 0.4, 20, width / 2, height / 2, width * 0.75)
  bg.addColorStop(0, '#2b2340')
  bg.addColorStop(1, '#0f1115')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, width, height)

  const pulse = 1 + 0.04 * Math.sin(time / 420)
  ctx.beginPath()
  ctx.arc(width / 2, height * 0.42, width * 0.17 * pulse, 0, Math.PI * 2)
  ctx.fillStyle = 'rgba(196, 181, 253, 0.9)'
  ctx.fill()

  ctx.fillStyle = '#14161a'
  ctx.textAlign = 'center'
  ctx.font = `700 ${Math.round(width * 0.11)}px system-ui, sans-serif`
  ctx.fillText(initials(label), width / 2, height * 0.46)

  ctx.fillStyle = 'rgba(255, 255, 255, 0.6)'
  ctx.font = `500 ${Math.round(width * 0.055)}px system-ui, sans-serif`
  ctx.fillText(label, width / 2, height * 0.8)
  ctx.textAlign = 'start'
}

let silentContext: AudioContext | null = null

/**
 * Track de áudio sem som: com ela o tile mostra o controle de volume, como numa
 * transmissão real. Um contexto só por página; cada tile recebe uma cópia, para
 * parar a sua sem derrubar as outras.
 */
function silentTrack(): MediaStreamTrack | null {
  try {
    silentContext ??= new AudioContext()
    return silentContext.createMediaStreamDestination().stream.getAudioTracks()[0]?.clone() ?? null
  } catch {
    return null
  }
}

function fakeStream(kind: Kind, label: string): { stream: MediaStream; stop: () => void } {
  const canvas = document.createElement('canvas')
  canvas.width = kind === 'screen' ? 960 : 480
  canvas.height = kind === 'screen' ? 540 : 480
  const ctx = canvas.getContext('2d')
  const stream = canvas.captureStream(15)
  const audio = silentTrack()
  if (audio) stream.addTrack(audio)

  const paint = kind === 'screen' ? paintScreen : paintCamera
  let frame = 0
  let frameId = 0
  const loop = () => {
    if (ctx) paint(ctx, label, frame * 16)
    frame += 1
    frameId = requestAnimationFrame(loop)
  }
  loop()

  return {
    stream,
    stop: () => {
      cancelAnimationFrame(frameId)
      for (const track of stream.getTracks()) track.stop()
    },
  }
}

function useFakeStream(kind: Kind, label: string): MediaStream | null {
  const [stream, setStream] = useState<MediaStream | null>(null)
  useEffect(() => {
    const created = fakeStream(kind, label)
    setStream(created.stream)
    return created.stop
  }, [kind, label])
  return stream
}

export default function PrototypeRoom() {
  const selfScreen = useFakeStream('screen', 'Ana — janela do jogo')
  const selfCamera = useFakeStream('camera', 'Ana')
  const betoScreen = useFakeStream('screen', 'Beto — navegador')
  const betoCamera = useFakeStream('camera', 'Beto')
  const carlaScreen = useFakeStream('screen', 'Carla — tela inteira')

  const [sharing, setSharing] = useState(true)
  const [cameraOn, setCameraOn] = useState(true)
  const [micOn, setMicOn] = useState(true)
  const [dockHidden, setDockHidden] = useState(false)
  const [immersive, setImmersive] = useState(false)
  const [focused, setFocused] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [cameraMenu, setCameraMenu] = useState(false)
  const [micMenu, setMicMenu] = useState(false)
  const [cameraName, setCameraName] = useState('Padrão do sistema')
  const [micName, setMicName] = useState('Padrão do sistema')
  const [volumes, setVolumes] = useState<Record<string, { volume: number; last: number }>>({
    beto: { volume: 1, last: 1 },
    carla: { volume: 1, last: 1 },
  })

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 2600)
    return () => window.clearTimeout(timer)
  }, [toast])

  // Esc e F fazem o que fazem no app: sair da tela cheia, fechar menu.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setCameraMenu(false)
        setMicMenu(false)
        setImmersive(false)
      }
      if (event.key === 'f' || event.key === 'F') setImmersive((on) => !on)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const tiles: Tile[] = []
  if (sharing && selfScreen) {
    tiles.push({
      id: 'self',
      name: 'Ana (você)',
      self: true,
      stream: selfScreen,
      camera: cameraOn ? selfCamera ?? undefined : undefined,
    })
  }
  if (!sharing && cameraOn && selfCamera) {
    tiles.push({ id: 'self', name: 'Ana (você)', self: true, stream: selfCamera, cameraOnly: true, mirror: true })
  }
  if (betoScreen) tiles.push({ id: 'beto', name: 'Beto', self: false, stream: betoScreen, camera: betoCamera ?? undefined })
  if (carlaScreen) tiles.push({ id: 'carla', name: 'Carla', self: false, stream: carlaScreen })

  const visible = focused ? tiles.filter((tile) => tile.id === focused) : tiles
  const selfLive = sharing || cameraOn

  const members = [
    { key: 'beto', name: 'Beto', tileId: 'beto' },
    { key: 'carla', name: 'Carla', tileId: 'carla' },
    { key: 'ana', name: 'Ana (você)', tileId: selfLive ? 'self' : null },
    { key: 'duda', name: 'Duda', tileId: null },
  ]

  function changeVolume(client: string, volume: number, last: number) {
    setVolumes((state) => ({ ...state, [client]: { volume, last } }))
  }

  async function copyInvite() {
    try {
      await navigator.clipboard?.writeText(LINK_DA_SALA)
    } catch {
      // Sem área de transferência no navegador: o aviso aparece de qualquer forma.
    }
    setToast('Link da sala copiado.')
  }

  return (
    <div className={`room${immersive ? ' immersive' : ''}${dockHidden ? ' dock-hidden' : ''}`}>
      {!immersive && (
        <header className="topbar">
          <div className="topbar-left">
            <Logo />
            <button
              type="button"
              className="room-pill"
              onClick={() => void copyInvite()}
              title="Copiar o link da sala"
              aria-label="Copiar o link da sala 7K2Q"
            >
              <span className="room-pill-label">SALA</span>
              <span className="room-pill-code">7K2Q</span>
            </button>
          </div>

          <div className="topbar-right">
            <button
              type="button"
              className="button primary small"
              onClick={() => (sharing ? setSharing(false) : setSharing(true))}
              aria-pressed={sharing}
            >
              <ScreenIcon />
              {sharing ? 'Transmitindo' : 'Transmitir minha tela'}
            </button>
            <button className="button ghost small" onClick={() => (location.hash = '')}>
              Sair
            </button>

            {window.sinal?.isDesktop && (
              <div className="window-controls">
                <button type="button" onClick={() => void window.sinal?.minimizeWindow()} aria-label="Minimizar">
                  <svg viewBox="0 0 12 12" aria-hidden="true">
                    <path d="M3 6h6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                  </svg>
                </button>
                <button type="button" onClick={() => void window.sinal?.toggleMaximizeWindow()} aria-label="Maximizar">
                  <svg viewBox="0 0 12 12" aria-hidden="true">
                    <rect x="3" y="3" width="6" height="6" fill="none" stroke="currentColor" strokeWidth="1.1" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="window-close"
                  onClick={() => void window.sinal?.closeWindow()}
                  aria-label="Fechar"
                >
                  <svg viewBox="0 0 12 12" aria-hidden="true">
                    <path d="M3.4 3.4l5.2 5.2M8.6 3.4L3.4 8.6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                  </svg>
                </button>
              </div>
            )}
          </div>
        </header>
      )}

      <main className="stage">
        <div className={`stage-grid${tiles.length > 1 ? ' multi' : ''}${focused ? ' focused' : ''}`}>
          {visible.map((tile) => (
            <StageTile
              key={tile.id}
              stream={tile.stream}
              camera={tile.camera}
              mirror={tile.mirror}
              cameraOnly={tile.cameraOnly}
              name={tile.name}
              self={tile.self}
              volume={volumes[tile.id]?.volume ?? 1}
              lastVolume={volumes[tile.id]?.last ?? 1}
              onVolumeChange={(volume, last) => changeVolume(tile.id, volume, last)}
              onToggleFocus={() => setFocused((current) => (current === tile.id ? null : tile.id))}
              focused={focused === tile.id}
              focusable={tiles.length > 1}
            />
          ))}

          {tiles.length === 0 && (
            <div className="waiting">
              <div className="waiting-pulse" aria-hidden="true" />
              <h2>Ninguém está transmitindo</h2>
              <p>Ligue a câmera ou comece a transmitir para ver o palco do protótipo.</p>
            </div>
          )}
        </div>
      </main>

      <footer className={`dock${dockHidden ? ' is-hidden' : ''}`}>
        <ul className="dock-people">
          {members.map((member) => {
            const active = member.tileId !== null && member.tileId === focused
            return (
              <li key={member.key} className="dock-slot">
                <button
                  type="button"
                  className={`dock-person${member.tileId ? ' is-live' : ''}${active ? ' is-focused' : ''}`}
                  onClick={() => {
                    if (!member.tileId) return
                    setFocused(active ? null : member.tileId)
                  }}
                  aria-disabled={!member.tileId}
                  aria-pressed={active}
                  title={member.tileId ? `Focar a transmissão de ${member.name}` : `${member.name} não está transmitindo`}
                >
                  <span className="dock-avatar" aria-hidden="true">
                    {initials(member.name)}
                  </span>
                  <span className="dock-text">
                    <span className="dock-name">{member.name}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>

        <div className="dock-actions">
          <button
            type="button"
            className="dock-icon"
            onClick={() => setDockHidden(true)}
            title="Ocultar participantes"
            aria-label="Ocultar participantes"
          >
            <EyeIcon />
          </button>

          <div className={`dock-device${cameraOn ? ' is-on' : ''}`}>
            <button
              type="button"
              className="dock-device-main"
              onClick={() => setCameraOn((on) => !on)}
              title={cameraOn ? 'Desligar câmera' : 'Ligar câmera'}
              aria-label={cameraOn ? 'Desligar câmera' : 'Ligar câmera'}
              aria-pressed={cameraOn}
            >
              <CameraIcon />
            </button>
            <button
              type="button"
              className="dock-device-more"
              onClick={() => setCameraMenu((open) => !open)}
              title="Escolher a câmera"
              aria-label="Escolher a câmera"
              aria-haspopup="menu"
              aria-expanded={cameraMenu}
            >
              <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
                <path
                  d="M6 14.5l6-6 6 6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            {cameraMenu && (
              <div className="dock-menu" role="menu" aria-label="Câmera">
                <span className="dock-menu-heading">Câmera</span>
                {['Padrão do sistema', 'Webcam HD', 'Câmera 2'].map((device) => (
                  <button
                    key={device}
                    type="button"
                    role="menuitemradio"
                    className="dock-menu-item"
                    aria-checked={cameraName === device}
                    onClick={() => {
                      setCameraName(device)
                      setCameraMenu(false)
                    }}
                  >
                    <span className="dock-menu-label">{device}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className={`dock-device${micOn ? ' is-on' : ''}`}>
            <button
              type="button"
              className="dock-device-main"
              onClick={() => setMicOn((on) => !on)}
              title={micOn ? 'Desligar microfone' : 'Ligar microfone'}
              aria-label={micOn ? 'Desligar microfone' : 'Ligar microfone'}
              aria-pressed={micOn}
            >
              <MicIcon />
            </button>
            <button
              type="button"
              className="dock-device-more"
              onClick={() => setMicMenu((open) => !open)}
              title="Escolher o microfone"
              aria-label="Escolher o microfone"
              aria-haspopup="menu"
              aria-expanded={micMenu}
            >
              <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
                <path
                  d="M6 14.5l6-6 6 6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            {micMenu && (
              <div className="dock-menu" role="menu" aria-label="Microfone">
                <span className="dock-menu-heading">Microfone</span>
                {['Padrão do sistema', 'Microfone USB'].map((device) => (
                  <button
                    key={device}
                    type="button"
                    role="menuitemradio"
                    className="dock-menu-item"
                    aria-checked={micName === device}
                    onClick={() => {
                      setMicName(device)
                      setMicMenu(false)
                    }}
                  >
                    <span className="dock-menu-label">{device}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            className="dock-icon"
            onClick={() => setImmersive((on) => !on)}
            title={immersive ? 'Sair da tela cheia (F)' : 'Tela cheia (F)'}
            aria-label={immersive ? 'Sair da tela cheia (atalho F)' : 'Tela cheia (atalho F)'}
          >
            {immersive ? <CollapseIcon /> : <ExpandIcon />}
          </button>
        </div>
      </footer>

      {dockHidden && (
        <button
          type="button"
          className="dock-handle"
          onClick={() => setDockHidden(false)}
          title="Mostrar participantes"
          aria-label="Mostrar participantes"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path
              d="M6 15l6-6 6 6"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}

      {toast && (
        <div className="toast" role="status">
          <span>{toast}</span>
        </div>
      )}
    </div>
  )
}
