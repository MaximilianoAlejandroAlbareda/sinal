import { useEffect, useRef, useState } from 'react'
import { publicAppUrl } from '../lib/signaling'
import { boostAudio, type AudioChain } from '../lib/audio'
import { startProcessAudio, type ProcessAudio } from '../lib/processAudio'
import { useRoom } from '../lib/useRoom'
import type { AudioProcess, CaptureSource } from '../env'
import { Logo } from './Home'

type Props = { code: string; isOwner: boolean }

// Um transmissor na sala: o seu preview ou o de outra pessoa.
// client é o identificador estável de quem transmite (o do sessionStorage), não o id
// da conexão: é ele que indexa o volume.
type Tile = { id: string; stream: MediaStream; name: string; client: string; self: boolean }

// Volume de cada transmissão, guardado pelo identificador estável de quem transmite.
// O id da conexão não serve: muda a cada reconexão. O nome também não: duas pessoas
// podem escolher o mesmo (dividindo o som) e quem troca de nome perdia o ajuste.
// O tile é remontado quando aquela transmissão cai e volta (watchdog de stalled,
// reconexão com ids novos, live:false/live:true); com o estado dentro dele o mudo se
// perdia e o som voltava a 100%. Fica no sessionStorage porque o mudo é da sessão:
// fechar o app devolve o som ao normal.
//   volume: o que toca agora (0 = mudo)
//   last:   o último volume > 0 usado, para "Ativar som" voltar nele
type Volume = { volume: number; last: number }
type Volumes = Record<string, Volume>

const VOLUME_KEY = 'sinal:volume'

// O storage é entrada não confiável: um valor fora de 0..1 (ou um JSON antigo) viraria
// NaN em <video>.volume, que lança em vez de silenciar.
function readVolume(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.min(1, Math.max(0, value))
}

function readVolumes(): Volumes {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(VOLUME_KEY) ?? '{}')
    if (!parsed || typeof parsed !== 'object') return {}
    const volumes: Volumes = {}
    for (const [key, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue
      const record = entry as Record<string, unknown>
      const volume = readVolume(record.volume)
      if (volume === null) continue
      const last = readVolume(record.last)
      volumes[key] = { volume, last: last ? last : 1 }
    }
    return volumes
  } catch {
    return {}
  }
}

function writeVolumes(volumes: Volumes) {
  try {
    sessionStorage.setItem(VOLUME_KEY, JSON.stringify(volumes))
  } catch {
    // sem storage o volume continua valendo nesta montagem
  }
}

// Iniciais do avatar do dock: até duas letras, como no mockup.
function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
}

// De onde vem o som transmitido: um aplicativo específico (o do que está sendo
// compartilhado), a saída toda do Windows, ou nada.
type AudioMode = { kind: 'app'; pid: number } | { kind: 'system' } | { kind: 'none' }

// resizeMode: 'none' pede para o navegador não encaixar a fonte num tamanho fixo.
// Sem isso, quando a janela capturada muda de formato (ex.: vídeo em tela cheia) o
// Chromium recorta a imagem para caber no enquadramento antigo — some a parte de baixo.
const CAPTURE_VIDEO = { frameRate: { ideal: 60, max: 60 }, resizeMode: 'none' } as unknown as MediaTrackConstraints

// Áudio do sistema não é voz: os filtros de voz do Chromium (cancela eco, corta
// ruído, ajusta ganho) abafam música e som de jogo. Pedimos a captura crua.
const CAPTURE_AUDIO = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: 2,
} as unknown as MediaTrackConstraints

export default function Room({ code, isOwner }: Props) {
  const [name, setName] = useState(() => localStorage.getItem('sinal:nome') ?? '')
  const [draft, setDraft] = useState('')

  if (!name) {
    return (
      <div className="home">
        <div className="home-bg" aria-hidden="true" />
        {/* Mesma faixa de arrasto da tela inicial: aqui ainda não há topbar. */}
        <div className="home-drag" aria-hidden="true" />
        <div className="card gate">
          <Logo />
          <h2>Entrando na sala {code}</h2>
          <p className="muted">Como você quer aparecer para o pessoal?</p>
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && draft.trim()) {
                localStorage.setItem('sinal:nome', draft.trim().slice(0, 24))
                setName(draft.trim().slice(0, 24))
              }
            }}
            placeholder="Seu nome"
            maxLength={24}
            autoFocus
          />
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

  return <RoomView code={code} name={name} isOwner={isOwner} />
}

// isOwner aqui é o criador da sala (a URL dele leva ?host=1); quem está transmitindo
// agora é outra coisa: qualquer pessoa pode estar, e mais de uma ao mesmo tempo.
function RoomView({ code, name, isOwner }: { code: string; name: string; isOwner: boolean }) {
  const {
    state,
    error,
    peers,
    ownerId,
    stalled,
    remoteStreams,
    localStream,
    publish,
    unpublish,
    replaceCapture,
    selfId,
    selfClient,
    stats,
  } = useRoom(code, name, isOwner)

  const [picker, setPicker] = useState<CaptureSource[] | null>(null)
  const [includeAudio, setIncludeAudio] = useState(true)
  const [frozen, setFrozen] = useState(false)
  const [shareError, setShareError] = useState('')
  // Qual transmissão ocupa o palco (null = grade). Não persiste: recarregar ou
  // reconectar volta para a grade, como antes.
  const [focusedId, setFocusedId] = useState<string | null>(null)
  // O dock é sobreposto ao vídeo; a alça deixa escondê-lo para ver a imagem inteira.
  const [dockHidden, setDockHidden] = useState(false)
  // Modo imersivo: a janela toda em tela cheia, só vídeo e dock. No desktop quem
  // comanda é a janela do Electron; no navegador, a Fullscreen API.
  const [immersive, setImmersive] = useState(false)
  const [maximized, setMaximized] = useState(false)
  const [toast, setToast] = useState<{ title: string; link?: string } | null>(null)
  // Volume por transmissão: vive aqui para sobreviver ao remount do tile.
  const [volumes, setVolumes] = useState<Volumes>(readVolumes)
  const [lan, setLan] = useState<{ host: string; port: number } | null>(null)
  const [audioWarning, setAudioWarning] = useState('')
  const [audioApps, setAudioApps] = useState<AudioProcess[]>([])
  const [audioChoice, setAudioChoice] = useState('auto')
  const audioCheckRef = useRef<{ timer: number; ctx: AudioContext } | null>(null)
  const audioChainRef = useRef<AudioChain | null>(null)
  const processAudioRef = useRef<ProcessAudio | null>(null)
  const audioModeRef = useRef<AudioMode>({ kind: 'none' })
  const toastTimer = useRef(0)
  // Tela cheia da janela pedida e ainda não confirmada. Enquanto a janela não avisa,
  // o clique seguinte parte do pedido — e não do estado antigo —, senão dois cliques
  // seguidos pediriam a mesma coisa e a janela ficaria do lado errado.
  const fsPending = useRef<boolean | null>(null)

  const videoRef = useRef<HTMLVideoElement>(null)
  const sourceIdRef = useRef<string | null>(null)
  const sourceNameRef = useRef('')
  const geometryRef = useRef('')
  const lastRefitRef = useRef(0)
  const refitRef = useRef<() => void>(() => {})
  const sentRef = useRef({ frames: -1, changedAt: 0, peers: 0 })
  const refitsRef = useRef<number[]>([])

  // Cada transmissor na sala vira um tile: o seu preview e o de cada pessoa no ar.
  // Quando os bytes de um deles param de chegar, só o tile dele sai — a transmissão
  // (e a conexão) dos outros continua.
  const sharing = Boolean(localStream)
  const youAreOwner = selfId !== null && ownerId === selfId
  const tiles: Tile[] = []
  if (localStream) {
    tiles.push({ id: 'self', stream: localStream, name: `${name} (você)`, client: selfClient ?? name, self: true })
  }
  for (const peer of peers) {
    if (!peer.live || stalled.includes(peer.id)) continue
    const remote = remoteStreams.get(peer.id)
    // Sem track viva não há imagem: a conexão já morreu e o servidor ainda não
    // tirou a pessoa da lista. Um tile preto aqui só confundia.
    if (!remote || !remote.getVideoTracks().some((track) => track.readyState === 'live')) continue
    tiles.push({ id: peer.id, stream: remote, name: peer.name, client: peer.client ?? peer.name, self: false })
  }

  // Modo foco: uma transmissão ocupa o palco inteiro e as demais somem (e emudecem,
  // porque o <video> delas sai da árvore). `focused` deriva de `tiles`: se o tile
  // sair, a pessoa parar de transmitir ou ficar stalled, o palco volta à grade no
  // mesmo render.
  const focused = focusedId && tiles.some((tile) => tile.id === focusedId) ? focusedId : null
  const focusMode = focused !== null && tiles.length > 1
  const visibleTiles = focusMode ? tiles.filter((tile) => tile.id === focused) : tiles

  // O layout já cai para a grade sozinho, mas o estado precisa ser limpo: sem isso o
  // foco voltaria sozinho se aquele mesmo tile reaparecesse na sala.
  useEffect(() => {
    if (!focusedId) return
    if (tiles.length < 2 || !tiles.some((tile) => tile.id === focusedId)) setFocusedId(null)
  }, [focusedId, tiles])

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
      // Tela cheia de um elemento (o botão "Tela cheia" do vídeo): o navegador cuida
      // do Esc sozinho.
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
  // engasgo (troca de track + novo keyframe) sem corrigir nada.
  useEffect(() => {
    const element = videoRef.current
    if (!element || !localStream || !window.sinal) return

    const check = () => {
      if (!element.videoWidth || !element.videoHeight) return
      const aspect = element.videoWidth / element.videoHeight
      const previous = Number(geometryRef.current)
      geometryRef.current = String(aspect)
      if (previous && Math.abs(aspect - previous) / previous > 0.02) void refit()
    }

    // Espera a janela parar de mudar de tamanho: entrar/sair da tela cheia mexe no tamanho
    // em vários passos e cada recaptura no meio do caminho reiniciava o vídeo.
    let timer = 0
    const onResize = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(check, 400)
    }

    element.addEventListener('resize', onResize)
    check()
    return () => {
      window.clearTimeout(timer)
      element.removeEventListener('resize', onResize)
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
    const state = sentRef.current
    // Espectador entrou ou saiu: recomeça a contagem para não acusar congelamento no
    // primeiro segundo de quem acabou de conectar.
    if (stats.connectedPeers !== state.peers) state.changedAt = performance.now()
    state.peers = stats.connectedPeers
    if (stats.sentFrames !== state.frames) {
      state.frames = stats.sentFrames
      state.changedAt = performance.now()
    }
  }, [stats])

  useEffect(() => {
    sentRef.current.changedAt = performance.now()
    if (!sharing) {
      setFrozen(false)
      return
    }

    const timer = window.setInterval(() => {
      const state = sentRef.current
      // Sem espectador conectado não há frames para contar: não é congelamento.
      const stalled = state.peers > 0 && performance.now() - state.changedAt > 4000
      setFrozen((previous) => (previous === stalled ? previous : stalled))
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

  // Lista do dock: você e todo mundo na sala, com o selo de quem transmite.
  const members = [
    {
      key: 'self',
      name,
      tileId: localStream ? 'self' : null,
      live: sharing,
      owner: youAreOwner,
      self: true,
    },
    ...peers.map((peer) => {
      const live = peer.live && tiles.some((tile) => tile.id === peer.id)
      return {
        key: peer.id,
        name: peer.name,
        tileId: live ? peer.id : null,
        live,
        owner: peer.id === ownerId,
        self: false,
      }
    }),
  ]

  // O volume muda no botão de mudo e no slider: os dois passam por aqui, que é o
  // único lugar que grava. A chave é o client de quem transmite.
  function changeVolume(key: string, volume: number, last: number) {
    setVolumes((current) => {
      const next = { ...current, [key]: { volume, last } }
      writeVolumes(next)
      return next
    })
  }

  // Aviso passageiro no topo. O do link fica mais tempo e mostra o endereço quando o
  // clipboard é negado, para ainda dar para copiar na mão.
  function showToast(title: string, link?: string, ms = 2200) {
    window.clearTimeout(toastTimer.current)
    setToast({ title, link })
    toastTimer.current = window.setTimeout(() => setToast(null), ms)
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(viewerLink)
      showToast('Link da sala copiado!')
    } catch {
      showToast('Copie o link abaixo:', viewerLink, 8000)
    }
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

  async function toggleMaximize() {
    if (!window.sinal) return
    try {
      setMaximized(Boolean(await window.sinal.toggleMaximizeWindow()))
    } catch {
      // sem a ponte com a janela, a topbar só não muda o ícone
    }
  }

  // O loopback do Windows captura a saída padrão; se ela for um dispositivo
  // virtual (Sonar, Voicemod, NVIDIA) ou estiver sem volume, sai silêncio e o
  // espectador não ouve nada. Medir o nível logo após publicar torna isso visível.
  function checkAudio(stream: MediaStream, sourceKind?: 'app' | 'system', paused = false) {
    const running = audioCheckRef.current
    if (running) {
      window.clearInterval(running.timer)
      void running.ctx.close()
      audioCheckRef.current = null
    }

    const track = stream.getAudioTracks()[0]
    if (!track) {
      setAudioWarning('A transmissão saiu sem áudio. Marque "Incluir áudio" e transmita de novo.')
      return
    }

    // Pausado na seleção: a track já está no ar (o alvo é o processo dono da
    // janela) e o som entra quando o app voltar a tocar, sem retransmitir.
    if (paused) {
      setAudioWarning(
        'O aplicativo estava pausado. A transmissão já vai com a faixa de áudio: o som entra assim que ele voltar a tocar.',
      )
    }

    const ctx = new AudioContext()
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 2048
    ctx.createMediaStreamSource(new MediaStream([track])).connect(analyser)
    const buffer = new Float32Array(analyser.fftSize)
    const started = Date.now()
    let peak = 0

    const timer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(buffer)
      for (const value of buffer) peak = Math.max(peak, Math.abs(value))
      // O app saiu do pause: o aviso de "estava pausado" já não vale.
      if (paused && peak > 0.002) setAudioWarning('')
      if (Date.now() - started < 5000) return
      window.clearInterval(timer)
      audioCheckRef.current = null
      void ctx.close()
      const isSystem = sourceKind === 'system'
      if (isSystem && peak < 0.002) {
        setAudioWarning(
          'O áudio do sistema está saindo mudo. O Windows captura o dispositivo de saída padrão: se ele for virtual (SteelSeries Sonar, Voicemod, NVIDIA) ou estiver sem volume, os espectadores não ouvem nada. Troque a saída padrão para o fone ou a caixa e transmita de novo.',
        )
      } else if (!paused) {
        setAudioWarning('')
      }
    }, 200)

    audioCheckRef.current = { timer, ctx }
  }

  // Publica o áudio já ampliado: o que sai para os espectadores tem nível audível
  // e silêncio de verdade nas pausas, sem depender do dispositivo de saída do PC.
  function withBoostedAudio(captured: MediaStream, onSwitch?: () => void): MediaStream {
    audioChainRef.current?.dispose()
    audioChainRef.current = null
    const chain = boostAudio(captured, onSwitch)
    if (!chain) return captured
    audioChainRef.current = chain
    return new MediaStream([...captured.getVideoTracks(), ...chain.stream.getAudioTracks()])
  }

  function releaseAudio() {
    audioChainRef.current?.dispose()
    audioChainRef.current = null
    processAudioRef.current?.dispose()
    processAudioRef.current = null
  }

  // Decide de onde vem o som: por padrão o aplicativo da janela compartilhada, que é
  // o que impede o espectador de ouvir a call do Discord junto com o vídeo.
  function resolveAudioMode(sourceName: string): AudioMode {
    if (!includeAudio) return { kind: 'none' }
    if (audioChoice === 'system') return { kind: 'system' }
    if (audioChoice === 'none') return { kind: 'none' }
    if (audioChoice !== 'auto') {
      const pid = Number(audioChoice)
      if (Number.isFinite(pid)) return { kind: 'app', pid }
    }
    const title = sourceName.toLowerCase()
    const match = audioApps.find((app) => {
      const name = app.name.toLowerCase().replace(/\.exe$/, '')
      if (!name) return false
      if (title.includes(name)) return true
      const first = name.split(' ')[0]
      return first.length > 3 && title.includes(first)
    })
    // Sem correspondência, fica sem áudio: puxar o som do sistema inteiro traria
    // justamente a call e os outros apps que a captura por aplicativo evita.
    return match ? { kind: 'app', pid: match.pid } : { kind: 'none' }
  }

  async function captureSystem(sourceId: string, audio: boolean): Promise<MediaStream> {
    await window.sinal?.selectSource(sourceId, audio)
    const captured = await navigator.mediaDevices.getDisplayMedia({
      video: CAPTURE_VIDEO,
      audio: audio ? CAPTURE_AUDIO : false,
    })
    if (audio) checkAudio(captured, 'system')
    return withBoostedAudio(captured, () => {})
  }

  async function captureSelection(sourceId: string, sourceName: string): Promise<MediaStream> {
    let mode = resolveAudioMode(sourceName)
    let paused = false
    // O nome só casa quando o título da janela traz o nome do app: o Spotify mostra o
    // nome da faixa, jogo mostra o nome da cena, e aí o automático desistia. O pid
    // dono da janela acerta nos dois casos — inclusive com o app pausado, quando a
    // sessão de áudio dele não aparece entre as ativas.
    if (includeAudio && audioChoice === 'auto') {
      try {
        const detected = await window.sinal?.resolveAudioForSource?.(sourceId)
        if (detected) {
          mode = { kind: 'app', pid: detected.pid }
          paused = !detected.playing
        }
      } catch {
        /* sem o mapa de janelas: segue pelo nome */
      }
    }
    audioModeRef.current = mode
    releaseAudio()

    // Modo automático sem aplicativo correspondente: antes saía mudo e sem aviso.
    if (mode.kind === 'none' && includeAudio && audioChoice === 'auto') {
      setAudioWarning(
        'A transmissão saiu sem som: a janela escolhida não bateu com nenhum aplicativo tocando áudio. Em "Áudio de", escolha o app (ou "Todo o som do sistema") e transmita de novo.',
      )
    }

    if (mode.kind === 'app') {
      await window.sinal?.selectSource(sourceId, false)
      const video = await navigator.mediaDevices.getDisplayMedia({ video: CAPTURE_VIDEO, audio: false })
      const processAudio = await startProcessAudio(mode.pid)
      if (processAudio) {
        processAudioRef.current = processAudio
        checkAudio(processAudio.stream, 'app', paused)
        const boosted = withBoostedAudio(processAudio.stream, () => {})
        return new MediaStream([...video.getVideoTracks(), ...boosted.getAudioTracks()])
      }
      // Sem captura por aplicativo, não cai para o som do sistema: seria justamente
      // o mix com a call e o resto do PC. Melhor transmitir só a imagem.
      audioModeRef.current = { kind: 'none' }
      setAudioWarning(
        'Não foi possível capturar o áudio desse aplicativo. A transmissão saiu sem som — confira em "Áudio de" se ele aparece tocando e transmita de novo.',
      )
      return new MediaStream([...video.getVideoTracks()])
    }

    return captureSystem(sourceId, mode.kind === 'system')
  }

  async function startSharing() {
    setShareError('')
    setAudioWarning('')
    try {
      if (window.sinal?.isDesktop) {
        const [sources, apps] = await Promise.all([
          window.sinal.listSources(),
          window.sinal.listAudioProcesses().catch(() => [] as AudioProcess[]),
        ])
        setAudioApps(apps)
        setPicker(sources)
        return
      }
      const captured = await navigator.mediaDevices.getDisplayMedia({
        video: CAPTURE_VIDEO,
        audio: CAPTURE_AUDIO,
      })
      if (includeAudio && captured.getAudioTracks().length === 0) {
        setAudioWarning(
          'A transmissão saiu sem áudio: marque "compartilhar o som da aba" na janela do navegador e transmita de novo.',
        )
      }
      publish(withBoostedAudio(captured, () => {}))
    } catch (err) {
      const failure = err as Error
      if (failure.name !== 'NotAllowedError') setShareError(`Não foi possível capturar a tela: ${failure.message}`)
    }
  }

  async function confirmSource(source: CaptureSource) {
    setPicker(null)
    if (!window.sinal) return
    try {
      const stream = await captureSelection(source.id, source.name)
      sourceIdRef.current = source.id
      sourceNameRef.current = source.name
      publish(stream)
    } catch (err) {
      const failure = err as Error
      if (failure.name !== 'NotAllowedError') setShareError(`Não foi possível capturar a tela: ${failure.message}`)
    }
  }

  async function refit() {
    const sourceId = sourceIdRef.current
    if (!sourceId || !window.sinal?.isDesktop) return
    const now = Date.now()
    if (now - lastRefitRef.current < 1500) return
    // Recapturar reinicia a track (e pede keyframe novo). Se a fonte oscilar de formato,
    // isso viraria uma cascata de engasgos: depois de 3 recapturas em 10 s, para de tentar
    // até o formato ficar estável.
    const recent = refitsRef.current.filter((at) => now - at < 10_000)
    if (recent.length >= 3) return
    recent.push(now)
    refitsRef.current = recent
    lastRefitRef.current = now
    // A janela mudou de formato, mas o áudio do aplicativo não depende disso:
    // recapturar só o vídeo mantém o som no ar. Refazer o caminho completo aqui
    // reiniciava a captura do processo e cortava o áudio de quem está assistindo.
    const audio = localStream?.getAudioTracks()[0]
    const keepAudio = audioModeRef.current.kind === 'app' && audio?.readyState === 'live' ? audio : null
    try {
      if (keepAudio) {
        await window.sinal?.selectSource(sourceId, false)
        const video = await navigator.mediaDevices.getDisplayMedia({ video: CAPTURE_VIDEO, audio: false })
        const videoTrack = video.getVideoTracks()[0]
        if (!videoTrack) return
        replaceCapture(new MediaStream([videoTrack, keepAudio]))
        // A track nova já entra com o formato certo: sem isso o próximo `resize` do
        // preview comparava com a proporção antiga e pedia outra recaptura.
        const settings = videoTrack.getSettings()
        if (settings.width && settings.height) geometryRef.current = String(settings.width / settings.height)
        return
      }
      const stream = await captureSelection(sourceId, sourceNameRef.current)
      replaceCapture(stream)
      const settings = stream.getVideoTracks()[0]?.getSettings()
      if (settings?.width && settings?.height) geometryRef.current = String(settings.width / settings.height)
    } catch {
      /* segue com a captura atual */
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

  function stopSharing() {
    void window.sinal?.clearSource?.()
    const running = audioCheckRef.current
    if (running) {
      window.clearInterval(running.timer)
      void running.ctx.close()
      audioCheckRef.current = null
    }
    setAudioWarning('')
    releaseAudio()
    unpublish()
  }

  function leaveRoom() {
    void window.sinal?.clearSource?.()
    releaseAudio()
    unpublish()
    location.hash = ''
  }

  useEffect(
    () => () => {
      const running = audioCheckRef.current
      if (running) {
        window.clearInterval(running.timer)
        void running.ctx.close()
      }
      audioChainRef.current?.dispose()
      audioChainRef.current = null
      window.clearTimeout(toastTimer.current)
    },
    [],
  )

  const overlays = state === 'error' || state === 'closed'
  const liveCount = tiles.length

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
              onClick={copyLink}
              title="Copiar o link da sala"
              aria-label={`Copiar o link da sala ${code}`}
            >
              <span className="room-pill-label">SALA</span>
              <span className="room-pill-code">{code}</span>
            </button>
          </div>

          <div className="topbar-right">
            {sharing ? (
              <button className="button primary small" onClick={stopSharing}>
                <StopIcon />
                Encerrar transmissão
              </button>
            ) : (
              <button className="button primary small" onClick={startSharing}>
                <ScreenIcon />
                Transmitir minha tela
              </button>
            )}
            <button className="button ghost small" onClick={leaveRoom}>
              Sair
            </button>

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
                      <path
                        d="M3.4 4.6h4v4h-4zM4.6 3.4h4v4"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.1"
                      />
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

      <main className="stage">
        <div className={`stage-grid${tiles.length > 1 ? ' multi' : ''}${focusMode ? ' focused' : ''}`}>
          {visibleTiles.map((tile) => {
            const isFocused = tile.id === focused
            const saved = volumes[tile.client]
            return (
              <StageTile
                key={tile.id}
                stream={tile.stream}
                name={tile.name}
                self={tile.self}
                volume={saved?.volume ?? 1}
                lastVolume={saved?.last ?? 1}
                onVolumeChange={(volume, last) => changeVolume(tile.client, volume, last)}
                onToggleFocus={() => setFocusedId(isFocused ? null : tile.id)}
                videoRef={tile.self ? videoRef : undefined}
                focused={focusMode && isFocused}
                focusable={tiles.length > 1}
              />
            )
          })}

          {tiles.length === 0 && (
            <div className="waiting">
              <div className="waiting-pulse" aria-hidden="true" />
              <h2>{liveCount > 0 ? 'Conectando ao vídeo…' : youAreOwner ? 'Sua sala está pronta' : 'Aguardando transmissão'}</h2>
              <p>
                {liveCount > 0
                  ? 'A imagem de quem está transmitindo está a caminho.'
                  : youAreOwner
                    ? 'Toque no código da sala para copiar o link e mandar para os amigos. Quando alguém transmitir, a tela aparece aqui.'
                    : 'Quando alguém começar a transmitir, a tela aparece aqui. Você também pode começar quando ninguém estiver no ar.'}
              </p>
            </div>
          )}
        </div>

        {/* Avisos flutuam sobre a imagem: não roubam altura do palco. */}
        {(shareError || (sharing && (audioWarning || frozen))) && (
          <div className="stage-alerts">
            {shareError && <p className="stage-alert">{shareError}</p>}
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

      <footer className={`dock${dockHidden ? ' is-hidden' : ''}`}>
        <ul className="dock-people">
          {members.map((member) => {
            const active = member.tileId !== null && member.tileId === focused
            return (
              <li key={member.key}>
                <button
                  type="button"
                  className={`dock-person${member.live ? ' is-live' : ''}${active ? ' is-focused' : ''}`}
                  onClick={() => member.tileId && setFocusedId(active ? null : member.tileId)}
                  disabled={!member.tileId}
                  aria-pressed={active}
                  title={
                    member.tileId
                      ? active
                        ? 'Voltar à grade'
                        : `Focar a transmissão de ${member.name}`
                      : `${member.name} não está transmitindo`
                  }
                >
                  <span className="dock-avatar" aria-hidden="true">
                    {initials(member.name)}
                  </span>
                  <span className="dock-text">
                    <span className="dock-name">{member.name}</span>
                    {/* Como no mockup: o criador leva o selo violeta; quem transmite, a
                        bolinha verde com "transmitindo"; os demais ficam "espectador". */}
                    {member.owner ? (
                      <span className="dock-badge">
                        <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true">
                          <circle cx="5" cy="5" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.2" />
                          <circle cx="5" cy="5" r="1" fill="currentColor" />
                        </svg>
                        Criador
                      </span>
                    ) : (
                      <span className={`dock-status${member.live ? ' live' : ''}`}>
                        {member.live && <span className="dock-dot" aria-hidden="true" />}
                        {member.live ? 'transmitindo' : 'espectador'}
                      </span>
                    )}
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
          <button
            type="button"
            className="dock-icon"
            onClick={() => void toggleImmersive()}
            title={immersive ? 'Sair da tela cheia' : 'Tela cheia'}
            aria-label={immersive ? 'Sair da tela cheia' : 'Tela cheia'}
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
          <span>{toast.title}</span>
          {toast.link && <code>{toast.link}</code>}
        </div>
      )}

      {overlays && (
        <div className="overlay">
          <div className="card narrow">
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
          <div className="card wide">
            <h2>O que você quer transmitir?</h2>
            <p className="muted">
              Escolha a tela ou a janela do jogo. O som vem só do aplicativo escolhido abaixo: quem assiste
              não ouve o resto do PC nem a call. Janelas minimizadas não aparecem: restaure a janela para
              ela entrar na lista.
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
                <select
                  value={audioChoice}
                  onChange={(event) => setAudioChoice(event.target.value)}
                >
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

            <button className="button ghost" onClick={() => setPicker(null)}>
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function ScreenIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <rect x="3" y="5" width="18" height="12" rx="2.2" fill="none" stroke="currentColor" strokeWidth="1.7" />
      <path d="M9 20h6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  )
}

function StopIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />
    </svg>
  )
}

function EyeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path
        d="M2.6 12s3.4-6.2 9.4-6.2S21.4 12 21.4 12s-3.4 6.2-9.4 6.2S2.6 12 2.6 12z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <circle cx="12" cy="12" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  )
}

function ExpandIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path
        d="M9 4H4v5M15 4h5v5M15 20h5v-5M9 20H4v-5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function CollapseIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path
        d="M4 9h5V4M20 9h-5V4M20 15h-5v5M4 15h5v5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

// Um transmissor no palco. O volume é de cada transmissão mas mora no RoomView, para
// sobreviver ao remount; a tela cheia é do próprio tile.
function StageTile({
  stream,
  name,
  self,
  volume,
  lastVolume,
  onVolumeChange,
  videoRef,
  focused = false,
  focusable = false,
  onToggleFocus,
}: {
  stream: MediaStream
  name: string
  self: boolean
  // Volume da transmissão, vindo do RoomView (0 = mudo) e o último nível usado.
  volume: number
  lastVolume: number
  onVolumeChange: (volume: number, last: number) => void
  // Só o tile do preview alimenta a checagem de proporção da captura (refit).
  videoRef?: React.RefObject<HTMLVideoElement>
  // Foco no palco: a transmissão clicada ocupa tudo; as outras nem são montadas.
  focused?: boolean
  // Com uma transmissão só não há o que focar: o tile não vira clicável.
  focusable?: boolean
  onToggleFocus?: () => void
}) {
  const ownRef = useRef<HTMLVideoElement>(null)
  const elementRef = videoRef ?? ownRef
  const frameRef = useRef<HTMLDivElement>(null)
  const [hasAudio, setHasAudio] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)

  useEffect(() => {
    if (elementRef.current) elementRef.current.srcObject = stream
  }, [elementRef, stream])

  // O volume vive no elemento de vídeo e não sobrevive à troca de stream: sem
  // reaplicar, um <video> recém-criado voltaria a tocar a 100%.
  useEffect(() => {
    if (elementRef.current) elementRef.current.volume = volume
  }, [elementRef, volume, stream])

  // A track de áudio chega em um evento separado do vídeo e pode nem existir: sem
  // isso o botão de som ficava ativo sem nada para silenciar.
  useEffect(() => {
    const sync = () => setHasAudio(stream.getAudioTracks().length > 0)
    sync()
    stream.addEventListener('addtrack', sync)
    stream.addEventListener('removetrack', sync)
    return () => {
      stream.removeEventListener('addtrack', sync)
      stream.removeEventListener('removetrack', sync)
    }
  }, [stream])

  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement === frameRef.current)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  function toggleFullscreen() {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
      return
    }
    void frameRef.current?.requestFullscreen?.().catch(() => {})
  }

  // Clicar no quadro foca a transmissão; clicar de novo na principal volta à grade.
  function activate() {
    if (!focusable) return
    onToggleFocus?.()
  }

  // Clicar no ícone alterna mudo e o último volume usado, como no player do YouTube.
  function toggleMute() {
    if (volume > 0) {
      onVolumeChange(0, volume)
      return
    }
    const restore = lastVolume > 0 ? lastVolume : 1
    onVolumeChange(restore, restore)
  }

  return (
    <div
      ref={frameRef}
      className={`video-frame is-live${focused ? ' is-focused' : ''}`}
      role={focusable ? 'button' : undefined}
      tabIndex={focusable ? 0 : undefined}
      aria-label={focusable ? (focused ? 'Voltar à grade' : `Focar a transmissão de ${name}`) : undefined}
      onClick={focusable ? activate : undefined}
      onKeyDown={
        focusable
          ? (event) => {
              // Só o próprio quadro: Enter/Espaço num controle interno é do controle.
              if (event.target !== event.currentTarget) return
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              activate()
            }
          : undefined
      }
    >
      {/* Quem transmite já ouve o próprio áudio direto no sistema: tocar o preview
          aqui fazia o loopback recapturar esse som em laço (o retorno). */}
      <video
        ref={elementRef}
        autoPlay
        playsInline
        muted={self || volume === 0}
      />

      {/* Sair do foco: mesmo estilo dos controles, no hover, no topo-esquerdo. */}
      {focused && (
        <button
          type="button"
          className="tile-back"
          onClick={(event) => {
            event.stopPropagation()
            onToggleFocus?.()
          }}
          title="Voltar à grade"
          aria-label="Voltar à grade"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <path
              d="M15 6l-6 6 6 6"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}

      <span className={`tile-name${self ? '' : ' live'}`}>{name}</span>

      <div className="stage-tools" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
        {/* Sem track de áudio não há o que silenciar: um botão ativo aqui só confundia. */}
        {!self && hasAudio && (
          <div className={`volume${volume === 0 ? ' is-muted' : ''}`}>
            <button
              type="button"
              className="volume-icon"
              onClick={toggleMute}
              title={volume === 0 ? 'Ativar som' : 'Silenciar'}
              aria-label={volume === 0 ? 'Ativar som' : 'Silenciar'}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                <path d="M4 9.6h3.3L12 5.6v12.8L7.3 14.4H4z" fill="currentColor" />
                {volume === 0 ? (
                  <path
                    d="M16 9.5l4.5 5M20.5 9.5L16 14.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                  />
                ) : (
                  <>
                    <path
                      d={`M15.6 9.1a4.3 4.3 0 0 1 0 5.8`}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                    />
                    {volume > 0.5 && (
                      <path
                        d="M18.4 6.4a8.4 8.4 0 0 1 0 11.2"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                      />
                    )}
                  </>
                )}
              </svg>
            </button>
            <input
              type="range"
              className="volume-slider"
              min={0}
              max={1}
              step={0.01}
              value={volume}
              aria-label="Volume da transmissão"
              onChange={(event) => {
                const next = Number(event.target.value)
                // Arrastar para um nível também vira o "último volume" do unmute.
                onVolumeChange(next, next > 0 ? next : lastVolume)
              }}
              style={{ ['--fill' as string]: `${volume * 100}%` } as React.CSSProperties}
            />
          </div>
        )}
        {!self && !hasAudio && (
          <span className="stage-hint" title="Quem transmite está sem áudio">
            Sem áudio
          </span>
        )}
        {/* A tela cheia vai no quadro, não no <video>: assim o som continua
            acessível em vez dos controles nativos desabilitados. */}
        {!self && (
          <button className="button ghost small" onClick={toggleFullscreen}>
            {isFullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
          </button>
        )}
      </div>
    </div>
  )
}
