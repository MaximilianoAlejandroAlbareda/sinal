import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { publicAppUrl } from '../lib/signaling'
import { useRoom } from '../lib/useRoom'
import { useAudioCapture } from '../hooks/useAudioCapture'
import type { AudioProcess, CaptureSource } from '../env'
import {
  CAPTURE_AUDIO,
  captureVideoFor,
  cameraConstraints,
  describeAudioTracks,
  describeVideoTrack,
  micConstraints,
} from '../lib/captureConfig'
import { debugLog, describeError, incrementMetric, infoLog, recordMetric, warnLog } from '../lib/diagnostics'
import {
  GAIN_MAX,
  readGain,
  readGains,
  readVolumes,
  VOLUME_START,
  writeGains,
  writeVolumes,
  type Gains,
  type Volumes,
} from '../lib/volumes'
import { appInviteLink } from '../lib/invite'
import { readSettings } from '../lib/settings'
import { useDialogFocus } from '../hooks/useDialogFocus'
import { hasAudibleAudio, planStageTiles } from '../lib/stage'
import StageTile from '../components/room/StageTile'
import DebugPanel from '../components/room/DebugPanel'
import RemoteAudio from '../components/room/RemoteAudio'
import {
  CameraIcon,
  CollapseIcon,
  ExpandIcon,
  EyeIcon,
  EyeOffIcon,
  MicIcon,
  ScreenIcon,
} from '../components/room/icons'
import { Logo } from './Home'
import type { FriendsState } from '../lib/presence'

type Props = { code: string; isOwner: boolean; friends?: FriendsState; onInvite?: (id: string) => Promise<string> }

/**
 * Convidar amigos de dentro da sala. O convite carrega o nome que a pessoa tem aqui
 * dentro, e o servidor recusa se ela não estiver na sala — por isso o menu só existe
 * na sala e só lista quem está na lista de amigos.
 */
function InviteFriendsMenu({ friends, onInvite }: { friends: FriendsState; onInvite: (id: string) => Promise<string> }) {
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  // Clicar fora ou apertar Esc fecha o menu. O `mousedown` é o mesmo evento dos
  // outros menus da sala: o menu some antes de a página reagir ao clique.
  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent) => {
      const target = event.target
      if (target instanceof Node && menuRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onPointer)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onPointer)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  async function send(id: string) {
    setBusy(id)
    try {
      setNote(await onInvite(id))
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Não foi possível convidar.')
    } finally {
      setBusy(null)
    }
  }

  if (!friends.friends.length) return null
  return (
    <div className="share-menu" ref={menuRef}>
      <button
        type="button"
        className="button ghost small"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        Convidar amigo
      </button>
      {open && (
        <div className="share-menu-list" role="menu">
          {friends.friends.map((person) => (
            <button key={person.id} type="button" role="menuitem" disabled={busy === person.id} onClick={() => void send(person.id)}>
              {person.name}
              {person.online ? '' : ' (offline)'}
            </button>
          ))}
          {note && <p className="friend-note">{note}</p>}
        </div>
      )}
    </div>
  )
}

// Uma tentativa de abrir o app por aba: a sala web funciona, e levar para o sinal:// a
// cada visita tiraria a escolha de quem quer assistir pelo navegador.
const APP_LAUNCH_TRIED = 'sinal:tentouApp'

// Decisão explícita de seguir no navegador. Enquanto ela não existe, a página é só o
// porteiro do convite: entrar na sala e ainda chamar o app deixava a mesma pessoa
// duas vezes na sala, uma pelo navegador e outra pelo app.
const STAY_IN_WEB = 'sinal:segueNoNavegador'

// A página só entra na sala depois de a pessoa escolher o navegador. No app desktop
// não há porteiro: a página já é o app.
function isGateway() {
  if (window.sinal) return false
  try {
    return !sessionStorage.getItem(STAY_IN_WEB)
  } catch {
    // sem sessionStorage a escolha não sobrevive: a página entra como antes
    return false
  }
}

export default function Room({ code, isOwner, friends, onInvite }: Props) {
  const [name, setName] = useState(() => localStorage.getItem('sinal:nome') ?? '')
  const [draft, setDraft] = useState('')
  const [gateway, setGateway] = useState(isGateway)

  // Porteiro do convite https: o link que circula é o da página, e quem tem o app é
  // levado para ele. Sem gesto do usuário o navegador costuma ignorar o sinal:// — por
  // isso o botão na sala é o caminho garantido. No desktop a página já é o app.
  useEffect(() => {
    if (!gateway) return
    try {
      if (sessionStorage.getItem(APP_LAUNCH_TRIED)) return
      sessionStorage.setItem(APP_LAUNCH_TRIED, '1')
    } catch {
      // sem sessionStorage não dá para garantir a tentativa única: não tenta
      return
    }
    location.href = appInviteLink(code)
  }, [code, gateway])

  // Seguir no navegador é a decisão desta aba: daqui em diante ela entra na sala e o
  // convite não a manda mais para o app.
  function continueInWeb() {
    try {
      sessionStorage.setItem(STAY_IN_WEB, '1')
    } catch {
      // sem storage a escolha vale só enquanto a página estiver aberta
    }
    setGateway(false)
  }

  // Chamar o app tira a página da sala antes: quem continuasse ligado apareceria duas
  // vezes, uma por cada conexão.
  function openInApp() {
    try {
      sessionStorage.removeItem(STAY_IN_WEB)
    } catch {
      // sem storage a tela de espera ainda sai da sala
    }
    setGateway(true)
  }

  if (gateway) {
    return (
      <div className="home">
        <div className="home-bg" aria-hidden="true" />
        <div className="home-drag" aria-hidden="true" />
        <div className="card gate">
          <Logo />
          <h2>Abrindo o Sinal…</h2>
          <p className="muted">
            Se o app abriu, esta aba pode ser fechada. Se ele não abriu, a sala continua por aqui.
          </p>
          <button className="button primary large" onClick={continueInWeb}>
            Continuar pelo navegador
          </button>
          <a className="button ghost large" href={appInviteLink(code)}>
            Abrir no Sinal
          </a>
        </div>
      </div>
    )
  }

  if (!name) {
    return (
      <div className="home">
        <div className="home-bg" aria-hidden="true" />
        {/* Mesma faixa de arrasto da tela inicial: aqui ainda não há topbar. */}
        <div className="home-drag" aria-hidden="true" />
        <div className="card gate">
          <Logo />
          <h2>Entrando na sala {code}</h2>
          <label className="field">
            <span>Seu nome</span>
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && draft.trim()) {
                  localStorage.setItem('sinal:nome', draft.trim().slice(0, 24))
                  setName(draft.trim().slice(0, 24))
                }
              }}
              placeholder="como os outros vão te ver"
              maxLength={24}
              autoFocus
            />
          </label>
          <button
            className="button primary large"
            onClick={() => {
              const clean = draft.trim().slice(0, 24)
              if (!clean) return
              localStorage.setItem('sinal:nome', clean)
              setName(clean)
            }}
          >
            Entrar na sala
          </button>
        </div>
      </div>
    )
  }

  return (
    <RoomView code={code} name={name} isOwner={isOwner} onOpenInApp={openInApp} friends={friends} onInvite={onInvite} />
  )
}

// isOwner aqui é o criador da sala (a URL dele leva ?host=1); quem está transmitindo
// agora é outra coisa: qualquer pessoa pode estar, e mais de uma ao mesmo tempo.
function RoomView({
  code,
  name,
  isOwner,
  onOpenInApp,
  friends,
  onInvite,
}: {
  code: string
  name: string
  isOwner: boolean
  onOpenInApp: () => void
  friends?: FriendsState
  onInvite?: (id: string) => Promise<string>
}) {
  const {
    state,
    error,
    peers,
    ownerId,
    remoteStreams,
    delivered,
    localStream,
    localCameraStream,
    cameraOn,
    publish,
    unpublish,
    replaceCapture,
    startCamera,
    stopCamera,
    endScreen,
    setAudio,
    setMic,
    selfId,
    selfClient,
    stats,
    viewerStats,
    denied,
  } = useRoom(code, name, isOwner)

  const [picker, setPicker] = useState<CaptureSource[] | null>(null)
  // Menu do botão de transmissão: trocar de janela ou encerrar, sem parar o vídeo.
  const [shareMenu, setShareMenu] = useState(false)
  // O padrão vem das configurações; o seletor da sala continua mandando depois disso.
  const [prefs] = useState(readSettings)
  const [includeAudio, setIncludeAudio] = useState(prefs.audioDefault !== 'none')
  const [frozen, setFrozen] = useState(false)
  const [shareError, setShareError] = useState('')
  // Qual transmissão ocupa o palco (null = grade). Não persiste: recarregar ou
  // reconectar volta para a grade, como antes.
  const [focusedId, setFocusedId] = useState<string | null>(null)
  // O dock é sobreposto ao vídeo; a alça deixa escondê-lo para ver a imagem inteira.
  const [dockHidden, setDockHidden] = useState(false)
  // O próprio preview ocupa espaço de quem transmite. Esconder é escolha de quem usa
  // (fica salva) e não mexe na transmissão: os outros seguem vendo a tela normalmente.
  const [hideSelf, setHideSelf] = useState(() => localStorage.getItem('sinal:ocultar-preview') === '1')
  // Modo imersivo: a janela toda em tela cheia, só vídeo e dock. No desktop quem
  // comanda é a janela do Electron; no navegador, a Fullscreen API.
  const [immersive, setImmersive] = useState(false)
  const [maximized, setMaximized] = useState(false)
  const [toast, setToast] = useState<{ title: string; link?: string } | null>(null)
  // O retorno da cópia fica na própria pill, ao lado de onde a pessoa clicou; o toast
  // do topo continuava longe demais para confirmar a ação.
  const [copied, setCopied] = useState(false)
  // Volume por transmissão: vive aqui para sobreviver ao remount do tile.
  const [volumes, setVolumes] = useState<Volumes>(readVolumes)
  // Ganho do microfone de cada pessoa: separado do volume da transmissão, porque a
  // voz e o som do app viajam em tracks diferentes.
  const [gains, setGains] = useState<Gains>(readGains)
  // Ganho do próprio microfone: é um ajuste do aparelho, então fica no localStorage.
  const [micGain, setMicGain] = useState(() => {
    const stored = localStorage.getItem('sinal:mic-gain')
    return stored === null ? 1 : (readGain(Number(stored)) ?? 1)
  })
  // Menu de volume do microfone no dock: a pessoa clicada com o botão direito.
  // Guarda também onde ancorar o cartão (coordenadas da tela): ele é desenhado fora
  // do dock, porque a lista de pessoas rola na horizontal e cortaria o cartão.
  const [gainMenu, setGainMenu] = useState<{ key: string; left: number; top: number } | null>(null)
  const [lan, setLan] = useState<{ host: string; port: number } | null>(null)
  const [audioApps, setAudioApps] = useState<AudioProcess[]>([])
  const [audioChoice, setAudioChoice] = useState<string>(prefs.audioDefault)
  // Câmera: lista de dispositivos e a preferência salva (o deviceId sobrevive à
  // recarga; se a câmera sumir, o sistema escolhe a padrão).
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([])
  const [cameraId, setCameraId] = useState(() => localStorage.getItem('sinal:camera') ?? '')
  const [cameraError, setCameraError] = useState('')
  // Microfone: mesmo desenho da câmera — lista de dispositivos e a preferência salva.
  const [mics, setMics] = useState<MediaDeviceInfo[]>([])
  const [micId, setMicId] = useState(() => localStorage.getItem('sinal:mic') ?? '')
  const [micError, setMicError] = useState('')
  // Um só menu do dock abre as listas de câmera e microfone, para cima.
  const [devicesMenu, setDevicesMenu] = useState(false)
  const [debugOpen, setDebugOpen] = useState(() => new URLSearchParams(location.search).has('debug'))
  const toastTimer = useRef(0)
  const copiedTimer = useRef(0)
  const shareMenuRef = useRef<HTMLDivElement>(null)
  const devicesMenuRef = useRef<HTMLDivElement>(null)
  // Medição da folga dos controles do tile sobre o dock (ver o efeito do --lift).
  const stageRef = useRef<HTMLElement>(null)
  const dockRef = useRef<HTMLElement>(null)
  // Tela cheia da janela pedida e ainda não confirmada. Enquanto a janela não avisa,
  // o clique seguinte parte do pedido — e não do estado antigo —, senão dois cliques
  // seguidos pediriam a mesma coisa e a janela ficaria do lado errado.
  const fsPending = useRef<boolean | null>(null)
  // Versão atual do toggle de tela cheia, para o atalho de teclado não depender de
  // uma função recriada a cada render.
  const toggleImmersiveRef = useRef<() => void>(() => {})

  const videoRef = useRef<HTMLVideoElement>(null)
  const sourceIdRef = useRef<string | null>(null)
  const sourceNameRef = useRef('')
  // Proporção do último frame mostrado no preview. A referência é SÓ o elemento de
  // vídeo: getSettings() descreve a track, que nem sempre coincide com o que o preview
  // enxerga (janela cujo track diz 1920×1080 e o elemento entrega 1920×1012). Misturar
  // as duas medidas fazia a comparação acusar uma mudança que não existia.
  const geometryRef = useRef('')
  const lastRefitRef = useRef(0)
  // Recaptura em andamento. O cooldown abaixo mede o intervalo entre pedidos, não o
  // tempo que a recaptura leva; sem esta trava, um pedido que chegasse no meio da
  // anterior disputava a mesma track.
  const refitBusyRef = useRef(false)
  const refitRef = useRef<() => void>(() => {})
  const sentRef = useRef({ frames: -1, changedAt: 0, peers: 0 })
  const refitsRef = useRef<number[]>([])

  const audio = useAudioCapture({ includeAudio, audioChoice, audioApps, quality: prefs.quality })
  const audioWarning = audio.warning

  // Cada transmissor na sala vira um tile: o seu preview e o de cada pessoa no ar.
  // Quando os bytes de um deles param de chegar, só o tile dele sai — a transmissão
  // (e a conexão) dos outros continua.
  const sharing = Boolean(localStream || localCameraStream)

  // O menu do topo é da tela: "alterar janela" e "encerrar transmissão" não existem
  // quando só a câmera está no ar (ela tem o próprio controle no dock).
  useEffect(() => {
    if (!localStream) setShareMenu(false)
  }, [localStream])
  const youAreOwner = selfId !== null && ownerId === selfId
  // O tile é por transmissor: quem tem tela e câmera aparece uma vez, com a câmera
  // como PiP. A câmera vira o vídeo principal quando não há tela. A decisão mora em
  // lib/stage (com testes): track remota "viva" não é imagem, e é o que entregou
  // bytes que diz qual vídeo ocupa o palco.
  const tiles = planStageTiles<MediaStream>({
    self:
      localStream || localCameraStream
        ? { screen: localStream, camera: localCameraStream, name, client: selfClient ?? name }
        : null,
    peers,
    remoteStreams,
    delivered,
  })

  // Modo foco: uma transmissão ocupa o palco inteiro e as demais somem (e emudecem,
  // porque o <video> delas sai da árvore). `focused` deriva de `tiles`: se o tile
  // sair, a pessoa parar de transmitir ou parar de entregar imagem, o palco volta à
  // grade no mesmo render.
  const focused = focusedId && tiles.some((tile) => tile.id === focusedId) ? focusedId : null
  const focusMode = focused !== null && tiles.length > 1
  // Sem tile próprio não há preview para esconder (e o filtro precisaria do próprio
  // tile para saber disso).
  const hideOwn = hideSelf && tiles.some((tile) => tile.self)
  const stagedTiles = focusMode ? tiles.filter((tile) => tile.id === focused) : tiles
  const visibleTiles = hideOwn ? stagedTiles.filter((tile) => !tile.self) : stagedTiles
  // Um PiP aparece quando chega a câmera de algum tile: o --lift é medido também
  // nessa hora, porque o PiP pode nascer sob o dock.
  const hasPip = tiles.some((tile) => Boolean(tile.camera))

  // O layout já cai para a grade sozinho, mas o estado precisa ser limpo: sem isso o
  // foco voltaria sozinho se aquele mesmo tile reaparecesse na sala.
  useEffect(() => {
    if (!focusedId) return
    // Esconder o próprio preview com ele em foco deixaria o palco vazio.
    if (hideSelf && focusedId === 'self') setFocusedId(null)
    if (tiles.length < 2 || !tiles.some((tile) => tile.id === focusedId)) setFocusedId(null)
  }, [focusedId, tiles, hideSelf])

  // Esc sai do foco e também do modo imersivo quando não há tela cheia nativa para
  // o navegador fechar (é o caso do layout imersivo que assumimos no lugar dela).
  // Com tela cheia nativa, o Esc é dela e o evento de estado sincroniza o layout.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // O alvo de um teclado é sempre um elemento, mas o handler não deve quebrar se
      // o evento vier de outro lugar (window, por exemplo).
      const target = event.target
      if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]')) return
      setFocusedId(null)
      // Tela cheia nativa já pedida (a página inteira): o navegador cuida do Esc
      // sozinho e o evento de estado sincroniza o layout.
      if (document.fullscreenElement) return
      // Na janela do desktop, o Esc não desfaz o setFullScreen por conta própria —
      // sem isto a janela ficava em tela cheia com a topbar de volta. Quem devolve a
      // topbar é o evento 'window:state', quando a janela realmente sair da tela cheia.
      if (window.sinal?.setWindowFullscreen) {
        fsPending.current = false
        void window.sinal.setWindowFullscreen(false).catch(() => {
          fsPending.current = null
        })
        return
      }
      setImmersive((current) => (current ? false : current))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // F alterna a tela cheia do app — o mesmo caminho do botão do dock. Ignora os
  // campos de texto para não roubar a letra de quem está digitando.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (event.key.toLowerCase() !== 'f') return
      const target = event.target
      if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]')) return
      event.preventDefault()
      toggleImmersiveRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Atalho do painel de diagnóstico: Ctrl+Shift+D não colide com nada do app e
  // funciona igual no navegador e na janela do Electron.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || !event.shiftKey) return
      if (event.key.toLowerCase() !== 'd') return
      event.preventDefault()
      setDebugOpen((open) => !open)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // A topbar precisa saber o estado da janela (maximizada/tela cheia) para desenhar
  // o ícone certo e esconder o cromo no modo imersivo.
  useEffect(() => {
    if (window.sinal?.onWindowState) {
      return window.sinal.onWindowState((next) => {
        setMaximized(next.maximized)
        // A janela confirmou o estado real: o modo imersivo sai daqui, nunca do
        // retorno do pedido.
        setImmersive(next.fullscreen)
        fsPending.current = null
      })
    }
    // A tela cheia de um tile é outra coisa: só sincroniza quando é a da janela.
    const onChange = () => {
      if (document.fullscreenElement === document.documentElement) setImmersive(true)
      else if (!document.fullscreenElement) setImmersive(false)
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  // A lista de janelas do Windows muda com o seletor aberto: janela minimizada sai
  // da lista e só volta quando é restaurada/repintada. Atualiza sozinha para o
  // usuário não precisar fechar e abrir o seletor de novo.
  const pickerOpen = picker !== null
  useEffect(() => {
    if (!pickerOpen) return
    let alive = true
    const refresh = async () => {
      if (!window.sinal) return
      try {
        const sources = await window.sinal.listSources()
        if (!alive) return
        setPicker((current) => {
          if (!current) return current
          const next = current
            .filter((source) => sources.some((item) => item.id === source.id))
            .map((source) => sources.find((item) => item.id === source.id) ?? source)
          for (const source of sources) {
            if (!next.some((item) => item.id === source.id)) next.push(source)
          }
          const same =
            next.length === current.length &&
            next.every(
              (source, index) => source.id === current[index].id && source.thumbnail === current[index].thumbnail,
            )
          return same ? current : next
        })
      } catch {
        // a próxima atualização tenta de novo
      }
    }
    const timer = window.setInterval(refresh, 1500)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [pickerOpen])

  // Se a fonte mudar de formato no meio da transmissão (tela cheia, rotação), recaptura e
  // troca a track para o enquadramento voltar ao normal. Só a PROPORÇÃO importa: um jogo
  // que troca de resolução mantendo 16:9 continua enquadrado, e recapturar ali custava um
  // engasgo (troca de track + novo keyframe) sem corrigir nada. A proporção vem apenas do
  // elemento de vídeo do preview — nunca de getSettings() da track.
  useEffect(() => {
    const element = videoRef.current
    if (!element || !localStream || !window.sinal) return

    // A captura nova pode chegar com outro formato, e a referência da captura anterior
    // não vale mais para ela: a primeira medida do preview desta captura é que vira
    // referência. Só o elemento de vídeo é medido — getSettings() descreve a track, que
    // nem sempre coincide com o que o preview enxerga.
    const adopt = () => {
      // Sem os metadados da captura atual o elemento ainda pode estar descrevendo a anterior.
      if (element.readyState < 1) return
      if (!element.videoWidth || !element.videoHeight) return
      geometryRef.current = String(element.videoWidth / element.videoHeight)
    }

    const check = () => {
      // Medir antes dos metadados da captura atual adotaria o formato da anterior como
      // referência, e a captura já correta seria recapturada logo em seguida.
      if (element.readyState < 1) return
      if (!element.videoWidth || !element.videoHeight) return
      const aspect = element.videoWidth / element.videoHeight
      // Antes de comparar, a referência passa a ser esta mesma medida: enquanto o
      // preview entregar o mesmo formato, a diferença é zero e não há recaptura.
      const previous = Number(geometryRef.current)
      geometryRef.current = String(aspect)
      if (previous && Math.abs(aspect - previous) / previous > 0.02) {
        infoLog('capture', 'formato da fonte mudou; recapturando', {
          from: Number(previous.toFixed(3)),
          to: Number(aspect.toFixed(3)),
        })
        void refit()
      }
    }

    // Espera a janela parar de mudar de tamanho: entrar/sair da tela cheia mexe no tamanho
    // em vários passos e cada recaptura no meio do caminho reiniciava o vídeo.
    let timer = 0
    const onResize = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(check, 400)
    }

    element.addEventListener('resize', onResize)
    // Stream novo = metadados novos: refaz a referência com o formato que o preview passou
    // a mostrar, sem passar por getSettings().
    element.addEventListener('loadedmetadata', adopt)
    adopt()
    check()
    return () => {
      window.clearTimeout(timer)
      element.removeEventListener('resize', onResize)
      element.removeEventListener('loadedmetadata', adopt)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localStream])

  // A captura de janela no Windows (Windows Graphics Capture) só enxerga o que o DWM
  // compõe. Um jogo em tela cheia exclusiva apresenta direto no monitor, então a track
  // continua "ao vivo" mas sem frames novos: quem assiste vê a última imagem congelada.
  // Nenhuma API de usuário resolve isso (nem OBS nem Discord capturam FSE sem injetar
  // código no jogo) — o que dá é avisar e voltar sozinho quando o jogo sair do modo.
  //
  // O teste é sobre os frames do ENCODER (framesEncoded dos senders), não sobre o preview:
  // com a janela do Sinal atrás do jogo o navegador para de compor o <video> e ele parece
  // parado mesmo com o espectador recebendo imagem normalmente — isso dava alarme falso.
  useEffect(() => {
    const current = sentRef.current
    // Espectador entrou ou saiu: recomeça a contagem para não acusar congelamento no
    // primeiro segundo de quem acabou de conectar.
    if (stats.connectedPeers !== current.peers) current.changedAt = performance.now()
    current.peers = stats.connectedPeers
    // Com tela no ar é ela que decide o congelamento: o PiP da câmera pode seguir
    // andando sem esconder uma tela parada.
    const frames = localStream ? stats.screenFrames : stats.sentFrames
    if (frames !== current.frames) {
      current.frames = frames
      current.changedAt = performance.now()
    }
  }, [stats, localStream])

  useEffect(() => {
    sentRef.current.changedAt = performance.now()
    if (!sharing) {
      setFrozen(false)
      return
    }

    const timer = window.setInterval(() => {
      const current = sentRef.current
      // Sem espectador conectado não há frames para contar: não é congelamento.
      const isStalled = current.peers > 0 && performance.now() - current.changedAt > 4000
      if (isStalled) incrementMetric('capture.frozenSamples')
      setFrozen((previous) => (previous === isStalled ? previous : isStalled))
    }, 500)

    return () => {
      window.clearInterval(timer)
      setFrozen(false)
    }
  }, [sharing])

  // Quem abre o link está em outra máquina: o endereço tem que ser o IPv4 da rede
  // local, senão o convidado recebe um 127.0.0.1 que só existe no PC do anfitrião.
  useEffect(() => {
    if (!youAreOwner || !window.sinal?.lanInfo) return
    let cancelled = false
    void window.sinal
      .lanInfo()
      .then((info) => {
        if (cancelled || !info?.addresses?.length) return
        setLan({ host: info.addresses[0], port: info.port || Number(location.port) || 8787 })
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [youAreOwner])

  // Com a sinalização publicada configurada, o convite é a página do Render — serve
  // para qualquer rede. O link da LAN fica como atalho para quem está no mesmo Wi-Fi.
  const publicUrl = publicAppUrl()
  const lanLink = lan ? `http://${lan.host}:${lan.port}${location.pathname}#/sala/${code}` : null
  const viewerLink = publicUrl
    ? `${publicUrl}/#/sala/${code}`
    : (lanLink ?? `${location.origin}${location.pathname}#/sala/${code}`)

  // Microfone de cada peer que está no ar: uma track própria, com o volume do seu
  // controle no dock (sem ele, a voz chegaria e ninguém acharia onde ajustar).
  const peerMics = new Map<string, { stream: MediaStream; client: string }>()
  for (const peer of peers) {
    if (!peer.live) continue
    const remote = remoteStreams.get(peer.id)
    // Track viva não é microfone aberto: quando a pessoa desliga o mic, a m-line
    // continua de pé e só o `muted` diz que não chega voz. Sem esta checagem o
    // ponto ao lado do nome ficava verde com o microfone fechado.
    if (!remote || !hasAudibleAudio(remote.mic)) continue
    peerMics.set(peer.id, { stream: remote.mic, client: peer.client ?? peer.name })
  }

  // Faixa "Na sala": você e todo mundo na sala, com o estado do microfone. O nome é
  // também o controle do volume da voz de cada pessoa.
  const members = [
    {
      key: 'self',
      name,
      self: true,
      micClient: 'self',
      // O ganho do próprio mic vale mesmo desligado: é uma preferência salva e passa a
      // valer quando ele abrir.
      micAvailable: true,
      micOn: audio.micOn,
    },
    ...peers.map((peer) => ({
      key: peer.id,
      name: peer.name,
      self: false,
      micClient: peer.client ?? peer.name,
      micAvailable: peerMics.has(peer.id),
      micOn: peerMics.has(peer.id),
    })),
  ]

  // Quem está com o cartão de ganho aberto (só existe um, fora da lista do dock).
  const gainMember = gainMenu ? (members.find((member) => member.key === gainMenu.key) ?? null) : null
  const gainValue = gainMember ? (gainMember.self ? micGain : (gains[gainMember.micClient]?.gain ?? 1)) : 1

  // O cartão abre logo abaixo do nome clicado. Como ele vive no body, as coordenadas
  // são de tela: dentro do dock a rolagem horizontal da lista o cortava (aparecia só
  // uma barra de rolagem no lugar do controle).
  function openGainMenu(element: HTMLElement, key: string) {
    const rect = element.getBoundingClientRect()
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - 198))
    setGainMenu((open) => (open?.key === key ? null : { key, left, top: rect.bottom + 10 }))
  }

  // O volume muda no botão de mudo e no slider: os dois passam por aqui, que é o
  // único lugar que grava. A chave é o client de quem transmite.
  function changeVolume(key: string, volume: number, last: number) {
    setVolumes((current) => {
      const next = { ...current, [key]: { volume, last } }
      writeVolumes(next)
      return next
    })
  }

  // Ganho do microfone de outra pessoa: a chave é a mesma do volume, o armazenamento é
  // outro — silenciar a transmissão não pode mexer na voz.
  function changeGain(key: string, gain: number) {
    setGains((current) => {
      const next = { ...current, [key]: { gain } }
      writeGains(next)
      return next
    })
  }

  // Ganho do próprio microfone: muda o que os outros ouvem e fica salvo no aparelho.
  function changeMyMicGain(gain: number) {
    setMicGain(gain)
    localStorage.setItem('sinal:mic-gain', String(gain))
  }

  // Aviso passageiro no topo. O do link fica mais tempo e mostra o endereço quando o
  // clipboard é negado, para ainda dar para copiar na mão.
  function showToast(title: string, link?: string, ms = 2200) {
    window.clearTimeout(toastTimer.current)
    setToast({ title, link })
    toastTimer.current = window.setTimeout(() => setToast(null), ms)
  }

  // O convíte é o link https, o único que circula: quem não tem o app cai na sala web,
  // e quem tem é levado ao app pela própria página.
  async function copyInvite(link: string) {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
      window.clearTimeout(copiedTimer.current)
      copiedTimer.current = window.setTimeout(() => setCopied(false), 2000)
    } catch {
      showToast('Copie o link abaixo:', link, 8000)
    }
  }

  // Esconder/mostrar o próprio preview. Com ele fora, o foco também sai: o palco
  // ficaria sem a transmissão em foco.
  function toggleSelfPreview() {
    const next = !hideSelf
    setHideSelf(next)
    localStorage.setItem('sinal:ocultar-preview', next ? '1' : '0')
    if (next) setFocusedId(null)
  }

  // Modo imersivo: no desktop a janela do Electron vai para tela cheia de verdade. No
  // navegador tentamos a Fullscreen API, mas ela pode ser recusada (painel embutido,
  // permissão negada, iframe sem allowfullscreen). Nesse caso o layout imersivo entra
  // mesmo assim — some a topbar e o palco ocupa a janela — e o toast avisa que foi só
  // o layout, para não parecer que o botão não fez nada.
  async function toggleImmersive() {
    if (window.sinal?.setWindowFullscreen) {
      // Desktop: só pede. O layout imersivo (topbar some, dock fica) entra quando a
      // janela avisa que entrou em tela cheia — o retorno do pedido chega antes da
      // transição no Windows e deixava a topbar desencontrada da janela.
      const next = !(fsPending.current ?? immersive)
      fsPending.current = next
      try {
        await window.sinal.setWindowFullscreen(next)
      } catch {
        fsPending.current = null
        showToast('Não foi possível alternar a tela cheia da janela.')
      }
      return
    }

    const next = !immersive

    if (!next) {
      try {
        if (document.fullscreenElement) await document.exitFullscreen()
      } catch {
        // a janela já pode ter saído da tela cheia por conta própria
      }
      setImmersive(false)
      return
    }

    // O layout não depende de permissão nenhuma: ele entra na hora, antes de pedir a
    // tela cheia. Assim o botão nunca fica sem resposta.
    setImmersive(true)

    // A promessa do requestFullscreen pode ser recusada — e em navegador embutido ela
    // às vezes nem resolve. O prazo evita ficar esperando para sempre.
    let native = false
    try {
      const attempt = document.documentElement.requestFullscreen()
      attempt.catch(() => {})
      const timeout = new Promise<never>((_, reject) => {
        window.setTimeout(() => reject(new Error('sem tela cheia')), 1500)
      })
      await Promise.race([attempt, timeout])
      native = document.fullscreenElement === document.documentElement
    } catch {
      native = false
    }

    // Sem a tela cheia do navegador o layout imersivo continua valendo: o aviso é para
    // a janela não parecer quebrada, e não para desfazer o que já funcionou.
    if (!native) {
      showToast(
        'Este navegador não liberou a tela cheia — o vídeo e o dock ocupam a janela. Esc volta.',
        undefined,
        4200,
      )
    }
  }

  // Os controles do tile e o PiP ficam a 10px do canto. Quando o dock cobre essa
  // área, eles sobem só o necessário (`--lift`), com 8px de folga. A medida roda
  // ao abrir/fechar o dock, ao ocultá-lo, ao mudar o que está no palco e depois da
  // animação de entrada do tile (700ms).
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const measure = () => {
      const dock = dockRef.current
      const dockRect = dock && !dockHidden ? dock.getBoundingClientRect() : null
      stage.querySelectorAll<HTMLElement>('.tile-pip, .stage-tools').forEach((element) => {
        element.style.setProperty('--lift', '0px')
        if (!dockRect) return
        const rect = element.getBoundingClientRect()
        if (!rect.width || !rect.height) return
        if (rect.bottom <= dockRect.top - 8) return
        element.style.setProperty('--lift', `${Math.ceil(rect.bottom - dockRect.top + 8)}px`)
      })
    }
    measure()
    const timer = window.setTimeout(measure, 700)
    window.addEventListener('resize', measure)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('resize', measure)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dockHidden, visibleTiles.length, focusMode, immersive, hasPip])

  // O atalho de F lê o toggle do render atual (o estado `immersive` muda a cada
  // render e a janela avisa por evento).
  useEffect(() => {
    toggleImmersiveRef.current = () => void toggleImmersive()
  })

  async function toggleMaximize() {
    if (!window.sinal) return
    try {
      setMaximized(Boolean(await window.sinal.toggleMaximizeWindow()))
    } catch {
      // sem a ponte com a janela, a topbar só não muda o ícone
    }
  }

  // A lista de dispositivos só traz rótulos depois que a permissão foi dada; por isso
  // é atualizada ao abrir cada menu e depois de ligar a câmera ou o microfone.
  async function refreshDevices() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      setCameras(devices.filter((device) => device.kind === 'videoinput'))
      setMics(devices.filter((device) => device.kind === 'audioinput'))
    } catch {
      // sem lista: os menus mostram só o padrão do sistema
    }
  }

  async function startMyCamera(id = cameraId) {
    setCameraError('')
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        'A câmera precisa de uma conexão segura: no navegador ela só funciona em localhost ou no link https. No app do Sinal funciona normalmente.',
      )
      return
    }
    incrementMetric('capture.cameraAttempts')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: cameraConstraints(id) })
      const deviceId = stream.getVideoTracks()[0]?.getSettings().deviceId
      if (deviceId && deviceId !== cameraId) {
        setCameraId(deviceId)
        localStorage.setItem('sinal:camera', deviceId)
      }
      startCamera(stream)
      infoLog('capture', 'câmera iniciada', { deviceId: deviceId ?? '', tracks: stream.getTracks().length })
      void refreshDevices()
    } catch (err) {
      const failure = describeError(err)
      warnLog('capture', 'falha ao ligar a câmera', failure)
      incrementMetric('capture.cameraFailures')
      // A câmera não derruba a tela: o erro vira aviso no palco.
      setCameraError(
        failure.name === 'NotAllowedError'
          ? 'A câmera foi negada. Libere o acesso nas permissões do app e tente de novo.'
          : failure.name === 'NotReadableError'
            ? 'A câmera está em uso por outro programa. Feche-o e tente de novo.'
            : `Não foi possível ligar a câmera: ${failure.message}`,
      )
    }
  }

  function stopMyCamera() {
    setCameraError('')
    stopCamera()
  }

  // Trocar de câmera com a transmissão no ar: o sender recebe a track nova sem
  // renegociar, então quem assiste não vê o vídeo parar.
  function changeCamera(id: string) {
    setCameraId(id)
    localStorage.setItem('sinal:camera', id)
    if (cameraOn) void startMyCamera(id)
  }

  // Abrir um dos menus é a hora de atualizar a lista de dispositivos.
  useEffect(() => {
    if (shareMenu || devicesMenu) void refreshDevices()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareMenu, devicesMenu])

  // O microfone é uma captura própria: entra na mistura e pode ir ao ar sem tela nem
  // câmera, então ligar e desligar não passa pelo menu de transmissão.
  async function startMyMic(id = micId) {
    setMicError('')
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicError(
        'O microfone precisa de uma conexão segura: no navegador ele só funciona em localhost ou no link https. No app do Sinal funciona normalmente.',
      )
      return
    }
    incrementMetric('capture.micAttempts')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(id) })
      const deviceId = stream.getAudioTracks()[0]?.getSettings().deviceId
      if (deviceId && deviceId !== micId) {
        setMicId(deviceId)
        localStorage.setItem('sinal:mic', deviceId)
      }
      audio.startMic(stream)
      infoLog('capture', 'microfone iniciado', { deviceId: deviceId ?? '' })
      void refreshDevices()
    } catch (err) {
      const failure = describeError(err)
      warnLog('capture', 'falha ao ligar o microfone', failure)
      incrementMetric('capture.micFailures')
      setMicError(
        failure.name === 'NotAllowedError'
          ? 'O microfone foi negado. Libere o acesso nas permissões do app e tente de novo.'
          : failure.name === 'NotReadableError'
            ? 'O microfone está em uso por outro programa. Feche-o e tente de novo.'
            : `Não foi possível ligar o microfone: ${failure.message}`,
      )
    }
  }

  function stopMyMic() {
    setMicError('')
    audio.stopMic()
  }

  // Trocar de microfone com ele aberto: a mistura recebe a track nova e quem assiste
  // não ouve interrupção.
  function changeMic(id: string) {
    setMicId(id)
    localStorage.setItem('sinal:mic', id)
    if (audio.micOn) void startMyMic(id)
  }

  // O som da transmissão é o áudio capturado da janela. O microfone vai numa track
  // própria: no espectador, os dois têm volume separado.
  useEffect(() => {
    setAudio(localStream?.getAudioTracks()[0] ?? null)
  }, [localStream, setAudio])

  // O microfone entra e sai do ar sozinho, sem depender de tela ou câmera.
  useEffect(() => {
    setMic(audio.micOn ? audio.micTrack() : null)
  }, [audio.micOn, audio.micTrack, setMic])

  // O ganho escolhido vale para o que os outros ouvem; pode ser ajustado antes de o
  // microfone ser ligado, quando ele é aplicado na abertura.
  useEffect(() => {
    audio.setMicGain(micGain)
  }, [audio.setMicGain, micGain])

  // Publicação recusada pelo servidor (cadeado ou teto de vídeo): o microfone sai do
  // ar junto, para o ícone não ficar aceso sem nada publicado, e o aviso explica por quê.
  useEffect(() => {
    if (!denied || !audio.micOn) return
    audio.stopMic()
    setMicError(`${denied.message} O microfone foi desligado junto.`)
  }, [denied, audio.micOn, audio.stopMic])

  async function startSharing() {
    setShareError('')
    audio.clearWarning()
    infoLog('capture', 'pedido de transmissão', { desktop: Boolean(window.sinal?.isDesktop), includeAudio, audioChoice })
    incrementMetric('capture.startAttempts')
    try {
      if (window.sinal?.isDesktop) {
        const [sources, apps] = await Promise.all([
          window.sinal.listSources(),
          window.sinal.listAudioProcesses().catch(() => [] as AudioProcess[]),
        ])
        debugLog('capture', 'fontes listadas', { sources: sources.length, audioApps: apps.length })
        setAudioApps(apps)
        setPicker(sources)
        return
      }
      const captured = await navigator.mediaDevices.getDisplayMedia({
        video: captureVideoFor(prefs.quality),
        audio: CAPTURE_AUDIO,
      })
      infoLog('capture', 'captura do navegador pronta', {
        video: describeVideoTrack(captured),
        audio: describeAudioTracks(captured),
      })
      if (includeAudio && captured.getAudioTracks().length === 0) {
        audio.setWarning(
          'A transmissão saiu sem áudio: marque "compartilhar o som da aba" na janela do navegador e use "Alterar janela" para escolher de novo com som.',
        )
      }
      publish(audio.boost(captured))
    } catch (err) {
      const failure = describeError(err)
      warnLog('capture', 'falha ao iniciar a transmissão', failure)
      incrementMetric('capture.failures')
      if (failure.name !== 'NotAllowedError') setShareError(`Não foi possível capturar a tela: ${failure.message}`)
    }
  }

  async function confirmSource(source: CaptureSource) {
    setPicker(null)
    if (!window.sinal) return
    // Já transmitindo: a escolha troca a fonte que está no ar em vez de publicar
    // de novo. replaceCapture acerta os senders sem renegociar, então quem assiste
    // não vê o vídeo parar.
    const changing = sharing
    try {
      const stream = await audio.captureSelection(source.id, source.name)
      if (changing) {
        replaceCapture(stream)
        infoLog('capture', 'fonte da transmissão alterada', {
          source: source.name,
          video: describeVideoTrack(stream),
        })
        showToast(`Transmitindo: ${source.name}`)
      } else {
        publish(stream)
        infoLog('capture', 'transmissão publicada', { source: source.name, video: describeVideoTrack(stream) })
      }
      sourceIdRef.current = source.id
      sourceNameRef.current = source.name
    } catch (err) {
      const failure = describeError(err)
      incrementMetric('capture.failures')
      if (failure.name !== 'NotAllowedError') setShareError(`Não foi possível capturar a tela: ${failure.message}`)
      // A captura nova libera a cadeia de áudio antiga antes de abrir; se ela falhar,
      // o vídeo continua mas o som pode ter ficado para trás. Volta para a fonte que
      // estava no ar, sem interromper a transmissão.
      if (changing) void restoreSource()
    }
  }

  // Reabre a captura da fonte atual. Usada quando a troca de janela falhou depois de
  // já ter descartado o áudio da transmissão em andamento.
  async function restoreSource() {
    const sourceId = sourceIdRef.current
    const sourceName = sourceNameRef.current
    if (!sourceId) return
    try {
      const stream = await audio.captureSelection(sourceId, sourceName)
      replaceCapture(stream)
      infoLog('capture', 'captura anterior restaurada', { source: sourceName })
    } catch (err) {
      warnLog('capture', 'não foi possível restaurar a captura anterior', describeError(err))
    }
  }

  // "Alterar janela": abre o mesmo seletor. No desktop a troca mantém a transmissão
  // (e os espectadores) no ar; no navegador, o seletor é o do próprio navegador.
  async function openSourcePickerForChange() {
    setShareMenu(false)
    setShareError('')
    // Uma recaptura de reenquadramento em andamento disputaria a mesma track.
    if (refitBusyRef.current) {
      showToast('Aguarde um instante: a captura está sendo reenquadrada.')
      return
    }
    if (!window.sinal?.isDesktop) {
      await changeSourceOnWeb()
      return
    }
    try {
      const [sources, apps] = await Promise.all([
        window.sinal.listSources(),
        window.sinal.listAudioProcesses().catch(() => [] as AudioProcess[]),
      ])
      audio.clearWarning()
      setAudioApps(apps)
      setPicker(sources)
    } catch (err) {
      warnLog('capture', 'falha ao listar fontes para troca', describeError(err))
      showToast('Não foi possível listar as janelas agora.')
    }
  }

  async function changeSourceOnWeb() {
    try {
      const captured = await navigator.mediaDevices.getDisplayMedia({
        video: captureVideoFor(prefs.quality),
        audio: CAPTURE_AUDIO,
      })
      if (includeAudio && captured.getAudioTracks().length === 0) {
        audio.setWarning(
          'A transmissão saiu sem áudio: marque "compartilhar o som da aba" na janela do navegador e troque de novo.',
        )
      }
      replaceCapture(audio.boost(captured))
      showToast('Janela alterada.')
    } catch (err) {
      const failure = describeError(err)
      warnLog('capture', 'falha ao alterar a janela', failure)
      if (failure.name !== 'NotAllowedError') showToast('Não foi possível alterar a janela.')
    }
  }

  async function refit() {
    const sourceId = sourceIdRef.current
    if (!sourceId || !window.sinal?.isDesktop) return
    // Uma recaptura por vez: a track é trocada no fim, então duas em paralelo deixavam
    // a segunda sobrescrevendo a primeira e quem assistia via a imagem parar por segundos.
    if (refitBusyRef.current) return
    const now = Date.now()
    if (now - lastRefitRef.current < 1500) return
    // Recapturar reinicia a track (e pede keyframe novo). Se a fonte oscilar de formato,
    // isso viraria uma cascata de engasgos: depois de 3 recapturas em 10 s, para de tentar
    // até o formato ficar estável.
    const recent = refitsRef.current.filter((at) => now - at < 10_000)
    if (recent.length >= 3) {
      warnLog('capture', 'recapturas demais em 10 s; aguardando a fonte estabilizar')
      return
    }
    recent.push(now)
    refitsRef.current = recent
    lastRefitRef.current = now
    incrementMetric('capture.refits')
    // A janela mudou de formato, mas o áudio do aplicativo não depende disso:
    // recapturar só o vídeo mantém o som no ar. Refazer o caminho completo aqui
    // reiniciava a captura do processo e cortava o áudio de quem está assistindo.
    const audioTrack = localStream?.getAudioTracks()[0]
    const keepAudio = audio.modeRef.current.kind === 'app' && audioTrack?.readyState === 'live' ? audioTrack : null
    // Marca antes do primeiro await: daqui até o finally, qualquer pedido novo cai aqui.
    refitBusyRef.current = true
    try {
      if (keepAudio) {
        // O nome vai junto: o id de uma janela deixa de existir quando o app recria o
        // próprio HWND (alternar de janela), e sem ele a recaptura perdia a fonte.
        await window.sinal?.selectSource(sourceId, false, sourceNameRef.current)
        const video = await navigator.mediaDevices.getDisplayMedia({ video: captureVideoFor(prefs.quality), audio: false })
        const videoTrack = video.getVideoTracks()[0]
        if (!videoTrack) return
        replaceCapture(new MediaStream([videoTrack, keepAudio]))
        infoLog('capture', 'recaptura só do vídeo (áudio mantido)', { video: describeVideoTrack(video) })
        return
      }
      const stream = await audio.captureSelection(sourceId, sourceNameRef.current)
      replaceCapture(stream)
      infoLog('capture', 'recaptura completa', { video: describeVideoTrack(stream) })
    } catch (err) {
      warnLog('capture', 'recaptura falhou; seguindo com a captura atual', describeError(err))
    } finally {
      refitBusyRef.current = false
    }
  }

  // A janela compartilhada mudou de formato: o processo principal avisa para
  // recapturar antes que a imagem chegue cortada em quem está assistindo.
  useEffect(() => {
    refitRef.current = () => {
      void refit()
    }
  })

  useEffect(() => {
    if (!window.sinal?.onRefit) return
    return window.sinal.onRefit(() => refitRef.current())
  }, [])

  // "Encerrar transmissão" com a câmera ligada encerra só a tela: a câmera é uma
  // captura própria e continua no ar (para desligá-la há o item dela no mesmo menu).
  // Sem tela no ar, o mesmo botão encerra a transmissão inteira.
  function stopSharing() {
    setShareMenu(false)
    infoLog('capture', 'transmissão encerrada pelo usuário', { screen: Boolean(localStream), camera: cameraOn })
    void window.sinal?.clearSource?.()
    audio.clearWarning()
    audio.release()
    if (localStream) {
      endScreen()
      return
    }
    unpublish()
  }

  function leaveRoom() {
    infoLog('room', 'saindo da sala')
    void window.sinal?.clearSource?.()
    audio.release()
    unpublish()
    location.hash = ''
  }

  useEffect(
    () => () => {
      window.clearTimeout(toastTimer.current)
      window.clearTimeout(copiedTimer.current)
    },
    [],
  )

  // Fecha os menus do dock ao clicar fora ou apertar Esc. O clique é capturado no
  // mousedown para o menu sumir antes de qualquer ação da página.
  useEffect(() => {
    if (!shareMenu && !devicesMenu && !gainMenu) return
    const onPointer = (event: MouseEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (shareMenu && shareMenuRef.current?.contains(target)) return
      if (devicesMenu && devicesMenuRef.current?.contains(target)) return
      if (gainMenu && target instanceof Element && target.closest('.dock-gain')) return
      // Clique num nome da faixa: quem decide é o clique dele. Sem isso, o mousedown
      // fecharia o cartão antes do clique poder alterná-lo.
      if (gainMenu && target instanceof Element && target.closest('.room-people')) return
      setShareMenu(false)
      setDevicesMenu(false)
      setGainMenu(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setShareMenu(false)
      setDevicesMenu(false)
      setGainMenu(null)
    }
    window.addEventListener('mousedown', onPointer)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onPointer)
      window.removeEventListener('keydown', onKey)
    }
  }, [shareMenu, devicesMenu, gainMenu])

  // Métricas de saída: alimentam o painel e deixam o relatório com números reais.
  useEffect(() => {
    if (!sharing) return
    recordMetric('capture.viewers', stats.connectedPeers)
    recordMetric('capture.outKbps', stats.outKbps)
    if (stats.capture) recordMetric('capture.videoHeight', stats.capture.height)
  }, [sharing, stats])

  const overlays = state === 'error' || state === 'closed'
  // Os dois avisos ocupam a tela inteira: o Tab fica dentro deles e o foco volta para
  // onde estava quando fecham.
  const errorDialogRef = useRef<HTMLDivElement>(null)
  const pickerDialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(errorDialogRef, {
    open: overlays,
    onClose: () => {
      location.hash = ''
    },
  })
  useDialogFocus(pickerDialogRef, { open: Boolean(picker), onClose: () => setPicker(null) })
  const liveCount = tiles.length
  // O "Padrão do sistema" fica marcado quando nenhuma câmera da lista é a salva
  // (primeira vez ou dispositivo desconectado).
  const cameraIsDefault = !cameraId || cameras.every((device) => device.deviceId !== cameraId)
  const micIsDefault = !micId || mics.every((device) => device.deviceId !== micId)

  return (
    // A classe do dock oculto desce os controles do vídeo, que ficam logo acima dele.
    <div className={`room${immersive ? ' immersive' : ''}${dockHidden ? ' dock-hidden' : ''}`}>
      {!immersive && (
        <header className="topbar">
          <div className="topbar-left">
            <Logo />
            <button
              type="button"
              className="room-pill"
              onClick={() => void copyInvite(viewerLink)}
              title="Copiar o link da sala"
              aria-label={copied ? `Link da sala copiado: ${code}` : `Copiar o link da sala ${code}`}
            >
              <span className="room-pill-code">{copied ? 'Copiado' : code}</span>
              <span className="room-pill-copy" aria-hidden="true">
                {copied ? (
                  <svg viewBox="0 0 24 24" width="13" height="13">
                    <path
                      d="M5 12.5l4.5 4.5L19 7.5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" width="13" height="13">
                    <rect
                      x="9"
                      y="9"
                      width="11"
                      height="11"
                      rx="2.2"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                    />
                    <path
                      d="M15 6.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h.5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                    />
                  </svg>
                )}
              </span>
            </button>
          </div>

          <div className="topbar-right">
            {friends && onInvite && <InviteFriendsMenu friends={friends} onInvite={onInvite} />}

            {window.sinal?.isDesktop && (
              <div className="window-controls">
                <button type="button" onClick={() => void window.sinal?.minimizeWindow()} aria-label="Minimizar">
                  <svg viewBox="0 0 12 12" aria-hidden="true">
                    <path d="M3 6h6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={() => void toggleMaximize()}
                  aria-label={maximized ? 'Restaurar' : 'Maximizar'}
                >
                  <svg viewBox="0 0 12 12" aria-hidden="true">
                    {maximized ? (
                      <path d="M3.4 4.6h4v4h-4zM4.6 3.4h4v4" fill="none" stroke="currentColor" strokeWidth="1.1" />
                    ) : (
                      <rect x="3" y="3" width="6" height="6" fill="none" stroke="currentColor" strokeWidth="1.1" />
                    )}
                  </svg>
                </button>
                <button
                  type="button"
                  className="window-close"
                  onClick={() => void window.sinal?.closeWindow()}
                  aria-label="Fechar"
                >
                  <svg viewBox="0 0 12 12" aria-hidden="true">
                    <path
                      d="M3.4 3.4l5.2 5.2M8.6 3.4L3.4 8.6"
                      stroke="currentColor"
                      strokeWidth="1.2"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              </div>
            )}
          </div>
        </header>
      )}

      {/* O convite é um link só: a sala web atende quem não tem o app instalado, e o
          botão é o caminho que o navegador não bloqueia (o clique é o gesto). */}
      {!window.sinal && !immersive && (
        <div className="app-hint">
          <span>Você está vendo pelo navegador.</span>
          {/* Sair da sala ao chamar o app: a aba deixaria a mesma pessoa conectada duas
              vezes, uma aqui e outra no app. */}
          <a
            className="button ghost small"
            href={appInviteLink(code)}
            onClick={(event) => {
              // A navegação é disparada aqui e não pelo padrão do link: sair da sala
              // desmonta este botão, e o clique cancelaria a abertura do app.
              event.preventDefault()
              onOpenInApp()
              location.href = appInviteLink(code)
            }}
          >
            Abrir no Sinal
          </a>
        </div>
      )}

      {/* A faixa diz quem está na sala e quem tem microfone aberto; o dock fica só
          com as ações. No modo imersivo ela sai, como a topbar. */}
      {!immersive && (
        <div className="room-people" aria-label="Pessoas na sala">
          <span className="room-people-label">Na sala</span>
          {members.map((member) => (
            <button
              key={member.key}
              type="button"
              className={`room-people-who${member.micOn ? '' : ' is-muted'}`}
              onClick={(event) => openGainMenu(event.currentTarget, member.key)}
              onContextMenu={(event) => {
                event.preventDefault()
                openGainMenu(event.currentTarget, member.key)
              }}
              title={`Volume do microfone de ${member.name}`}
              aria-label={`Volume do microfone de ${member.name}${member.micOn ? '' : ' (sem áudio)'}`}
            >
              {member.name}
              {member.self && <em>(você)</em>}
              <i aria-hidden="true" />
            </button>
          ))}
        </div>
      )}

      <main className="stage" ref={stageRef}>
        {/* A grade conta só o que aparece: com o preview próprio oculto, um tile não
            pode ficar ocupando meia tela. */}
        <div
          className={`stage-grid${visibleTiles.length > 1 ? ' multi' : ''}${focusMode ? ' focused' : ''}${
            hideOwn && visibleTiles.length > 1 ? ' no-self' : ''
          }`}
        >
          {visibleTiles.map((tile) => {
            const isFocused = tile.id === focused
            const saved = volumes[tile.client]
            return (
              <StageTile
                key={tile.id}
                stream={tile.stream}
                camera={tile.camera}
                mirror={tile.self && tile.cameraOnly}
                cameraOnly={tile.cameraOnly}
                name={tile.name}
                self={tile.self}
                voice={tile.self ? audio.micOn : peerMics.has(tile.id)}
                volume={saved?.volume ?? VOLUME_START}
                lastVolume={saved?.last ?? 1}
                onVolumeChange={(volume, last) => changeVolume(tile.client, volume, last)}
                onToggleFocus={() => setFocusedId(isFocused ? null : tile.id)}
                onHideSelf={tile.self ? toggleSelfPreview : undefined}
                videoRef={tile.self ? videoRef : undefined}
                focused={focusMode && isFocused}
                focusable={tiles.length > 1}
              />
            )
          })}

          {/* Você transmite e o preview está oculto: a espera seria mentira. */}
          {tiles.length > 0 && visibleTiles.length === 0 && (
            <div className="waiting">
              <h2>Seu preview está oculto</h2>
              <p>Sua transmissão continua no ar: quem está na sala segue vendo a sua tela.</p>
              <button type="button" className="button ghost" onClick={toggleSelfPreview}>
                Mostrar meu preview
              </button>
            </div>
          )}

          {tiles.length === 0 && (
            <div className="waiting">
              <div className="waiting-pulse" aria-hidden="true" />
              <h2>{liveCount > 0 ? 'Conectando ao vídeo…' : youAreOwner ? 'Sua sala está pronta' : 'Aguardando transmissão'}</h2>
              <p>
                {liveCount > 0
                  ? 'A imagem de quem está transmitindo está a caminho.'
                  : youAreOwner
                    ? 'Mande o link para os amigos. Quando alguém transmitir, a tela aparece aqui.'
                    : 'Quando alguém começar a transmitir, a tela aparece aqui. Você também pode começar quando ninguém estiver no ar.'}
              </p>
              {/* A sala vazia é o momento em que a pessoa precisa de uma ação, não de uma
                  frase. O convite pelo link fica grande e o de amigo aparece quando há
                  conta; sem nada no palco, um vazio preto não mostra o que fazer. */}
              {liveCount === 0 && youAreOwner && (
                <div className="waiting-actions">
                  <button type="button" className="button primary large" onClick={() => void copyInvite(viewerLink)}>
                    {copied ? 'Link copiado' : 'Copiar link para convidar'}
                  </button>
                  {friends && onInvite && <InviteFriendsMenu friends={friends} onInvite={onInvite} />}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Com outras transmissões no palco, o caminho de volta fica no canto: o
            botão de esconder vive no tile, que saiu da grade. */}
        {hideOwn && visibleTiles.length > 0 && (
          <button
            type="button"
            className="button ghost small stage-preview-toggle"
            onClick={toggleSelfPreview}
            title="Mostrar meu preview"
          >
            <EyeOffIcon />
            Mostrar meu preview
          </button>
        )}

        {/* Avisos flutuam sobre a imagem: não roubam altura do palco. */}
        {(shareError || cameraError || micError || (sharing && (audioWarning || frozen))) && (
          <div className="stage-alerts">
            {shareError && <p className="stage-alert">{shareError}</p>}
            {cameraError && <p className="stage-alert">{cameraError}</p>}
            {micError && <p className="stage-alert">{micError}</p>}
            {sharing && audioWarning && <p className="stage-alert">{audioWarning}</p>}
            {sharing && frozen && (
              <p className="stage-alert">
                Quem está assistindo parou de receber imagem. Se o jogo está em{' '}
                <strong>tela cheia exclusiva</strong>, o Windows não entrega essa imagem para a captura de
                janela (só o modo <strong>janela sem bordas</strong> é capturável). Coloque o jogo nesse modo e
                a imagem volta sozinha; se não voltar, encerre e transmita de novo.
              </p>
            )}
          </div>
        )}
      </main>

      <footer className={`dock${dockHidden ? ' is-hidden' : ''}`} ref={dockRef}>
        {/* Volume do microfone do nome clicado na faixa "Na sala" (inclusive o
            próprio): muda o ganho da voz sem tocar no som da transmissão. Desenhado
            no body e preso à tela para a faixa não cortar o cartão. */}
        {gainMenu &&
          gainMember &&
          createPortal(
            <div
              className="dock-gain"
              style={{ left: gainMenu.left, top: gainMenu.top }}
              role="dialog"
              aria-label={`Volume do microfone de ${gainMember.name}`}
            >
              {gainMember.micAvailable ? (
                <>
                  {/* Uma linha só: microfone, slider e porcentagem. O nome fica no
                      rótulo de acessibilidade, que o cartão já mostra no clique. */}
                  <span className="dock-gain-mic">
                    <MicIcon />
                  </span>
                  <input
                    type="range"
                    className="dock-gain-slider"
                    min={0}
                    max={GAIN_MAX}
                    step={0.05}
                    value={gainValue}
                    aria-label={`Volume do microfone de ${gainMember.name}`}
                    onChange={(event) => {
                      const next = Number(event.target.value)
                      if (gainMember.self) changeMyMicGain(next)
                      else changeGain(gainMember.micClient, next)
                    }}
                  />
                  <span className="dock-gain-value">{Math.round(gainValue * 100)}%</span>
                </>
              ) : (
                <span className="dock-gain-empty">
                  {gainMember.self ? 'Ligue o microfone para ajustar o ganho.' : 'Sem microfone no ar.'}
                </span>
              )}
            </div>,
            document.body,
          )}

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
          {/* Câmera e microfone: cada ícone liga/desliga. O chevron único ao lado
              abre as duas listas de dispositivos, para cima, por cima do vídeo. */}
          <button
            type="button"
            className={`dock-icon${cameraOn ? ' is-on' : ''}`}
            onClick={() => (cameraOn ? stopMyCamera() : void startMyCamera())}
            title={cameraOn ? 'Desligar câmera' : 'Ligar câmera'}
            aria-label={cameraOn ? 'Desligar câmera' : 'Ligar câmera'}
            aria-pressed={cameraOn}
          >
            <CameraIcon />
          </button>
          <button
            type="button"
            className={`dock-icon${audio.micOn ? ' is-on' : ''}`}
            onClick={() => (audio.micOn ? stopMyMic() : void startMyMic())}
            title={audio.micOn ? 'Desligar microfone' : 'Ligar microfone'}
            aria-label={audio.micOn ? 'Desligar microfone' : 'Ligar microfone'}
            aria-pressed={audio.micOn}
          >
            <MicIcon />
          </button>
          <div className="dock-menu-wrap" ref={devicesMenuRef}>
            <button
              type="button"
              className="dock-more"
              onClick={() => setDevicesMenu((open) => !open)}
              title="Câmera e microfone"
              aria-label="Escolher câmera e microfone"
              aria-haspopup="menu"
              aria-expanded={devicesMenu}
            >
              <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
                <path
                  d="M7 9.5l5 5 5-5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            {devicesMenu && (
              <div className="dock-menu" role="menu" aria-label="Câmera e microfone">
                <span className="dock-menu-heading">Câmera</span>
                {cameras.length === 0 ? (
                  <span className="dock-menu-empty">Nenhuma câmera encontrada</span>
                ) : (
                  <>
                    <button
                      type="button"
                      role="menuitemradio"
                      className="dock-menu-item"
                      aria-checked={cameraIsDefault}
                      onClick={() => changeCamera('')}
                    >
                      <span className="dock-menu-label">Padrão do sistema</span>
                    </button>
                    {cameras.map((device, index) => (
                      <button
                        key={device.deviceId || index}
                        type="button"
                        role="menuitemradio"
                        className="dock-menu-item"
                        aria-checked={device.deviceId === cameraId}
                        onClick={() => changeCamera(device.deviceId)}
                      >
                        <span className="dock-menu-label">{device.label || `Câmera ${index + 1}`}</span>
                      </button>
                    ))}
                  </>
                )}
                <span className="dock-menu-heading">Microfone</span>
                {mics.length === 0 ? (
                  <span className="dock-menu-empty">Nenhum microfone encontrado</span>
                ) : (
                  <>
                    <button
                      type="button"
                      role="menuitemradio"
                      className="dock-menu-item"
                      aria-checked={micIsDefault}
                      onClick={() => changeMic('')}
                    >
                      <span className="dock-menu-label">Padrão do sistema</span>
                    </button>
                    {mics.map((device, index) => (
                      <button
                        key={device.deviceId || index}
                        type="button"
                        role="menuitemradio"
                        className="dock-menu-item"
                        aria-checked={device.deviceId === micId}
                        onClick={() => changeMic(device.deviceId)}
                      >
                        <span className="dock-menu-label">{device.label || `Microfone ${index + 1}`}</span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>

          <div className="dock-sep" />

          {/* Transmitir mora no dock: o botão inicia e encerra a tela; o chevron
              abre "Alterar janela" sem interromper a transmissão. */}
          <div className="dock-menu-wrap" ref={shareMenuRef}>
            <button
              type="button"
              className={`dock-share${localStream ? ' is-live' : ''}`}
              onClick={() => (localStream ? stopSharing() : void startSharing())}
              title={localStream ? 'Parar de transmitir a tela' : 'Transmitir minha tela'}
              aria-label={localStream ? 'Parar de transmitir a tela' : 'Transmitir minha tela'}
              aria-pressed={Boolean(localStream)}
            >
              <ScreenIcon />
              <span>{localStream ? 'Parar' : 'Transmitir'}</span>
            </button>
            {localStream && (
              <button
                type="button"
                className="dock-more is-share"
                onClick={() => setShareMenu((open) => !open)}
                title="Trocar a tela transmitida"
                aria-label="Trocar a tela transmitida"
                aria-haspopup="menu"
                aria-expanded={shareMenu}
              >
                <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
                  <path
                    d="M7 9.5l5 5 5-5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            )}
            {shareMenu && (
              <div className="dock-menu" role="menu" aria-label="Transmissão">
                <button
                  type="button"
                  role="menuitem"
                  className="dock-menu-item"
                  onClick={() => {
                    setShareMenu(false)
                    void openSourcePickerForChange()
                  }}
                >
                  <span className="dock-menu-label">Alterar janela</span>
                </button>
              </div>
            )}
          </div>

          <div className="dock-sep" />

          <button
            type="button"
            className="dock-icon"
            onClick={() => void toggleImmersive()}
            title={immersive ? 'Sair da tela cheia (F)' : 'Tela cheia (F)'}
            aria-label={immersive ? 'Sair da tela cheia (atalho F)' : 'Tela cheia (atalho F)'}
          >
            {immersive ? <CollapseIcon /> : <ExpandIcon />}
          </button>

          <div className="dock-sep" />

          <button type="button" className="dock-icon danger" onClick={leaveRoom} title="Sair da sala" aria-label="Sair da sala">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <path
                d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 8l-4 4 4 4M6 12h9"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
      </footer>

      {/* A voz de cada pessoa toca fora do vídeo: o volume dela não se mistura com o
          som da transmissão. */}
      {[...peerMics].map(([id, mic]) => (
        <RemoteAudio key={`mic-${id}`} stream={mic.stream} volume={gains[mic.client]?.gain ?? 1} />
      ))}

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
          <span>{toast.title}</span>
          {toast.link && <code>{toast.link}</code>}
        </div>
      )}

      {debugOpen && (
        <DebugPanel
          code={code}
          state={state}
          stats={stats}
          viewerStats={viewerStats}
          peers={peers}
          localStream={localStream}
          sharing={sharing}
          onClose={() => setDebugOpen(false)}
        />
      )}

      {overlays && (
        <div className="overlay">
          <div className="card narrow" ref={errorDialogRef} role="dialog" aria-modal="true" tabIndex={-1}>
            <h2>{state === 'closed' ? 'Sala encerrada' : 'Não deu para entrar'}</h2>
            <p className="muted">
              {state === 'closed'
                ? 'O anfitrião saiu ou fechou a transmissão da sala.'
                : error ?? 'Sala não encontrada. Confira o link recebido.'}
            </p>
            <button className="button primary" onClick={() => (location.hash = '')}>
              Voltar ao início
            </button>
          </div>
        </div>
      )}

      {picker && (
        <div className="overlay">
          <div
            className="card wide"
            ref={pickerDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={localStream ? 'Para qual janela você quer trocar?' : 'O que você quer transmitir?'}
            tabIndex={-1}
          >
            <h2>{localStream ? 'Para qual janela você quer trocar?' : 'O que você quer transmitir?'}</h2>
            <p className="muted">
              {localStream
                ? 'A troca não interrompe a transmissão: quem está assistindo passa a ver a nova janela assim que a captura começar. O áudio acompanha a nova escolha abaixo.'
                : 'Escolha a tela ou a janela do jogo. O som vem só do aplicativo escolhido abaixo: quem assiste não ouve o resto do PC nem a call. Janelas minimizadas não aparecem: restaure a janela para ela entrar na lista.'}
            </p>

            <div className="sources">
              {picker.map((source) => (
                <button key={source.id} className="source" onClick={() => confirmSource(source)}>
                  {source.thumbnail ? (
                    <img src={source.thumbnail} alt="" />
                  ) : (
                    <div className="source-fallback">Sem prévia</div>
                  )}
                  <span>{source.name}</span>
                </button>
              ))}
              {picker.length === 0 && <p className="muted">Nenhuma tela disponível para capturar.</p>}
            </div>

            <label className="checkbox">
              <input
                type="checkbox"
                checked={includeAudio}
                onChange={(event) => setIncludeAudio(event.target.checked)}
              />
              <span>Incluir áudio na transmissão</span>
            </label>

            {includeAudio && (
              <label className="audio-pick">
                <span>Áudio de</span>
                <select value={audioChoice} onChange={(event) => setAudioChoice(event.target.value)}>
                  <option value="auto">Automático (o aplicativo da janela)</option>
                  {audioApps.map((app) => (
                    <option key={app.pid} value={String(app.pid)}>
                      {app.name}
                    </option>
                  ))}
                  <option value="system">Todo o som do sistema</option>
                  <option value="none">Nada (só a imagem)</option>
                </select>
              </label>
            )}

            {includeAudio && audioApps.length === 0 && (
              <p className="muted">
                Nenhum aplicativo tocando som agora. Se a janela estiver em pause, pode transmitir assim mesmo: o
                som entra quando ela voltar a tocar.
              </p>
            )}

            <div className="picker-actions">
              <button className="button ghost" onClick={() => setPicker(null)}>
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
