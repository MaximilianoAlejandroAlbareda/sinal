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
        <div className="home-glow" aria-hidden="true" />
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
    locked,
    stalled,
    messages,
    remoteStreams,
    localStream,
    publish,
    unpublish,
    replaceCapture,
    sendChat,
    selfId,
    selfClient,
    stats,
    setLocked,
  } = useRoom(code, name, isOwner)

  const [chatDraft, setChatDraft] = useState('')
  const [picker, setPicker] = useState<CaptureSource[] | null>(null)
  const [includeAudio, setIncludeAudio] = useState(true)
  const [frozen, setFrozen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [shareError, setShareError] = useState('')
  // O painel lateral é opcional: com ele recolhido, a transmissão ocupa a janela toda.
  const [panelOpen, setPanelOpen] = useState(() => localStorage.getItem('sinal:painel') !== '0')
  // Qual transmissão está em foco no palco (null = grade). Não persiste: recarregar
  // ou reconectar volta para a grade, como antes.
  const [focusedId, setFocusedId] = useState<string | null>(null)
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

  const videoRef = useRef<HTMLVideoElement>(null)
  const chatEndRef = useRef<HTMLDivElement>(null)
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
  const liveCount = (localStream ? 1 : 0) + peers.filter((peer) => peer.live).length
  const onAir = liveCount > 0

  // Modo foco: a transmissão clicada ocupa a coluna da esquerda e as outras viram
  // thumbs na direita. Só a posição na grade muda — o <video> não é remontado, então
  // a imagem não pisca nem renegocia. `focused` deriva de `tiles`: se o tile sair,
  // parar de transmitir ou ficar stalled, o palco volta ao grid no mesmo render.
  const focused = focusedId && tiles.some((tile) => tile.id === focusedId) ? focusedId : null
  const focusMode = focused !== null && tiles.length > 1
  const secondaries = tiles.filter((tile) => tile.id !== focused)

  // O layout já cai para o grid sozinho, mas o estado precisa ser limpo: sem isso o
  // foco voltaria sozinho se aquele mesmo tile reaparecesse na sala.
  useEffect(() => {
    if (!focusedId) return
    if (tiles.length < 2 || !tiles.some((tile) => tile.id === focusedId)) setFocusedId(null)
  }, [focusedId, tiles])

  // Esc sai do foco — menos em tela cheia, onde o navegador já usa o Esc para sair
  // dela, e menos digitando no chat ou mexendo no volume.
  useEffect(() => {
    if (!focused) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (document.fullscreenElement) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      setFocusedId(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [focused])

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ block: 'end' })
  }, [messages])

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

  // O volume muda no botão de mudo e no slider: os dois passam por aqui, que é o
  // único lugar que grava. A chave é o client de quem transmite.
  function changeVolume(key: string, volume: number, last: number) {
    setVolumes((current) => {
      const next = { ...current, [key]: { volume, last } }
      writeVolumes(next)
      return next
    })
  }

  function togglePanel() {
    setPanelOpen((current) => {
      localStorage.setItem('sinal:painel', current ? '0' : '1')
      return !current
    })
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(viewerLink)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      setShareError(viewerLink)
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
    },
    [],
  )

  const overlays = state === 'error' || state === 'closed'

  return (
    <div className="room">
      <header className="topbar">
        <div className="topbar-left">
          <Logo />
          <span className="chip room-chip">SALA {code}</span>
          <span className="topbar-status">
            <span className={`status-dot${onAir ? ' on' : ''}`} aria-hidden="true" />
            {onAir ? 'Ao vivo' : 'Ninguém transmitindo'} · {peers.length + (selfId ? 1 : 0)} na sala
          </span>
        </div>

        <div className="topbar-right">
          {sharing ? (
            <button className="button danger small" onClick={stopSharing}>
              Encerrar transmissão
            </button>
          ) : (
            <button
              className="button primary small"
              onClick={startSharing}
              disabled={locked && !youAreOwner}
              title={locked && !youAreOwner ? 'Só quem criou a sala pode transmitir.' : undefined}
            >
              Transmitir minha tela
            </button>
          )}
          <button className="button ghost small" onClick={copyLink}>
            {copied ? 'Link copiado' : 'Copiar link'}
          </button>
          <button className="button ghost small" onClick={leaveRoom}>
            Sair
          </button>
          <button
            className="button ghost small panel-toggle"
            onClick={togglePanel}
            aria-expanded={panelOpen}
            title={panelOpen ? 'Recolher o painel lateral' : 'Mostrar o painel lateral'}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
              <path
                d={panelOpen ? 'M9 6l6 6-6 6' : 'M15 6l-6 6 6 6'}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            {panelOpen ? 'Recolher painel' : 'Mostrar painel'}
          </button>
        </div>
      </header>

      <div className={`layout${panelOpen ? '' : ' panel-closed'}`}>
        <main className="stage">
          <div
            className={`stage-grid${tiles.length > 1 ? ' multi' : ''}${focusMode ? ' focused' : ''}`}
            style={
              focusMode
                ? {
                    gridTemplateColumns: 'minmax(0, 1fr) clamp(160px, 22%, 320px)',
                    gridTemplateRows: `repeat(${secondaries.length}, minmax(0, 1fr))`,
                  }
                : undefined
            }
          >
            {tiles.map((tile) => {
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
                  videoRef={tile.self ? videoRef : undefined}
                  focused={focusMode && isFocused}
                  secondary={focusMode && !isFocused}
                  focusable={tiles.length > 1}
                  onFocus={() => setFocusedId(tile.id)}
                  onExitFocus={() => setFocusedId(null)}
                  style={
                    focusMode
                      ? isFocused
                        ? { gridColumn: 1, gridRow: `1 / span ${secondaries.length}` }
                        : {
                            gridColumn: 2,
                            gridRow: `${secondaries.findIndex((item) => item.id === tile.id) + 1}`,
                          }
                      : undefined
                  }
                />
              )
            })}

            {tiles.length === 0 && (
              <div className="video-frame">
                <div className="empty-stage">
                  <div className="pulse" aria-hidden="true" />
                  <h2>{liveCount > 0 ? 'Conectando ao vídeo...' : youAreOwner ? 'Sua sala está pronta' : 'Aguardando transmissão'}</h2>
                  <p>
                    {liveCount > 0
                      ? 'A imagem de quem está transmitindo está a caminho.'
                      : youAreOwner
                        ? 'Mande o link para os amigos e clique em "Transmitir minha tela" para começar. Qualquer pessoa da sala também pode transmitir.'
                        : 'Quando alguém começar a transmitir, a tela aparece aqui. Você também pode começar quando ninguém estiver transmitindo.'}
                  </p>
                </div>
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

        {panelOpen && (
        <aside className="sidebar">
          <section className="panel">
            <header className="panel-head">
              <span>Na sala</span>
              <span className="count">{peers.length + (selfId ? 1 : 0)}</span>
            </header>
            <ul className="people">
              <Person
                name={`${name} (você)`}
                live={sharing}
                tag={sharing ? 'transmitindo' : youAreOwner ? 'criador' : 'você'}
              />
              {peers.map((peer) => (
                <Person
                  key={peer.id}
                  name={peer.name}
                  live={peer.live}
                  tag={peer.live ? 'transmitindo' : 'espectador'}
                />
              ))}
            </ul>

            {youAreOwner && (
              <label className="checkbox lock-row">
                <input type="checkbox" checked={locked} onChange={(event) => setLocked(event.target.checked)} />
                <span>Só quem criou a sala pode transmitir</span>
              </label>
            )}

            {locked && !youAreOwner && (
              <p className="invite invite-note">
                O criador bloqueou a transmissão: só ele pode transmitir. Você continua assistindo normalmente.
              </p>
            )}

            {youAreOwner && (publicUrl || lanLink) && (
              <div className="invite-block">
                <p className="invite">
                  {publicUrl ? 'Link para convidados' : 'Na mesma rede'}: <code>{viewerLink}</code>
                </p>
                {publicUrl && lanLink && (
                  <p className="invite">
                    Na mesma rede: <code>{lanLink}</code>
                  </p>
                )}
              </div>
            )}
          </section>

          {sharing && (
            <section className="panel">
              <header className="panel-head">
                <span>Transmissão</span>
                <span className="count">{formatRate(stats.outKbps)}</span>
              </header>
              <ul className="stats-list">
                {stats.capture && (
                  <li className="stat-row">
                    <span>Captura</span>
                    <span className="stat-value">
                      {stats.capture.width}×{stats.capture.height} · {stats.capture.fps} fps
                    </span>
                  </li>
                )}
                {stats.peers.length === 0 && (
                  <li className="stat-row">Aguardando espectador conectar…</li>
                )}
                {stats.peers.map((row) => (
                  <li key={row.id} className="stat-row">
                    <span>{peers.find((peer) => peer.id === row.id)?.name ?? 'Espectador'}</span>
                    <span className="stat-value">
                      {row.width}×{row.height} · {row.fps} fps · {formatRate(row.kbps)}
                      {row.rtt !== null ? ` · ${row.rtt} ms` : ''}
                      {row.limiter === 'cpu'
                        ? ' · CPU no limite'
                        : row.limiter === 'bandwidth'
                          ? ' · rede no limite'
                          : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="panel chat">
            <header className="panel-head">
              <span>Chat</span>
            </header>
            <div className="messages">
              {messages.map((message) => {
                return message.system ? (
                  <p key={message.id} className="system-message">
                    {message.text}
                  </p>
                ) : (
                  <div key={message.id} className={`message${message.self ? ' self' : ''}`}>
                    <div className="message-meta">
                      <strong>{message.self ? 'Você' : message.name}</strong>
                      <time>
                        {new Date(message.ts).toLocaleTimeString('pt-BR', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </time>
                    </div>
                    <p>{message.text}</p>
                  </div>
                )
              })}
              <div ref={chatEndRef} />
            </div>
            <form
              className="chat-form"
              onSubmit={(event) => {
                event.preventDefault()
                sendChat(chatDraft)
                setChatDraft('')
              }}
            >
              <input
                value={chatDraft}
                onChange={(event) => setChatDraft(event.target.value)}
                placeholder="Mandar mensagem"
                maxLength={800}
              />
              <button className="button primary small" type="submit" disabled={!chatDraft.trim()}>
                Enviar
              </button>
            </form>
          </section>
        </aside>
        )}
      </div>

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

function formatRate(kbps: number) {
  if (!kbps) return '0 kb/s'
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mb/s` : `${kbps} kb/s`
}

function Person({ name, tag, live }: { name: string; tag: string; live: boolean }) {
  return (
    <li className="person">
      <span className="avatar" aria-hidden="true">
        {name.slice(0, 1).toUpperCase()}
      </span>
      <span className="person-name">{name}</span>
      <span className={`tag${live ? ' live' : ''}`}>{tag}</span>
    </li>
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
  secondary = false,
  focusable = false,
  onFocus,
  onExitFocus,
  style,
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
  // Foco no palco: o principal ocupa a coluna da esquerda, as secundárias viram thumbs.
  focused?: boolean
  secondary?: boolean
  // Com uma transmissão só não há o que focar: o tile não vira clicável.
  focusable?: boolean
  onFocus?: () => void
  onExitFocus?: () => void
  style?: React.CSSProperties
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

  // Clicar no quadro foca a transmissão; clicar de novo na principal volta ao grid.
  function activate() {
    if (!focusable) return
    if (focused) onExitFocus?.()
    else onFocus?.()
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
      className={`video-frame is-live${focused ? ' is-focused' : ''}${secondary ? ' is-secondary' : ''}`}
      style={style}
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
            onExitFocus?.()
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