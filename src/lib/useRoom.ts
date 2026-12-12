import { useCallback, useEffect, useRef, useState } from 'react'
import {
  rolesFromLive,
  Signaling,
  localClientId,
  signalingUrl,
  type Peer,
  type ServerMessage,
} from './signaling'
import { playJoin, playLeave } from './sounds'
import { qualityProfile, readSettings, type Quality } from './settings'
import { debugLog, infoLog, incrementMetric, recordMetric, warnLog } from './diagnostics'
import type { DeliveredRoles } from './stage'
import { initialAdaptiveState, planAdaptive, type AdaptiveSample, type AdaptiveState } from './adaptive'
import {
  audioRoleForMid,
  connKey,
  dirOf,
  peerOf,
  preferHardwareEncoding,
  rtcConfig,
  setSenderFramerate,
  planSenderRecovery,
  SCREEN_RECOVERY_TRIES,
  screenCapKbps,
  setSenderCap,
  setSenderScale,
  tuneAudioSender,
  tuneVideoSender,
  withH264Level42,
  sdpDirections,
  videoRoleForMid,
  type VideoRole,
} from './webrtc'

export type RoomState = 'connecting' | 'joined' | 'error' | 'closed'

export type PeerStat = {
  id: string
  // Tela e câmera têm um sender cada: a linha do painel diz qual das duas é.
  role: VideoRole
  kbps: number
  fps: number
  width: number
  height: number
  rtt: number | null
  limiter: string
  // Quem escolhe o encoder é o navegador, não o app: o nome vem do relatório do RTC
  // ("ExternalEncoder"/Media Foundation = hardware, "OpenH264"/libvpx = software) e
  // `powerEfficientEncoder` é a mesma pergunta respondida pelo próprio Chrome. É o
  // dado que separa "o encoder não dá conta" de "a captura/banda não dá conta".
  encoderImplementation: string
  powerEfficientEncoder: boolean | null
  // Diagnóstico do encoder: separa "a rede está limitando" de "o encoder não
  // entrega o que foi pedido". `targetKbps` é o alvo interno do Chrome; `qp` é a
  // compressão média por quadro (quanto maior, mais blocos na imagem).
  targetKbps: number
  availableKbps: number | null
  qp: number | null
  /** Bits por pixel por quadro no alvo do encoder: a conta que explica a compressão. */
  bpp: number
  codec: string
  route: string
  lossPct: number
  nack: number
  pli: number
  fir: number
  encodeMs: number
  sendDelayMs: number
  /** Fps que a captura entrega antes do encoder. Separa captura de encode. */
  captureFps: number
  maxBitrateKbps: number
  maxFramerate: number
  scale: number
  limiterDurations: Record<string, number>
}

// O que chega em quem assiste — o outro lado do StreamStats. Sem isso, um "a tela
// travou" só podia ser investigado pela máquina de quem transmite.
export type ViewerStat = {
  id: string
  role: VideoRole
  kbps: number
  fps: number
  width: number
  height: number
  jitterMs: number
  lossPct: number
  rtt: number | null
  audioKbps: number
  audioJitterMs: number
  // Quadros descartados pelo decodificador desde a amostra anterior: é o que separa
  // "chegou pouco" de "chegou e a máquina não deu conta de decodificar".
  droppedFrames: number
  freezes: number
  // Tempo total congelado, decodificador e atraso do buffer: completam o quadro de
  // "chegou pouco" versus "chegou e a máquina não deu conta".
  freezeMs: number
  decoder: string
  jitterBufferMs: number
  nack: number
  pli: number
  // Tipos dos candidatos selecionados (host/srflx/relay), para saber se o vídeo está
  // indo direto ou passando por TURN.
  route: string
}

export type StreamStats = {
  outKbps: number
  capture: { width: number; height: number; fps: number } | null
  // A câmera tem perfil e resolução próprios: mostrada à parte, não se confunde com
  // a captura da tela quando uma das duas está limitada.
  camera: { width: number; height: number; fps: number } | null
  peers: PeerStat[]
  // Frames que o encoder realmente produziu, somando os espectadores conectados. É o
  // que separa "a captura parou" de "a minha janela está atrás do jogo": o preview local
  // para de ser composto nesse caso, mas os frames continuam saindo.
  sentFrames: number
  // Frames só do sender da tela: é o que decide se a imagem que todo mundo vê
  // congelou. O PiP da câmera pode seguir andando sem esconder uma tela parada.
  screenFrames: number
  connectedPeers: number
}

// O que chega de um transmissor: a tela (que carrega o áudio do app), a câmera, quando
// ligada, e o microfone numa track própria — o volume dele é independente do som da
// transmissão.
export type RemoteStreams = { screen: MediaStream; camera: MediaStream; mic: MediaStream }

// O que está publicado agora, por papel.
type PublishedTracks = {
  screen: MediaStreamTrack | null
  camera: MediaStreamTrack | null
  audio: MediaStreamTrack | null
  mic: MediaStreamTrack | null
}

// Senders de uma conexão de saída, na ordem fixa da oferta.
type SenderSet = {
  screen: RTCRtpSender
  camera: RTCRtpSender
  audio: RTCRtpSender
  mic: RTCRtpSender
}

/** Bits por pixel por quadro no alvo do encoder. Abaixo de ~0,06 o bloco aparece;
 * é a conta que explica a compressão sem culpar a rede nem a máquina. */
function bitsPerPixel(targetBps: number, width: number, height: number, fps: number): number {
  const pixels = width * height * fps
  if (!(targetBps > 0) || !(pixels > 0)) return 0
  return Math.round((targetBps / pixels) * 1000) / 1000
}

// Compara os papéis entregues de um sample para o outro: o estado só muda quando
// algum vídeo começa ou para de entregar, e não a cada segundo.
function sameDelivered(a: Map<string, DeliveredRoles>, b: Map<string, DeliveredRoles>): boolean {
  if (a.size !== b.size) return false
  for (const [id, flags] of a) {
    const other = b.get(id)
    if (!other || other.screen !== flags.screen || other.camera !== flags.camera) return false
  }
  return true
}

const EMPTY_STATS: StreamStats = {
  outKbps: 0,
  capture: null,
  camera: null,
  peers: [],
  sentFrames: 0,
  screenFrames: 0,
  connectedPeers: 0,
}

type ReceiverFeedback = {
  fps: number
  jitterMs: number
  lossPct: number
  freezes: number
  droppedFrames: number
  freezeMs: number
  width: number
  height: number
  decoder: string
}

type SignalPayload = {
  kind: 'offer' | 'answer' | 'candidate' | 'request' | 'receiver-stats'
  // Direção da conexão **do ponto de vista de quem envia a mensagem**: 'out' = eu
  // transmito para o peer, 'in' = o peer transmite para mim. O mesmo par pode ter
  // as duas ao mesmo tempo, e sem essa marca as candidatas de uma cairiam na outra.
  // Quem recebe precisa inverter: a minha saída é a entrada do outro.
  pc?: 'out' | 'in'
  sdp?: RTCSessionDescriptionInit
  candidate?: RTCIceCandidateInit
  feedback?: ReceiverFeedback
}

/** Mudança mínima do teto para valer um `setParameters` novo (20%). */
const CAP_REAPPLY_RATIO = 0.2

export function useRoom(room: string, name: string, isOwner: boolean) {
  const [state, setState] = useState<RoomState>('connecting')
  const [error, setError] = useState<string | null>(null)
  const [selfId, setSelfId] = useState<string | null>(null)
  // Identificador estável de quem está nesta aba: o volume por transmissão é indexado
  // por ele, para duas pessoas de mesmo nome não dividirem o som nem o ajuste se
  // perder quando alguém troca de nome.
  const [selfClient, setSelfClient] = useState<string | null>(null)
  const [peers, setPeers] = useState<Peer[]>([])
  const [ownerId, setOwnerId] = useState<string | null>(null)
  const [locked, setLocked] = useState(false)
  // Cada transmissor tem o seu stream: a sala pode estar com até três no ar. Cada
  // peer pode trazer dois vídeos (tela e câmera); o áudio entra nos dois streams
  // porque é uma faixa só, vinda da captura da tela de quem transmite.
  const [remoteStreams, setRemoteStreams] = useState<Map<string, RemoteStreams>>(new Map())
  // Tela (com o áudio) e câmera são publicadas separadamente: uma entra e sai sem
  // mexer na outra.
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)
  const [localCameraStream, setLocalCameraStream] = useState<MediaStream | null>(null)
  const [stats, setStats] = useState<StreamStats>(EMPTY_STATS)
  const [viewerStats, setViewerStats] = useState<ViewerStat[]>([])
  // Quais vídeos de cada peer entregaram mídia de verdade. A track remota continua
  // "live" sem frames: quem decide o palco é o que chegou, papel por papel.
  const [delivered, setDelivered] = useState<Map<string, DeliveredRoles>>(new Map())
  // Publicação recusada pelo servidor (cadeado ou teto de vídeo). O Room usa isto
  // para desligar o microfone junto: nada no ar, ícone apagado.
  const [denied, setDenied] = useState<{ id: number; message: string } | null>(null)
  // Perfil de qualidade lido uma vez, na entrada da sala: a configuração avisa que a
  // troca vale para a próxima transmissão, e a que está no ar não pode cair no meio.
  const [quality] = useState<Quality>(() => readSettings().quality)

  const sigRef = useRef<Signaling | null>(null)
  const selfIdRef = useRef<string | null>(null)
  const peersRef = useRef<Map<string, Peer>>(new Map())
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map())
  const localStreamRef = useRef<MediaStream | null>(null)
  const localCameraStreamRef = useRef<MediaStream | null>(null)
  // O que está publicado, por papel. A oferta lê daqui: ligar e desligar a câmera é
  // só um replaceTrack nos senders já negociados, sem nova oferta.
  const publishedRef = useRef<PublishedTracks>({ screen: null, camera: null, audio: null, mic: null })
  // Senders por conexão de saída, na ordem fixa da oferta: tela (m0), câmera (m1),
  // áudio (m2). Nenhum código procura mais a track por sender.track?.kind.
  const sendersRef = useRef<Map<string, SenderSet>>(new Map())
  // Streams que chegam por peer, por papel. Os objetos são vivos: a track de áudio
  // entra neles depois do vídeo e o <video> que já os usa acompanha.
  const remoteRef = useRef<Map<string, RemoteStreams>>(new Map())
  // Handlers usados dentro de callbacks criados antes deles existirem (track 'ended').
  const stopCameraRef = useRef<() => void>(() => {})
  const endScreenRef = useRef<() => void>(() => {})
  // Geração da vigilância da câmera: ligar de novo (ou desligar) invalida a checagem
  // que ainda estava esperando o prazo.
  const cameraWatchRef = useRef(0)
  // Vigilância da entrega da tela por conexão de saída. Refazer a conexão fecha o PC
  // antigo e abre outro na mesma track; de vez em quando o encoder de hardware não
  // inicia no sender novo (conexão conectada, track viva, encoding ativo, zero
  // quadros, sem erro). Aqui isso é detectado e a conexão é refeita de novo.
  const screenWatchRef = useRef<Map<string, number>>(new Map())
  // Uma oferta por vez em cada conexão de saída. Sem isto, o pedido do receptor, o
  // aviso da sala e a vigilância chamavam `offerTo` no mesmo instante: a segunda
  // chamada fechava o PC que a primeira tinha acabado de criar, as duas mandavam
  // oferta e o outro lado ficava com uma conexão sem encoder.
  const offerBusyRef = useRef<Set<string>>(new Set())
  const offerPendingRef = useRef<Set<string>>(new Set())
  // Refazimentos da tela por conexão, numa janela curta: acima disso o problema não é
  // a corrida do encoder e insistir só derruba a imagem em laço.
  const screenRetryRef = useRef<Map<string, { count: number; since: number }>>(new Map())
  // A oferta é criada antes da vigilância neste arquivo; o ref evita a dependência
  // circular entre as duas sem perder a versão atual da função.
  const ensureScreenDeliveryRef = useRef<(key: string) => void>(() => {})
  const candidateQueue = useRef<Map<string, RTCIceCandidateInit[]>>(new Map())
  const unpublishRef = useRef<() => void>(() => {})
  const ownerIdRef = useRef<string | null>(null)
  const retriesRef = useRef<Map<string, number>>(new Map())
  // Último codificador de vídeo que o navegador reportou. Vive fora do efeito de
  // amostragem para sobreviver às recapturas e registrar só a troca.
  const encoderSeenRef = useRef('')
  const deliveredRef = useRef<Map<string, DeliveredRoles>>(new Map())
  // Controlador da tela por conexão de saída. O estado sobrevive a um refazer de
  // conexão: é ele que lembra a banda que a conexão já entregou e limita as
  // tentativas para não entrar em laço.
  const adaptiveRef = useRef<Map<string, AdaptiveState>>(new Map())
  // O que cada receptor relatou sobre a tela, por conexão de saída. É a folga
  // negativa que o sender sozinho não consegue ver.
  const receiverFeedbackRef = useRef<
    Map<string, ReceiverFeedback & { receivedAt: number }>
  >(new Map())
  const adaptivePrevRef = useRef<
    Map<string, { bytes: number; at: number; frames: number; qpSum: number }>
  >(new Map())
  // Último teto medido por conexão de saída. Vive fora do sender porque ele precisa
  // sobreviver a uma oferta: a conexão nova nasce com o perfil de partida (50 Mb/s) e
  // a mediação só vale para a dupla, não para o PC que acabou de ser criado.
  const screenCapRef = useRef<Map<string, number>>(new Map())
  // A oferta vive num ref porque o monitor roda num efeito estável e precisa
  // refazer a conexão sem reiniciar o intervalo a cada render.
  const offerToRef = useRef<(peerId: string) => Promise<void>>(async () => {})

  const send = useCallback((message: Record<string, unknown>) => {
    sigRef.current?.send(message)
  }, [])

  // Todo aviso de `live` leva o que está no ar: o servidor conta vaga no teto só para
  // quem transmite tela ou câmera (liberar a vaga depende de mandar `video: false` com
  // o microfone ligado) e `screen` diz ao espectador se a tela ainda é a imagem — sem
  // ele, a câmera só assumiria o palco por adivinhação nos frames que chegam.
  const announceLive = useCallback(
    (live = true) => {
      send({
        type: 'live',
        live,
        video: live && Boolean(publishedRef.current.screen || publishedRef.current.camera),
        screen: live && Boolean(publishedRef.current.screen),
      })
    },
    [send],
  )

  const upsertPeer = useCallback((peer: Peer) => {
    peersRef.current.set(peer.id, peer)
    setPeers([...peersRef.current.values()])
  }, [])

  const ensureRemote = useCallback((peerId: string): RemoteStreams => {
    let entry = remoteRef.current.get(peerId)
    if (!entry) {
      entry = { screen: new MediaStream(), camera: new MediaStream(), mic: new MediaStream() }
      remoteRef.current.set(peerId, entry)
    }
    return entry
  }, [])

  const commitRemote = useCallback(() => {
    setRemoteStreams(new Map(remoteRef.current))
  }, [])

  const clearRemote = useCallback(
    (peerId: string) => {
      remoteRef.current.delete(peerId)
      commitRemote()
    },
    [commitRemote],
  )

  const clearAllRemote = useCallback(() => {
    remoteRef.current.clear()
    commitRemote()
  }, [commitRemote])

  const closePc = useCallback((key: string) => {
    const pc = pcsRef.current.get(key)
    if (!pc) return
    pcsRef.current.delete(key)
    sendersRef.current.delete(key)
    candidateQueue.current.delete(key)
    // O contador de bytes do sender antigo não vale para a conexão nova; sem isto
    // a primeira amostra depois de um refazer marcaria uma taxa negativa.
    adaptivePrevRef.current.delete(key)
    pc.close()
  }, [])

  // Só as conexões em que nós transmitimos ocupam upload e entram nas estatísticas.
  const outCount = useCallback(() => {
    let count = 0
    for (const key of pcsRef.current.keys()) if (dirOf(key) === 'out') count += 1
    return count
  }, [])

  const flushCandidates = useCallback(async (key: string, pc: RTCPeerConnection) => {
    const queued = candidateQueue.current.get(key) ?? []
    candidateQueue.current.delete(key)
    for (const candidate of queued) {
      await pc.addIceCandidate(candidate).catch(() => {})
    }
  }, [])

  // Ajusta o que sai para um espectador: teto de banda e resolução conforme o
  // tamanho da sala, sem renegociar (setParameters vale na hora).
  const tuneSender = useCallback(
    async (sender: RTCRtpSender, viewers: number, role: VideoRole, capKbps?: number | null) => {
      const track = role === 'camera' ? publishedRef.current.camera : publishedRef.current.screen
      const settings = track?.getSettings()
      await tuneVideoSender(
        sender,
        viewers,
        Number(settings?.height ?? 0),
        role,
        quality,
        capKbps ?? null,
      )
    },
    [],
  )

  // Troca a track de um papel em todas as conexões de saída, sem renegociar.
  const applyTrack = useCallback(
    (role: 'screen' | 'camera' | 'audio' | 'mic', track: MediaStreamTrack | null) => {
      for (const [key] of pcsRef.current) {
        if (dirOf(key) !== 'out') continue
        const sender = sendersRef.current.get(key)?.[role]
        if (!sender || sender.track === track) continue
        void sender.replaceTrack(track).catch(() => {})
        // Câmera nova pode ter outra resolução: o perfil é reaplicado no sender que
        // acabou de receber a track, senão a fonte trocada herdava o ajuste antigo.
        if (role === 'camera' && track) void tuneSender(sender, Math.max(1, outCount()), 'camera')
      }
    },
    [outCount, tuneSender],
  )

  const retune = useCallback(() => {
    const viewers = Math.max(1, outCount())
    for (const [key] of pcsRef.current) {
      if (dirOf(key) !== 'out') continue
      const senders = sendersRef.current.get(key)
      if (!senders) continue
      if (senders.screen.track) {
        const screen = senders.screen
        // O perfil reaplica o teto de partida; o medido vai junto para a troca de
        // gente na sala não abrir a mesma janela de 50 Mb/s da oferta.
        void tuneSender(screen, viewers, 'screen', screenCapRef.current.get(key)).then(() => {
          // O perfil reaplica o teto de banda, mas não pode desfazer a regulação:
          // entrar ou sair gente da sala devolvia 60 fps e 1080p no sender enquanto
          // o controlador continuava achando que estava tudo reduzido.
          const state = adaptiveRef.current.get(key)
          if (!state) return
          if (state.scale !== 1) void setSenderScale(screen, state.scale)
          if (state.fpsCap !== 60) void setSenderFramerate(screen, state.fpsCap)
        })
      }
      if (senders.camera.track) void tuneSender(senders.camera, viewers, 'camera')
    }
  }, [outCount, tuneSender])

  const offerTo = useCallback(
    async (peerId: string) => {
      const published = publishedRef.current
      // Só o microfone já é transmissão: a oferta vai com as quatro m-lines e o áudio
      // do mic preenchido, sem vídeo nenhum.
      if (!published.screen && !published.camera && !published.audio && !published.mic) return
      if (peerId === selfIdRef.current) return

      const key = connKey('out', peerId)
      // Já existe uma oferta em curso para este peer: guarda só uma repetição. Duas
      // ofertas simultâneas fechavam uma a conexão da outra.
      if (offerBusyRef.current.has(key)) {
        offerPendingRef.current.add(key)
        return
      }
      offerBusyRef.current.add(key)
      // Rede de segurança: se a oferta falhar no meio, o peer não pode ficar sem
      // novas ofertas para sempre.
      window.setTimeout(() => {
        if (!offerBusyRef.current.has(key)) return
        offerBusyRef.current.delete(key)
        offerPendingRef.current.delete(key)
        warnLog('rtc', 'oferta demorou demais; liberando a conexão', { peer: peerId })
      }, 15_000)
      closePc(key)

      const pc = new RTCPeerConnection(rtcConfig())
      pcsRef.current.set(key, pc)

      // Ordem fixa: tela (m0), câmera (m1), áudio do app (m2), microfone (m3). As
      // quatro nascem na oferta mesmo sem track, então ligar e desligar a câmera ou o
      // microfone no meio da transmissão é só replaceTrack — sem nova negociação e sem
      // tocar no caminho de reconexão. Um cliente antigo pega a primeira track de vídeo
      // (a tela) e a primeira de áudio (o som do app) e ignora o resto.
      const screenTx = pc.addTransceiver('video', { direction: 'sendonly' })
      const cameraTx = pc.addTransceiver('video', { direction: 'sendonly' })
      const audioTx = pc.addTransceiver('audio', { direction: 'sendonly' })
      const micTx = pc.addTransceiver('audio', { direction: 'sendonly' })
      sendersRef.current.set(key, {
        screen: screenTx.sender,
        camera: cameraTx.sender,
        audio: audioTx.sender,
        mic: micTx.sender,
      })

      // VP8 (o padrão do Chromium) só existe em software: 1080p60 de jogo satura a CPU
      // e o encoder entrega ~15 fps com a rede folgada. H.264 na frente usa o encoder de
      // hardware da placa, nos dois vídeos. Precisa acontecer antes do createOffer, que
      // é onde o Chrome decide os codecs que vão na oferta.
      for (const [role, transceiver] of [
        ['screen', screenTx],
        ['camera', cameraTx],
      ] as const) {
        const codecs = preferHardwareEncoding(transceiver)
        debugLog('rtc', 'codecs de vídeo oferecidos', {
          papel: role,
          preferido: codecs[0] ?? '',
          total: codecs.length,
        })
      }

      if (published.screen) await screenTx.sender.replaceTrack(published.screen).catch(() => {})
      if (published.camera) await cameraTx.sender.replaceTrack(published.camera).catch(() => {})
      if (published.audio) await audioTx.sender.replaceTrack(published.audio).catch(() => {})
      if (published.mic) await micTx.sender.replaceTrack(published.mic).catch(() => {})

      pc.onicecandidate = (event) => {
        if (!event.candidate) return
        send({ type: 'signal', to: peerId, data: { kind: 'candidate', pc: 'out', candidate: event.candidate.toJSON() } })
      }

      const offer = await pc.createOffer()
      if (offer.sdp) offer.sdp = withH264Level42(offer.sdp)
      await pc.setLocalDescription(offer)

      const viewers = Math.max(1, outCount())
      if (screenTx.sender.track) {
        // O teto medido vai no mesmo setParameters do perfil: sem isto a oferta devolvia
        // 50 Mb/s ao sender por até 500 ms, quando a conexão podia ser de 4 Mb/s.
        await tuneSender(screenTx.sender, viewers, 'screen', screenCapRef.current.get(key))
        // Conexão nova nasce com o perfil; a regulação vigente é reaplicada no mesmo
        // passo. Sem isto, um refazer de conexão devolvia 1080p60 ao sender enquanto o
        // controlador continuava em metade de resolução (e nunca reaplicava).
        const state = adaptiveRef.current.get(key)
        if (state) {
          if (state.scale !== 1) await setSenderScale(screenTx.sender, state.scale)
          if (state.fpsCap !== 60) await setSenderFramerate(screenTx.sender, state.fpsCap)
        }
      }
      if (cameraTx.sender.track) await tuneSender(cameraTx.sender, viewers, 'camera')
      if (audioTx.sender.track) tuneAudioSender(audioTx.sender)
      if (micTx.sender.track) tuneAudioSender(micTx.sender)

      // Conexão de saída nova: confere se a tela realmente sai por ela.
      if (screenTx.sender.track) ensureScreenDeliveryRef.current(key)

      debugLog('rtc', 'oferta enviada', {
        to: peerId,
        papeis: [
          published.screen ? 'screen' : null,
          published.camera ? 'camera' : null,
          published.audio ? 'audio' : null,
          published.mic ? 'mic' : null,
        ].filter(Boolean),
      })
      send({ type: 'signal', to: peerId, data: { kind: 'offer', pc: 'out', sdp: pc.localDescription } })
      offerBusyRef.current.delete(key)
      // Uma repetição pedida durante a oferta: a conexão nova substitui a que acabou
      // de ser negociada, então a repetição vale.
      if (offerPendingRef.current.delete(key)) void offerToRef.current(peerId)
    },
    [closePc, outCount, send, tuneSender],
  )

  useEffect(() => {
    offerToRef.current = offerTo
  }, [offerTo])

  // Confere se a tela está saindo de verdade depois de uma conexão nova. Duas
  // tentativas: acima disso o problema não é a corrida do encoder (captura parada,
  // conteúdo sem quadro novo) e refazer só derrubaria a imagem.
  const ensureScreenDelivery = useCallback(
    (key: string) => {
      const geracao = (screenWatchRef.current.get(key) ?? 0) + 1
      screenWatchRef.current.set(key, geracao)
      const vivo = () => screenWatchRef.current.get(key) === geracao

      // Conta quadros e bytes da conexão inteira (não só do sender guardado): assim a
      // medida não depende de qual sender o ref aponta depois de um refazer.
      const quadros = async (): Promise<{ quadros: number; bytes: number; encoder: string } | null> => {
        const pc = pcsRef.current.get(key)
        if (!pc) return null
        try {
          let quadros = 0
          let bytes = 0
          let encoder = ''
          const relatorio = await pc.getStats()
          relatorio.forEach((entrada: any) => {
            if (entrada.type === 'outbound-rtp' && entrada.kind === 'video') {
              quadros = Number(entrada.framesEncoded ?? entrada.framesSent ?? 0)
              bytes = Number(entrada.bytesSent ?? 0)
              encoder = String(entrada.encoderImplementation ?? '')
            }
          })
          return { quadros, bytes, encoder }
        } catch {
          return null
        }
      }

      const esperar = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))

      const conferir = async (): Promise<void> => {
        // Espera a negociação fechar: numa conexão nova isso leva alguns segundos e
        // desistir cedo era o que deixava passar justamente o caso do encoder parado.
        const limite = performance.now() + 15_000
        while (performance.now() < limite) {
          await esperar(700)
          if (!vivo() || !publishedRef.current.screen) return
          const atual = pcsRef.current.get(key)
          if (!atual) return
          if (atual.connectionState === 'connected') break
          if (atual.connectionState === 'failed' || atual.connectionState === 'closed') return
        }
        if (!vivo()) return
        const pc = pcsRef.current.get(key)
        const sender = sendersRef.current.get(key)?.screen
        if (!pc || !sender?.track || pc.connectionState !== 'connected') return
        const antes = await quadros()
        await esperar(1_500)
        if (!vivo()) return
        const depois = await quadros()
        // Orçamento por janela: o primeiro refazer resolve a corrida do encoder, mas
        // quando a captura parou de verdade cada conexão nova nasce sem quadro e
        // insistir vira laço. Depois do orçamento a conexão fica como está.
        const agora = performance.now()
        const usado = screenRetryRef.current.get(key)
        const refazimentos = usado && agora - usado.since <= 30_000 ? usado.count : 0
        const decisao = planSenderRecovery(
          antes ? antes.quadros : null,
          depois ? depois.quadros : null,
          refazimentos,
        )
        debugLog('rtc', 'vigia da tela: medida', {
          peer: peerOf(key),
          antes,
          depois,
          conexao: pc.connectionState,
          refazimentos,
          decisao,
        })
        if (decisao === 'ok') return
        if (decisao === 'desistir') {
          warnLog('rtc', 'sender da tela sem quadros; tentativas esgotadas', {
            peer: peerOf(key),
            refazimentos,
            quadros: depois?.quadros ?? null,
          })
          return
        }
        screenRetryRef.current.set(key, {
          count: refazimentos + 1,
          since: refazimentos === 0 ? agora : usado!.since,
        })
        warnLog('rtc', 'sender da tela sem quadros; refazendo a conexão', {
          peer: peerOf(key),
          refazimento: refazimentos + 1,
          quadros: depois?.quadros ?? null,
          bytes: depois?.bytes ?? null,
        })
        incrementMetric('rtc.screenRecoveries')
        // A conexão nova nasce com a própria vigilância (chamada de dentro do offerTo).
        screenWatchRef.current.delete(key)
        void offerToRef.current(peerOf(key))
      }

      void conferir()
    },
    [],
  )

  useEffect(() => {
    ensureScreenDeliveryRef.current = ensureScreenDelivery
  }, [ensureScreenDelivery])

  // Todo o desenho assume que a m-line da câmera, criada sem track e depois
  // preenchida com replaceTrack, passa a enviar sem nova negociação. Isso não dá
  // para garantir no código: o SDP é gerado pelo navegador e o próprio spec diz que
  // replaceTrack só envia se o envelope já negociado permitir (senão exige
  // renegociação). Se o outro lado aceitar a m-line como `inactive`, o sender fica
  // em zero para sempre. Aqui a entrega é verificada de fato: sem frames no sender
  // da câmera, a oferta daquele peer é refeita — com a track anexada antes do
  // createOffer, a negociação já nasce com mídia.
  const ensureCameraDelivery = useCallback(
    (track: MediaStreamTrack) => {
      const generation = ++cameraWatchRef.current

      const framesOf = async (sender: RTCRtpSender): Promise<number | null> => {
        try {
          let frames = 0
          const report = await sender.getStats()
          report.forEach((entry: any) => {
            if (entry.type === 'outbound-rtp' && entry.kind === 'video') {
              frames = Number(entry.framesEncoded ?? entry.framesSent ?? 0)
            }
          })
          return frames
        } catch {
          return null
        }
      }

      const measure = async () => {
        // A contagem é cumulativa no sender: guardar o valor de agora permite detectar
        // uma câmera que trocou de dispositivo sem nunca ter parado de enviar.
        const baseline = new Map<string, { sender: RTCRtpSender; frames: number }>()
        for (const [key] of pcsRef.current) {
          if (dirOf(key) !== 'out') continue
          const sender = sendersRef.current.get(key)?.camera
          if (!sender || sender.track !== track) continue
          // Só conexão que já estava de pé quando a câmera ligou. Uma recém-criada (o
          // modo "só a câmera" refaz a oferta com a track anexada) começa em zero por
          // construção e ainda está conectando: medir dela viraria reoferta à toa.
          const pc = pcsRef.current.get(key)
          if (!pc || pc.connectionState !== 'connected') continue
          const frames = await framesOf(sender)
          if (frames !== null) baseline.set(key, { sender, frames })
        }
        return baseline
      }

      const check = async (baseline: Map<string, { sender: RTCRtpSender; frames: number }>) => {
        if (cameraWatchRef.current !== generation || publishedRef.current.camera !== track) return
        const stalled: string[] = []
        for (const [key, entry] of baseline) {
          // Reconexão ou nova oferta recria o sender: a medida antiga não vale para ele.
          const sender = sendersRef.current.get(key)?.camera
          if (sender !== entry.sender || sender.track !== track) continue
          const pc = pcsRef.current.get(key)
          // Ainda conectando: sem veredito, para não refazer a oferta por engano.
          if (!pc || pc.connectionState !== 'connected') continue
          const frames = await framesOf(sender)
          if (frames !== null && frames <= entry.frames) stalled.push(peerOf(key))
        }
        if (cameraWatchRef.current !== generation) return
        for (const peerId of stalled) {
          warnLog('rtc', 'sender da câmera sem frames; refazendo a oferta', { peer: peerId })
          incrementMetric('rtc.cameraRecoveries')
          void offerTo(peerId)
        }
      }

      void (async () => {
        const baseline = await measure()
        // Sem conexão de saída (câmera publicada antes de alguém entrar) a oferta já
        // nasce com a track: não há o que vigiar.
        if (!baseline.size) return
        // Mesmo prazo do aviso de congelamento: antes disso a negociação ainda está
        // fechando e um zero seria falso positivo.
        window.setTimeout(() => void check(baseline), 4000)
      })()
    },
    [offerTo],
  )

  const handleSignal = useCallback(
    async (from: string, data: unknown) => {
      const payload = data as SignalPayload
      if (!payload || typeof payload.kind !== 'string') return
      if (from === selfIdRef.current) return

      if (payload.kind === 'receiver-stats') {
        const f = payload.feedback
        if (!f) return
        const num = (value: unknown) =>
          typeof value === 'number' && Number.isFinite(value) ? value : null
        receiverFeedbackRef.current.set(connKey('out', from), {
          fps: num(f.fps) ?? 0,
          jitterMs: num(f.jitterMs) ?? 0,
          lossPct: num(f.lossPct) ?? 0,
          freezes: num(f.freezes) ?? 0,
          droppedFrames: num(f.droppedFrames) ?? 0,
          freezeMs: num(f.freezeMs) ?? 0,
          width: num(f.width) ?? 0,
          height: num(f.height) ?? 0,
          decoder: String(f.decoder ?? ''),
          receivedAt: performance.now(),
        })
        return
      }

      if (payload.kind === 'request') {
        const published = publishedRef.current
        if (published.screen || published.camera || published.audio || published.mic) void offerTo(from)
        return
      }

      if (payload.kind === 'offer' && payload.sdp) {
        const key = connKey('in', from)
        closePc(key)
        // Uma oferta nova traz tracks novas: sem limpar, as antigas (já encerradas)
        // ficariam junto no stream do peer e o elemento de vídeo escolheria entre elas.
        clearRemote(from)

        const pc = new RTCPeerConnection(rtcConfig())
        pcsRef.current.set(key, pc)

        pc.onicecandidate = (event) => {
          if (!event.candidate) return
          send({ type: 'signal', to: from, data: { kind: 'candidate', pc: 'in', candidate: event.candidate.toJSON() } })
        }

        pc.ontrack = (event) => {
          // Oferta de quem não está marcado como ao vivo é transmissão recusada pelo
          // servidor (cadeado ou limite): não vale gastar banda com ela.
          if (!peersRef.current.get(from)?.live) return
          const entry = ensureRemote(from)
          if (event.track.kind === 'audio') {
            // m3 é o microfone, que tem stream e volume próprios. O som da captura da
            // tela (m2) vai nos dois vídeos, para o tile em uso nunca ficar mudo.
            if (audioRoleForMid(event.transceiver?.mid) === 'mic') {
              entry.mic.addTrack(event.track)
              event.track.addEventListener('ended', () => {
                entry.mic.removeTrack(event.track)
                commitRemote()
              })
            } else {
              entry.screen.addTrack(event.track)
              entry.camera.addTrack(event.track)
            }
          } else {
            // O papel vem da ordem fixa da oferta (tela = m0, câmera = m1): o mid é a
            // única marca que chega junto com a track.
            const role = videoRoleForMid(event.transceiver?.mid)
            const target = role === 'camera' ? entry.camera : entry.screen
            target.addTrack(event.track)
            event.track.addEventListener('ended', () => {
              target.removeTrack(event.track)
              commitRemote()
            })
          }
          commitRemote()
        }

        pc.onconnectionstatechange = () => {
          if (pc.connectionState === 'connected') {
            retriesRef.current.delete(from)
            return
          }
          if (pc.connectionState !== 'failed') return
          // Quem recebe pede uma oferta nova, até 3 vezes por transmissor.
          const tries = retriesRef.current.get(from) ?? 0
          if (tries >= 3) {
            warnLog('rtc', 'conexão de entrada falhou e as tentativas acabaram', { peer: from, tries })
            return
          }
          warnLog('rtc', 'conexão de entrada falhou; pedindo nova oferta', { peer: from, tries: tries + 1 })
          incrementMetric('rtc.offerRetries')
          retriesRef.current.set(from, tries + 1)
          send({ type: 'signal', to: from, data: { kind: 'request' } })
        }

        await pc.setRemoteDescription(payload.sdp)
        await flushCandidates(key, pc)

        const answer = await pc.createAnswer()
        // O nível 4.2 vai nas duas mãos: a resposta também carrega o fmtp do H.264.
        if (answer.sdp) answer.sdp = withH264Level42(answer.sdp)
        await pc.setLocalDescription(answer)
        debugLog('rtc', 'resposta enviada', { to: from })
        send({ type: 'signal', to: from, data: { kind: 'answer', pc: 'in', sdp: pc.localDescription } })
        return
      }

      if (payload.kind === 'answer' && payload.sdp) {
        const key = connKey('out', from)
        const pc = pcsRef.current.get(key)
        if (!pc) return
        await pc.setRemoteDescription(payload.sdp)
        // A transmissão começa na resolução original. O antigo arranque em 640×360
        // para qualquer resposta H.264 era qualidade fixa baixa: a pessoa com banda
        // e placa boas ficava com metade dos pixels a sessão inteira. Quem decide
        // reduzir é o controlador, com QP/fps medidos (ver adaptive.ts).
        await flushCandidates(key, pc)
        // O que o outro lado aceitou, na ordem da oferta: tela (m0), câmera (m1),
        // áudio do app (m2), microfone (m3). `recvonly` é o esperado; `inactive` na
        // câmera explica por que nenhum frame chega e é o caso que a vigilância corrige.
        const directions = sdpDirections(pc.remoteDescription?.sdp ?? '')
        debugLog('rtc', 'direções aceitas na resposta', {
          tela: directions[0] ?? '',
          camera: directions[1] ?? '',
          audio: directions[2] ?? '',
          mic: directions[3] ?? '',
        })
        return
      }

      if (payload.kind === 'candidate' && payload.candidate) {
        // A candidata vem marcada com a conexão de quem a gerou; a nossa é a oposta
        // (a saída dele é a nossa entrada). Usar o mesmo rótulo aqui procurava uma
        // conexão que não existe, a candidata era descartada e o ICE nunca fechava:
        // cada um via o próprio preview e a tela do outro ficava preta.
        const key = connKey(payload.pc === 'in' ? 'out' : 'in', from)
        const pc = pcsRef.current.get(key)
        if (!pc) return
        if (pc.remoteDescription) {
          await pc.addIceCandidate(payload.candidate).catch(() => {})
        } else {
          const queued = candidateQueue.current.get(key) ?? []
          queued.push(payload.candidate)
          candidateQueue.current.set(key, queued)
        }
      }
    },
    [clearRemote, closePc, commitRemote, ensureRemote, flushCandidates, offerTo, send],
  )

  const unpublish = useCallback(() => {
    // Só as conexões de saída são nossas: as de entrada são de quem transmite para
    // nós e continuam de pé quando a nossa transmissão acaba.
    for (const key of [...pcsRef.current.keys()]) {
      if (dirOf(key) === 'out') closePc(key)
    }

    const stream = localStreamRef.current
    const camera = localCameraStreamRef.current
        // As tracks de áudio publicadas (app e microfone) vivem fora da captura: parar
    // aqui mataria o som para o resto da sala.
    const keepAudio = publishedRef.current.audio
    const keepMic = publishedRef.current.mic
    localStreamRef.current = null
    localCameraStreamRef.current = null

    publishedRef.current = { screen: null, camera: null, audio: null, mic: null }
    stream?.getTracks().forEach((track) => {
      if (track !== keepAudio && track !== keepMic) track.stop()
    })
    camera?.getTracks().forEach((track) => track.stop())
    infoLog('rtc', 'transmissão despublicada', {
      tracks: [...(stream?.getTracks() ?? []), ...(camera?.getTracks() ?? [])].map((track) => track.kind),
    })

    setLocalStream(null)
    setLocalCameraStream(null)
    announceLive(false)
  }, [announceLive, closePc])

  // A tela acabou (fonte fechada, "parar compartilhamento" do sistema): encerra só ela.
  // Com a câmera no ar a transmissão continua; sem ela, a sala volta a "não estou
  // transmitindo".
  const endScreen = useCallback(() => {
    const stream = localStreamRef.current
    // O áudio não entra aqui: as tracks publicadas vivem fora da captura, e quem
    // decide se continuam no ar é a sala (o microfone é uma track à parte).
    const keepAudio = publishedRef.current.audio
    const keepMic = publishedRef.current.mic
    publishedRef.current.screen = null
    localStreamRef.current = null
    stream?.getTracks().forEach((track) => {
      if (track !== keepAudio && track !== keepMic) track.stop()
    })
    setLocalStream(null)
    applyTrack('screen', null)
    infoLog('rtc', 'captura da tela encerrada', {
      camera: Boolean(publishedRef.current.camera),
      audio: Boolean(publishedRef.current.audio),
    })
    if (!publishedRef.current.camera && !publishedRef.current.audio && !publishedRef.current.mic)
      unpublishRef.current()
    // Sobrou câmera ou microfone: avisa que a tela saiu. Com a câmera no ar o `video`
    // não muda, e é justamente o `screen` que faz o palco trocar para ela sem esperar
    // por frame perdido. Só o microfone também libera a vaga de vídeo.
    else announceLive()
  }, [announceLive, applyTrack])

  // Desliga só a câmera. Sem tela no ar, isso encerra a transmissão de verdade.
  const stopCamera = useCallback(() => {
    if (!publishedRef.current.camera) return
    publishedRef.current.camera = null
    const stream = localCameraStreamRef.current
    localCameraStreamRef.current = null
    stream?.getTracks().forEach((track) => track.stop())
    setLocalCameraStream(null)
    // Invalida uma vigilância que ainda estivesse esperando o prazo.
    cameraWatchRef.current += 1
    applyTrack('camera', null)
    infoLog('rtc', 'câmera desligada', { screen: Boolean(publishedRef.current.screen) })
    if (!publishedRef.current.screen && !publishedRef.current.audio && !publishedRef.current.mic)
      unpublishRef.current()
    // Com o microfone no ar, a transmissão continua e a vaga de vídeo volta ao teto.
    else if (!publishedRef.current.screen) announceLive()
  }, [announceLive, applyTrack])

  useEffect(() => {
    unpublishRef.current = unpublish
  }, [unpublish])

  useEffect(() => {
    endScreenRef.current = endScreen
  }, [endScreen])

  useEffect(() => {
    stopCameraRef.current = stopCamera
  }, [stopCamera])

  // Liga ou desliga o som da transmissão (o áudio do app), sem tocar no microfone:
  // são tracks separadas, então cada uma tem o seu volume no espectador. A track é a
  // mesma durante toda a sala, então não há renegociação.
  const setAudio = useCallback(
    (track: MediaStreamTrack | null) => {
      if (publishedRef.current.audio === track) return
      publishedRef.current.audio = track
      applyTrack('audio', track)
      infoLog('rtc', 'áudio da transmissão publicado', { label: track?.label ?? null })
      if (publishedRef.current.screen || publishedRef.current.camera) return
      if (!track) {
        // Sem microfone também não sobrou nada no ar.
        if (!publishedRef.current.mic) unpublishRef.current()
        return
      }
      announceLive()
      for (const peerId of peersRef.current.keys()) void offerTo(peerId)
    },
    [announceLive, applyTrack, offerTo],
  )

  // Liga ou desliga o microfone. Ele vai numa m-line própria (m3): silenciar o som da
  // transmissão no espectador não toca mais na voz de quem fala. Sem tela nem câmera,
  // o microfone sozinho é uma transmissão.
  const setMic = useCallback(
    (track: MediaStreamTrack | null) => {
      if (publishedRef.current.mic === track) return
      publishedRef.current.mic = track
      applyTrack('mic', track)
      infoLog('rtc', 'microfone publicado', { label: track?.label ?? null })
      if (publishedRef.current.screen || publishedRef.current.camera || publishedRef.current.audio) return
      if (!track) {
        unpublishRef.current()
        return
      }
      announceLive()
      for (const peerId of peersRef.current.keys()) void offerTo(peerId)
    },
    [announceLive, applyTrack, offerTo],
  )

  const publish = useCallback(
    (stream: MediaStream) => {
      const video = stream.getVideoTracks()[0] ?? null
      const audio = stream.getAudioTracks()[0] ?? null
      publishedRef.current.screen = video
      publishedRef.current.audio = audio
      localStreamRef.current = stream
      setLocalStream(stream)
      if (video) {
        // A dica vem do perfil escolhido ("detail" ou "text") e acompanha o
        // maintain-resolution da tela: a dica e a política puxam para o mesmo lado —
        // detalhe primeiro, frame rate depois. Com "motion" o encoder tratava a tela
        // como câmera e baixava a resolução justamente o que a política protege.
        video.contentHint = qualityProfile(quality).contentHint
        // A tela sozinha encerra; com a câmera no ar, só a tela sai.
        video.addEventListener('ended', () => endScreenRef.current())
      }
      if (audio) audio.contentHint = 'music'
      // O servidor confirma com um `live`; se recusar (cadeado ou teto de três), manda
      // um aviso e a captura é desfeita.
      infoLog('rtc', 'transmissão publicada', {
        tracks: stream.getTracks().map((track) => ({ kind: track.kind, label: track.label, state: track.readyState })),
        camera: Boolean(publishedRef.current.camera),
        peers: peersRef.current.size,
      })
      send({
        type: 'live',
        live: true,
        video: Boolean(video || publishedRef.current.camera),
        screen: Boolean(video),
      })
      for (const peerId of peersRef.current.keys()) void offerTo(peerId)
    },
    [offerTo, send],
  )

  // Publica a câmera (ou troca a que está no ar). O stream vem do getUserMedia: a
  // track anterior só é parada depois que os senders apontam para a nova.
  const startCamera = useCallback(
    (stream: MediaStream) => {
      const track = stream.getVideoTracks()[0]
      if (!track) return
      const previous = localCameraStreamRef.current
      localCameraStreamRef.current = stream
      setLocalCameraStream(stream)
      publishedRef.current.camera = track
      track.contentHint = 'motion'
      track.addEventListener('ended', () => stopCameraRef.current())
      previous?.getTracks().forEach((old) => {
        if (old !== track) old.stop()
      })
      applyTrack('camera', track)
      infoLog('rtc', 'câmera ligada', { label: track.label, settings: track.getSettings() })
      // Se o sender já existe (câmera ligada depois da tela), confere se a mídia
      // começou a sair; refazer a oferta é o conserto quando a m-line não a aceitou.
      ensureCameraDelivery(track)
      // Câmera sozinha é uma transmissão: avisa a sala e chama quem já está nela.
      if (!publishedRef.current.screen) {
        announceLive()
        for (const peerId of peersRef.current.keys()) void offerTo(peerId)
      }
    },
    [announceLive, applyTrack, ensureCameraDelivery, offerTo],
  )

  const replaceCapture = useCallback(
    (stream: MediaStream) => {
      // Sem nada no ar (tela, câmera ou microfone), isto é uma publicação nova.
      if (
        !publishedRef.current.screen &&
        !publishedRef.current.camera &&
        !publishedRef.current.audio &&
        !publishedRef.current.mic
      ) {
        publish(stream)
        return
      }

      const previous = localStreamRef.current
      const video = stream.getVideoTracks()[0] ?? null
      // A tela pode entrar numa transmissão que já estava no ar (câmera ligada antes
      // de compartilhar): o último `live` dizia `screen: false`, e quem assiste
      // descarta a m-line da tela por causa disso. Só o aviso abaixo faz o tile
      // aparecer — a track em si já vai pelo replaceTrack, sem renegociar.
      const hadScreen = Boolean(publishedRef.current.screen)
      if (video) {
        // A recaptura é tela como a publicação: mesma dica, senão a track trocada
        // voltava para o caminho de câmera e perdia resolução de novo.
        video.contentHint = qualityProfile(quality).contentHint
        video.addEventListener('ended', () => endScreenRef.current())
      }

      publishedRef.current.screen = video
      localStreamRef.current = stream
      setLocalStream(stream)

      // Troca a track sem renegociar: os espectadores não veem o vídeo parar. O áudio
      // não entra aqui: é a mesma mistura da sala, que só muda de fonte por dentro.
      if (video) {
        applyTrack('screen', video)
        if (!hadScreen) announceLive()
      }

      // A recaptura de vídeo reaproveita a mistura que já está no ar: parar tudo o que
      // veio da captura anterior matava o som (e o microfone) junto.
      if (previous) {
        const kept = new Set(stream.getTracks())
        if (previous.getAudioTracks()[0] === publishedRef.current.audio) kept.add(publishedRef.current.audio)
        previous.getTracks().forEach((track) => {
          if (!kept.has(track)) track.stop()
        })
      }
    },
    [announceLive, applyTrack, publish],
  )

  // Cadeado: só o criador alterna, e o servidor é quem garante isso.
  const setLockedRoom = useCallback(
    (next: boolean) => {
      send({ type: 'lock', locked: next })
    },
    [send],
  )

  useEffect(() => {
    const signaling = new Signaling(
      signalingUrl(),
      (message: ServerMessage) => {
        switch (message.type) {
          case 'joined': {
            // O id muda a cada conexão: se já tínhamos um, o servidor voltou e nos
            // reconectamos — não é uma entrada nova na sala.
            const reconnected = selfIdRef.current !== null

            selfIdRef.current = message.self.id
            setSelfId(message.self.id)
            setSelfClient(message.self.client ?? message.self.id)
            setOwnerId(message.room.ownerId)
            ownerIdRef.current = message.room.ownerId
            setLocked(message.room.locked)
            const others = message.peers.filter((peer) => peer.id !== message.self.id)
            peersRef.current = new Map(others.map((peer) => [peer.id, peer]))
            setPeers(others)
            setState('joined')

            if (reconnected) {
              infoLog('rtc', 'reconectado à sala; refazendo a malha', { peers: others.length })
              incrementMetric('rtc.reconnects')
              // Todo mundo chegou com id novo e as conexões antigas ainda estariam
              // mandando vídeo em duplicidade: refaz a malha do zero.
              for (const key of [...pcsRef.current.keys()]) closePc(key)
              clearAllRemote()
              retriesRef.current.clear()

              if (!publishedRef.current.screen && !publishedRef.current.camera) {
                // Quem assiste pede uma oferta nova a cada transmissor que continua
                // no ar — sem isso a tela ficaria na espera até alguém reofertar.
                for (const peer of others) {
                  if (peer.live) send({ type: 'signal', to: peer.id, data: { kind: 'request' } })
                }
              }
            }

            // O `live` de publish pode ter saído antes de o socket abrir (ou antes de
            // o servidor nos registrar na sala) e é descartado: a sala ficaria achando
            // que não estamos no ar e ninguém pediria o vídeo. Reanuncia a cada
            // entrada, não só na reconexão, e chama cada presente.
            const published = publishedRef.current
            if (published.screen || published.camera || published.audio || published.mic) {
              announceLive()
              for (const peer of others) void offerTo(peer.id)
            }
            break
          }

          case 'peer-joined':
            // Só avisa quem já estava na sala: a lista inicial chega em 'joined' e
            // não passa por aqui, então entrar numa sala cheia não vira rajada de sons.
            playJoin()
            upsertPeer(message.peer)
            const published = publishedRef.current
            if (published.screen || published.camera || published.audio || published.mic) {
              void offerTo(message.peer.id)
              retune()
            }
            break

          case 'peer-left': {
            const gone = peersRef.current.get(message.id)
            // Só quem realmente estava na lista: 'peer-left' repetido ou de alguém
            // que nunca entrou não deve soar.
            if (gone) playLeave()
            peersRef.current.delete(message.id)
            setPeers([...peersRef.current.values()])
            closePc(connKey('in', message.id))
            closePc(connKey('out', message.id))
            // O id do peer não volta (é o id da conexão nova do servidor), então o teto
            // guardado para ele não serve mais.
            screenCapRef.current.delete(connKey('out', message.id))
            clearRemote(message.id)
            retune()
            break
          }

          case 'live': {
            if (message.from === selfIdRef.current) break
            const peer = peersRef.current.get(message.from)
            // `video` e `screen` com as quedas para servidor antigo (testadas em
            // lib/signaling): sem `screen` o papel fica desconhecido e quem decide é o
            // palco, pelos quadros que chegam.
            const { video, screen } = rolesFromLive(message)
            if (!peer || peer.live === message.live) {
              // O `video` e o `screen` podem mudar sem o `live` mudar (microfone no ar,
              // tela sai e fica a câmera): a lista de quem ocupa vaga na sala e o palco
              // são atualizados mesmo assim.
              if (peer && (peer.video !== video || peer.screen !== screen)) {
                upsertPeer({ ...peer, video, screen })
              }
              break
            }
            upsertPeer({
              ...peer,
              live: message.live,
              video,
              screen,
            })
            if (!message.live) {
              closePc(connKey('in', message.from))
              clearRemote(message.from)
            }
            break
          }

          case 'lock':
            setLocked(message.locked)
            setOwnerId(message.ownerId)
            ownerIdRef.current = message.ownerId
            break

          case 'notice':
            // A captura já tinha começado: desfaz para não ficar um preview local de
            // uma transmissão que o servidor não aceitou. O aviso vai para o Room, que
            // fecha o microfone junto — senão o ícone ficaria aceso sem nada no ar.
            if (message.code === 'publish-denied' || message.code === 'limit') {
              setDenied({ id: Date.now(), message: message.message })
              unpublishRef.current()
            }
            break

          case 'signal':
            void handleSignal(message.from, message.data)
            break

          case 'error':
            warnLog('room', 'erro do servidor de sinalização', { message: message.message })
            setError(message.message)
            setState('error')
            break
        }
      },
      (status) => {
        if (status === 'open') {
          // create=true marca a posse da sala para quem clicou em "Criar uma sala".
          sigRef.current?.send({ type: 'join', room, name, create: isOwner, clientId: localClientId(), replace: true })
        }
      },
    )

    sigRef.current = signaling

    return () => {
      signaling.close()
      for (const pc of pcsRef.current.values()) pc.close()
      pcsRef.current.clear()
      localStreamRef.current?.getTracks().forEach((track) => track.stop())
      localCameraStreamRef.current?.getTracks().forEach((track) => track.stop())
      localStreamRef.current = null
      localCameraStreamRef.current = null
      publishedRef.current = { screen: null, camera: null, audio: null, mic: null }
      sendersRef.current.clear()
      remoteRef.current.clear()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, name, isOwner])

  // Amostra a cada segundo o que está saindo de verdade para cada espectador, por
  // papel: tela e câmera têm senders próprios e podem estar limitadas por motivos
  // diferentes.
  useEffect(() => {
    if (!localStream && !localCameraStream) {
      setStats(EMPTY_STATS)
      return
    }

    let stopped = false
    const previous = new Map<
      string,
      {
        bytes: number
        at: number
        frames: number
        qpSum: number
        encode: number
        packets: number
        sendDelay: number
      }
    >()

    const sample = async () => {
      const rows: PeerStat[] = []
      let total = 0
      let sent = 0
      let screenSent = 0
      let captureFps: number | null = null

      for (const [key, pc] of pcsRef.current) {
        if (dirOf(key) !== 'out' || pc.connectionState !== 'connected') continue
        const senders = sendersRef.current.get(key)
        if (!senders) continue
        const peerId = peerOf(key)

        // O relatório da conexão dá o caminho (RTT, estimativa e candidatos); o do
        // sender, o que ele manda.
        let rtt: number | null = null
        let availableKbps: number | null = null
        let route = ''
        try {
          const report = await pc.getStats()
          const byId = new Map<string, any>()
          report.forEach((entry) => byId.set(entry.id, entry))
          const transport = [...byId.values()].find((entry) => entry.type === 'transport')
          const pair = transport?.selectedCandidatePairId ? byId.get(transport.selectedCandidatePairId) : null
          rtt = typeof pair?.currentRoundTripTime === 'number' ? Math.round(pair.currentRoundTripTime * 1000) : null
          if (typeof pair?.availableOutgoingBitrate === 'number') {
            availableKbps = Math.round(pair.availableOutgoingBitrate / 1000)
          }
          const local = pair?.localCandidateId ? byId.get(pair.localCandidateId) : null
          const remote = pair?.remoteCandidateId ? byId.get(pair.remoteCandidateId) : null
          route =
            local?.candidateType && remote?.candidateType
              ? `${local.candidateType}→${remote.candidateType}`
              : ''
        } catch {
          // sem RTT a linha ainda vale
        }

        for (const role of ['screen', 'camera'] as const) {
          const sender = senders[role]
          if (!sender?.track) continue
          let entries: any[]
          try {
            const report = await sender.getStats()
            entries = []
            report.forEach((entry: any) => entries.push(entry))
          } catch {
            continue
          }

          // Sender com RTX publica mais de um outbound-rtp. O primário é o que tem
          // `framesEncoded`; escolher o RTX deixaria a linha com bytes e fps zerados.
          const video =
            entries.find(
              (entry) =>
                entry.type === 'outbound-rtp' &&
                entry.kind === 'video' &&
                entry.framesEncoded !== undefined,
            ) ?? entries.find((entry) => entry.type === 'outbound-rtp' && entry.kind === 'video')
          if (!video) continue

          // Frames que CHEGAM da captura daquele papel, antes do encoder. Sem isso, o
          // relatório só mostra o que saiu: um fps baixo não diz se a captura parou de
          // entregar ou se o encoder é que não está dando conta.
          const source = entries.find((entry) => entry.type === 'media-source' && entry.kind === 'video')
          if (role === 'screen' && source && typeof source.framesPerSecond === 'number') {
            captureFps = Math.round(source.framesPerSecond)
          }

          // Retransmissão (RTX/NACK) também conta em `bytesSent`, mas não é imagem:
          // somá-la inflava a taxa real e fazia o painel mostrar entrega acima do alvo.
          const bytes = Number(video.bytesSent ?? 0) - Number(video.retransmittedBytesSent ?? 0)
          const at = Number(video.timestamp ?? performance.now())
          const frames = Number(video.framesEncoded ?? video.framesSent ?? 0)
          const qpAvailable = video.qpSum !== undefined && Number.isFinite(Number(video.qpSum))
          const qpSum = Number(video.qpSum ?? 0)
          const encode = Number(video.totalEncodeTime ?? 0)
          const packets = Number(video.packetsSent ?? 0)
          const sendDelay = Number(video.totalPacketSendDelay ?? 0)
          // O sender é a referência: duas tracks do mesmo peer não compartilham contador.
          const statKey = `${key}:${role}`
          const last = previous.get(statKey)
          const kbps = last && at > last.at ? Math.max(0, ((bytes - last.bytes) * 8) / (at - last.at)) : 0
          // QP e tempo de encode são cumulativos: a média da janela é a diferença
          // dividida pelos quadros que o encoder produziu nela. Sem isso o painel só
          // mostrava a média desde o início da transmissão.
          const qp =
            qpAvailable && last && frames > last.frames
              ? (qpSum - last.qpSum) / (frames - last.frames)
              : null
          const encodeMs =
            last && frames > last.frames ? ((encode - last.encode) / (frames - last.frames)) * 1000 : 0
          const sendDelayMs =
            last && packets > last.packets
              ? ((sendDelay - last.sendDelay) / (packets - last.packets)) * 1000
              : 0
          previous.set(statKey, { bytes, at, frames, qpSum, encode, packets, sendDelay })
          total += kbps
          sent += frames
          if (role === 'screen') screenSent += frames

          const params = (() => {
            try {
              return sender.getParameters()
            } catch {
              return null
            }
          })()
          const encoding = params?.encodings?.[0]
          const maxBitrateKbps = Math.round(Number(encoding?.maxBitrate ?? 0) / 1000)
          const maxFramerate = Math.round(Number(encoding?.maxFramerate ?? 0))
          const scale = Number(encoding?.scaleResolutionDownBy ?? 1)

          const codecEntry = entries.find((entry) => entry.type === 'codec' && entry.id === video.codecId)
          const encoder = String(video.encoderImplementation ?? '')
          const codec =
            String(codecEntry?.mimeType ?? '').replace('video/', '') ||
            (/H\.?264/i.test(encoder) ? 'H264' : '')
          const remoteIn = entries.find(
            (entry) =>
              entry.type === 'remote-inbound-rtp' &&
              entry.kind === 'video' &&
              entry.localId === video.id,
          )
          const lossPct =
            typeof remoteIn?.fractionLost === 'number'
              ? Math.round(remoteIn.fractionLost * 1000) / 10
              : 0
          const limiterDurations =
            video.qualityLimitationDurations && typeof video.qualityLimitationDurations === 'object'
              ? Object.fromEntries(
                  Object.entries(video.qualityLimitationDurations).map(([name, value]) => [
                    name,
                    Math.round(Number(value) * 10) / 10,
                  ]),
                )
              : {}

          rows.push({
            id: peerId,
            role,
            kbps: Math.round(kbps),
            fps: Math.round(Number(video.framesPerSecond ?? 0)),
            width: Number(video.frameWidth ?? 0),
            height: Number(video.frameHeight ?? 0),
            rtt,
            // O campo do Chrome é `qualityLimitationReason` ("cpu", "bandwidth", "other").
            // Com o nome errado o relatório saía sempre com "limite" vazio, justo o dado
            // que diz se o problema é a máquina ou a rede.
            limiter: String(video.qualityLimitationReason ?? ''),
            encoderImplementation: encoder,
            powerEfficientEncoder:
              typeof video.powerEfficientEncoder === 'boolean' ? video.powerEfficientEncoder : null,
            targetKbps:
              Number(video.targetBitrate) > 0 ? Math.round(Number(video.targetBitrate) / 1000) : 0,
            availableKbps,
            qp: qp !== null && Number.isFinite(qp) ? Math.round(qp * 10) / 10 : null,
            bpp: bitsPerPixel(
              Number(video.targetBitrate ?? 0),
              Number(video.frameWidth ?? 0),
              Number(video.frameHeight ?? 0),
              Number(video.framesPerSecond ?? 0),
            ),
            codec,
            route,
            lossPct,
            nack: Number(video.nackCount ?? 0),
            pli: Number(video.pliCount ?? 0),
            fir: Number(video.firCount ?? 0),
            encodeMs: Math.round(encodeMs * 10) / 10,
            sendDelayMs: Math.round(sendDelayMs * 10) / 10,
            captureFps: captureFps ?? 0,
            maxBitrateKbps,
            maxFramerate,
            scale: Math.round(scale * 100) / 100,
            limiterDurations,
          })
        }
      }

      if (stopped) return

      // Registra a troca de codificador (normalmente só uma vez por transmissão):
      // hardware em uso é a resposta que o painel não dava.
      const encoderNow = rows.map((row) => row.encoderImplementation).find(Boolean) ?? ''
      if (encoderNow && encoderNow !== encoderSeenRef.current) {
        encoderSeenRef.current = encoderNow
        const hardware = rows.find((row) => row.encoderImplementation === encoderNow)?.powerEfficientEncoder
        infoLog('rtc', 'codificador de vídeo em uso', { encoder: encoderNow, hardware: hardware ?? null })
      }

      if (captureFps !== null) recordMetric('capture.deliveredFps', captureFps)
      recordMetric('rtc.outKbps', Math.round(total))
      recordMetric('rtc.viewers', rows.length)
      for (const row of rows) {
        recordMetric('rtc.fps', row.fps)
        recordMetric('rtc.rttMs', row.rtt ?? 0)
        if (row.limiter) recordMetric('rtc.limiter.' + row.limiter, 1)
      }

      const screenSettings = publishedRef.current.screen?.getSettings()
      const cameraSettings = publishedRef.current.camera?.getSettings()
      const describe = (settings?: MediaTrackSettings) =>
        settings?.width && settings?.height
          ? { width: settings.width, height: settings.height, fps: Math.round(settings.frameRate ?? 0) }
          : null

      setStats({
        outKbps: Math.round(total),
        capture: describe(screenSettings),
        camera: describe(cameraSettings),
        peers: rows,
        sentFrames: sent,
        // Só a tela conta para o aviso de congelamento: o PiP pode seguir andando sem
        // esconder uma tela parada.
        screenFrames: screenSent,
        // As linhas são por papel: o que conta como espectador é o número de peers.
        connectedPeers: new Set(rows.map((row) => row.id)).size,
      })
    }

    void sample()
    const timer = window.setInterval(() => void sample(), 1000)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [localStream, localCameraStream])

  // Controlador da tela: a cada 2 s separa problema de rede, de CPU e de estimativa
  // travada. Reduz frame rate, escala a resolução do H.264 de hardware de forma
  // reversível ou refaz a conexão; nunca troca o encoder por software nem fixa
  // qualidade baixa.
  useEffect(() => {
    let stopped = false

    const monitor = async () => {
      const recoveries: string[] = []

      for (const [key, pc] of pcsRef.current) {
        if (dirOf(key) !== 'out' || pc.connectionState !== 'connected') continue
        const sender = sendersRef.current.get(key)?.screen
        if (!sender?.track) continue

        let entries: any[] = []
        try {
          const report = await sender.getStats()
          report.forEach((entry: any) => entries.push(entry))
        } catch {
          continue
        }

        const video =
          entries.find(
            (entry) =>
              entry.type === 'outbound-rtp' &&
              entry.kind === 'video' &&
              entry.framesEncoded !== undefined,
          ) ?? entries.find((entry) => entry.type === 'outbound-rtp' && entry.kind === 'video')
        if (!video) continue

        // Só os bytes de imagem: a retransmissão de NACK/RTX não é o que o encoder
        // produziu e inflava a taxa usada nas decisões.
        const bytes = Number(video.bytesSent ?? 0) - Number(video.retransmittedBytesSent ?? 0)
        const at = Number(video.timestamp ?? performance.now())
        const frames = Number(video.framesEncoded ?? 0)
        const qpAvailable = video.qpSum !== undefined && Number.isFinite(Number(video.qpSum))
        const qpSum = Number(video.qpSum ?? 0)
        const last = adaptivePrevRef.current.get(key) ?? { bytes: 0, at: 0, frames: 0, qpSum: 0 }
        const kbps =
          last.at > 0 && at > last.at ? Math.max(0, ((bytes - last.bytes) * 8) / (at - last.at)) : 0
        const qp =
          qpAvailable && last.frames > 0 && frames > last.frames
            ? (qpSum - last.qpSum) / (frames - last.frames)
            : null
        adaptivePrevRef.current.set(key, { bytes, at, frames, qpSum })
        // Primeira amostra só serve de referência para a próxima janela.
        if (last.at === 0) continue

        let pair: any = null
        try {
          const report = await pc.getStats()
          const byId = new Map<string, any>()
          report.forEach((entry: any) => byId.set(entry.id, entry))
          const transport = [...byId.values()].find((entry) => entry.type === 'transport')
          pair = transport?.selectedCandidatePairId
            ? byId.get(transport.selectedCandidatePairId)
            : null
        } catch {
          // sem estimativa; a amostra ainda vale pelo alvo e pelo QP
        }

        const remoteIn = entries.find(
          (entry) =>
            entry.type === 'remote-inbound-rtp' &&
            entry.kind === 'video' &&
            entry.localId === video.id,
        )
        const codecEntry = entries.find((entry) => entry.type === 'codec' && entry.id === video.codecId)
        const encoder = String(video.encoderImplementation ?? '')
        // Fps que a captura entrega de verdade. `getSettings().frameRate` é o valor
        // pedido (60), não o que a fonte está produzindo: um jogo a 30 fps apareceria
        // como "encoder caindo" e derrubaria a resolução sem motivo.
        const mediaSource = entries.find(
          (entry) => entry.type === 'media-source' && entry.kind === 'video',
        )
        const senderParams = (() => {
          try {
            return sender.getParameters()
          } catch {
            return null
          }
        })()
        const appliedCapKbps = Math.round(Number(senderParams?.encodings?.[0]?.maxBitrate ?? 0) / 1000)
        const feedback = receiverFeedbackRef.current.get(key)
        const receiverAgeMs = feedback ? Math.round(performance.now() - feedback.receivedAt) : null
        const current: AdaptiveSample = {
          // O controlador usa um relógio monotônico; `video.timestamp` do RTCStats
          // pode vir em outra base (epoch) e não serve para comparar intervalos.
          at: performance.now(),
          kbps: Math.round(kbps),
          targetKbps:
            Number(video.targetBitrate) > 0 ? Math.round(Number(video.targetBitrate) / 1000) : null,
          availableKbps:
            typeof pair?.availableOutgoingBitrate === 'number'
              ? Math.round(pair.availableOutgoingBitrate / 1000)
              : null,
          qp: qp !== null && Number.isFinite(qp) ? Math.round(qp * 10) / 10 : null,
          capKbps: appliedCapKbps,
          codec:
            String(codecEntry?.mimeType ?? '').replace('video/', '') ||
            (/H\.?264/i.test(encoder) ? 'H264' : ''),
          limiter: String(video.qualityLimitationReason ?? ''),
          fps: Math.round(Number(video.framesPerSecond ?? 0)),
          role: 'screen',
          // Tamanho codificado com a escala aplicada: a conta de bits por pixel da
          // resolução nativa usa este valor vezes a escala do controlador.
          width: Number(video.frameWidth ?? 0),
          height: Number(video.frameHeight ?? 0),
          sourceFps: Number(
            mediaSource?.framesPerSecond ??
              localStreamRef.current?.getVideoTracks()[0]?.getSettings().frameRate ??
              0,
          ),
          powerEfficient:
            typeof video.powerEfficientEncoder === 'boolean' ? video.powerEfficientEncoder : null,
          rttMs:
            typeof pair?.currentRoundTripTime === 'number'
              ? Math.round(pair.currentRoundTripTime * 1000)
              : null,
          lossPct:
            typeof remoteIn?.fractionLost === 'number'
              ? Math.round(remoteIn.fractionLost * 1000) / 10
              : null,
          receiverFps: feedback?.fps ?? null,
          receiverJitterMs: feedback?.jitterMs ?? null,
          receiverLossPct: feedback?.lossPct ?? null,
          receiverFreezes: feedback?.freezes ?? null,
          receiverDroppedFrames: feedback?.droppedFrames ?? null,
          receiverFreezeMs: feedback?.freezeMs ?? null,
          receiverAgeMs,
        }

        // Teto do sender pela banda medida desta conexão: quem tem 200 Mb/s de upload
        // recebe 250 Mb/s de teto; quem tem 4 Mb/s recebe o dobro do alvo. Não existe
        // teto de qualidade fixo no código — sem estimativa ainda, o teto é o da oferta.
        // Só reaplica com mudança de 20% para não chamar setParameters a cada 500 ms.
        const measuredCap = screenCapKbps(current.availableKbps, current.targetKbps)
        screenCapRef.current.set(key, measuredCap)
        const capDrift = current.capKbps > 0 ? Math.abs(measuredCap - current.capKbps) / current.capKbps : 0
        if (capDrift > CAP_REAPPLY_RATIO) await setSenderCap(sender, measuredCap)

        const state = adaptiveRef.current.get(key) ?? initialAdaptiveState()
        const plan = planAdaptive(current, state, current.at)
        adaptiveRef.current.set(key, plan.state)

        if (plan.action.kind === 'fps') {
          await setSenderFramerate(sender, plan.action.maxFramerate)
        } else if (plan.action.kind === 'scale') {
          await setSenderScale(sender, plan.action.scale)
          // A volta da fonte leve já traz o fps no estado; aplica os dois juntos para
          // não deixar 720p/QP 16 preso no teto de fps da fase pesada.
          if (plan.state.fpsCap !== state.fpsCap) await setSenderFramerate(sender, plan.state.fpsCap)
          if (sender.track) {
            sender.track.contentHint = plan.action.scale > 1 ? 'text' : qualityProfile(quality).contentHint
          }
          debugLog('rtc', 'escala adaptativa', {
            escala: plan.action.scale,
            motivo: plan.action.reason,
            codec: current.codec,
            qp: current.qp,
            fps: current.fps,
            fonteFps: current.sourceFps,
            alvoKbps: current.targetKbps,
            bandaKbps: current.availableKbps,
            rttMs: current.rttMs,
            perda: current.lossPct,
            hardware: current.powerEfficient,
          })
        } else if (plan.action.kind === 'recover') {
          warnLog('rtc', 'estimativa de banda travada; refazendo a conexão', {
            peer: peerOf(key),
            motivo: plan.action.reason,
            kbps: current.kbps,
            alvoKbps: current.targetKbps,
            bandaKbps: current.availableKbps,
            qp: current.qp,
            limite: current.limiter,
            rttMs: current.rttMs,
            perda: current.lossPct,
          })
          incrementMetric('rtc.bandwidthRecoveries')
          recoveries.push(peerOf(key))
        }
      }

      if (stopped) return
      // Refaz fora do laço: `offerTo` fecha e recria a conexão, e mexer no mapa
      // enquanto ele é percorrido poderia visitar o sender novo na mesma amostra.
      for (const peerId of recoveries) void offerToRef.current(peerId)
    }

    void monitor()
    // 0,5 s: a escala tem de reverter antes da amostra seguinte do painel (2 s),
    // não dois samples depois, e o teto tem de reagir ao overshoot antes de virar
    // segundos de entrega acima do alvo.
    const timer = window.setInterval(() => void monitor(), 500)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [])

  // Do lado de quem assiste o que importa é o que chega: bytes, fps, jitter, perda de
  // pacotes e o caminho da conexão. A mesma amostra diz quais papéis entregaram mídia
  // de verdade (a track remota continua "viva" sem frames quando a captura de quem
  // transmite morre) e alimenta o diagnóstico, que antes só enxergava o outro lado.
  useEffect(() => {
    if (remoteStreams.size === 0) {
      setViewerStats([])
      deliveredRef.current = new Map()
      setDelivered((prev) => (prev.size ? new Map() : prev))
      return
    }

    let cancelled = false
    // Começa do último veredito: peer cuja conexão caiu no meio do sample mantém o
    // que já se sabia, em vez de sumir do palco por um segundo.
    const deliveryNow = new Map(deliveredRef.current)
    const previous = new Map<
      string,
      {
        bytes: number
        at: number
        dropped: number
        freezes: number
        lost: number
        received: number
        changedAt: number
        started: boolean
        logged: boolean
        lossy: boolean
      }
    >()
    const audioPrevious = new Map<string, { bytes: number; at: number }>()

    const sample = async () => {
      const rows: ViewerStat[] = []

      for (const [key, pc] of pcsRef.current) {
        if (dirOf(key) !== 'in' || pc.connectionState !== 'connected') continue
        // Conexão conectada: este é o veredito novo deste peer. As roles são marcadas
        // abaixo conforme os bytes chegam; sem entrada de vídeo, ficam falsas.
        const peerId = peerOf(key)
        deliveryNow.set(peerId, { screen: false, camera: false })

        let entries: any[]
        try {
          const report = await pc.getStats()
          entries = []
          report.forEach((entry: any) => entries.push(entry))
        } catch {
          continue
        }

        const byId = new Map<string, any>(entries.map((entry) => [entry.id, entry]))
        const videos = entries.filter((entry) => entry.type === 'inbound-rtp' && entry.kind === 'video')
        const audio = entries.find((entry) => entry.type === 'inbound-rtp' && entry.kind === 'audio')

        // O áudio é uma track só por transmissor: mede uma vez e vai na primeira linha.
        const audioBytes = Number(audio?.bytesReceived ?? 0)
        const audioAt = Number(audio?.timestamp ?? performance.now())
        const lastAudio = audioPrevious.get(peerId)
        const audioKbps =
          lastAudio && audioAt > lastAudio.at
            ? Math.max(0, ((audioBytes - lastAudio.bytes) * 8) / (audioAt - lastAudio.at))
            : 0
        audioPrevious.set(peerId, { bytes: audioBytes, at: audioAt })

        const transport = entries.find((entry) => entry.type === 'transport')
        const pair = transport?.selectedCandidatePairId ? byId.get(transport.selectedCandidatePairId) : null
        const local = pair?.localCandidateId ? byId.get(pair.localCandidateId) : null
        const remote = pair?.remoteCandidateId ? byId.get(pair.remoteCandidateId) : null
        const route =
          local?.candidateType && remote?.candidateType ? `${local.candidateType}→${remote.candidateType}` : ''

        let first = true
        for (const video of videos) {
          // Tela e câmera chegam em tracks diferentes: cada uma tem a sua linha, senão
          // uma câmera parada escondia uma tela saudável (e o contrário também).
          const role = videoRoleForMid(video.mid)
          const statKey = `${peerId}:${role}`
          const bytes = Number(video.bytesReceived ?? 0)
          // timestamp do RTCStats vem em milissegundos: bits/ms é kbit/s.
          const at = Number(video.timestamp ?? performance.now())
          const dropped = Number(video.framesDropped ?? 0)
          const freezes = Number(video.freezeCount ?? 0)

          const prev = previous.get(statKey) ?? {
            bytes,
            at,
            dropped,
            freezes,
            lost: Number(video.packetsLost ?? 0),
            received: Number(video.packetsReceived ?? 0),
            changedAt: performance.now(),
            started: bytes > 0,
            logged: false,
            lossy: false,
          }

          const kbps = at > prev.at ? Math.max(0, ((bytes - prev.bytes) * 8) / (at - prev.at)) : 0

          // Antes do primeiro frame chegar não há o que comparar: o vídeo ainda está
          // conectando, não parado.
          let stoppedNow = false
          if (bytes > prev.bytes) {
            prev.changedAt = performance.now()
            prev.started = true
          } else if (prev.started) {
            stoppedNow = performance.now() - prev.changedAt > 4000
          }
          // Entrega por papel: só conta o que já mandou bytes e não parou. É isto que
          // diz ao palco se a tela existe — e não a track viva.
          const flags = deliveryNow.get(peerId)
          if (flags) flags[role] = prev.started && !stoppedNow

          // Perda da janela recente, não do acumulado da sessão. O acumulado nunca
          // volta a zero: depois de um aperto de rede ele prendia o receptor em "ruim"
          // pelo resto da transmissão, o transmissor nunca podia devolver a resolução e
          // a tela ficava em metade dos pixels com a rede já boa de novo.
          const lost = Number(video.packetsLost ?? 0)
          const received = Number(video.packetsReceived ?? 0)
          const lostDelta = Math.max(0, lost - prev.lost)
          const receivedDelta = Math.max(0, received - prev.received)
          const totalPackets = lostDelta + receivedDelta
          const lossPct = totalPackets > 0 ? Math.round((lostDelta / totalPackets) * 1000) / 10 : 0
          const droppedFrames = Math.max(0, dropped - prev.dropped)

          const row: ViewerStat = {
            id: peerId,
            role,
            kbps: Math.round(kbps),
            fps: Math.round(Number(video.framesPerSecond ?? 0)),
            width: Number(video.frameWidth ?? 0),
            height: Number(video.frameHeight ?? 0),
            jitterMs: Math.round(Number(video.jitter ?? 0) * 1000),
            lossPct,
            rtt: typeof pair?.currentRoundTripTime === 'number' ? Math.round(pair.currentRoundTripTime * 1000) : null,
            audioKbps: first ? Math.round(audioKbps) : 0,
            audioJitterMs: first ? Math.round(Number(audio?.jitter ?? 0) * 1000) : 0,
            droppedFrames,
            freezes,
            freezeMs: Math.round(Number(video.totalFreezesDuration ?? 0) * 1000),
            decoder: String(video.decoderImplementation ?? ''),
            jitterBufferMs:
              Number(video.jitterBufferEmittedCount) > 0
                ? Math.round(
                    (Number(video.jitterBufferDelay) / Number(video.jitterBufferEmittedCount)) * 1000,
                  )
                : 0,
            nack: Number(video.nackCount ?? 0),
            pli: Number(video.pliCount ?? 0),
            route,
          }
          first = false

          // Uma linha por papel: "a tela do Fulano travou" passa a vir com números.
          if (!prev.logged && bytes > 0) {
            prev.logged = true
            infoLog('viewer', 'recebendo vídeo', {
              peer: peerId,
              papel: role,
              size: `${row.width}×${row.height}`,
              route,
            })
          }
          // Perda alta é avisada na entrada do estado, não a cada segundo — o histórico
          // tem 400 eventos e uma rede ruim encheria tudo sozinha.
          if (lossPct >= 5 && !prev.lossy) {
            prev.lossy = true
            warnLog('viewer', 'perda de pacotes na chegada', {
              peer: peerId,
              papel: role,
              lossPct,
              rtt: row.rtt,
              route,
            })
          } else if (lossPct < 1) {
            prev.lossy = false
          }
          if (droppedFrames > 0) incrementMetric('viewer.framesDropped', droppedFrames)
          if (freezes > prev.freezes) incrementMetric('viewer.freezes', freezes - prev.freezes)

          previous.set(statKey, { ...prev, bytes, at, dropped, freezes, lost, received })
          rows.push(row)
          // O transmissor precisa da capacidade real deste lado para decidir. O
          // painel do receptor já mede tudo; sem este canal, o controlador só via
          // o sender a 60 fps/QP baixo enquanto este lado estava a 46 fps.
          if (role === 'screen') {
            send({
              type: 'signal',
              to: peerId,
              data: {
                kind: 'receiver-stats',
                feedback: {
                  fps: row.fps,
                  jitterMs: row.jitterMs,
                  lossPct: row.lossPct,
                  freezes: row.freezes,
                  droppedFrames: row.droppedFrames,
                  freezeMs: row.freezeMs,
                  width: row.width,
                  height: row.height,
                  decoder: row.decoder,
                },
              },
            })
          }
        }
      }

      if (cancelled) return

      deliveredRef.current = deliveryNow
      setDelivered((prev) => (sameDelivered(prev, deliveryNow) ? prev : new Map(deliveryNow)))

      recordMetric('viewer.peers', rows.length)
      for (const row of rows) {
        recordMetric('viewer.kbps', row.kbps)
        recordMetric('viewer.fps', row.fps)
        recordMetric('viewer.jitterMs', row.jitterMs)
        recordMetric('viewer.lossPct', row.lossPct)
        if (row.audioKbps > 0) recordMetric('viewer.audioKbps', row.audioKbps)
        if (row.rtt !== null) recordMetric('viewer.rttMs', row.rtt)
      }
      setViewerStats(rows)
    }

    void sample()
    const timer = window.setInterval(() => void sample(), 1000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [remoteStreams.size, send])

  const live = localStream !== null || localCameraStream !== null || peers.some((peer) => peer.live)

  return {
    state,
    error,
    selfId,
    selfClient,
    ownerId,
    locked,
    peers,
    live,
    remoteStreams,
    localStream,
    localCameraStream,
    cameraOn: localCameraStream !== null,
    stats,
    viewerStats,
    delivered,
    denied,
    publish,
    unpublish,
    replaceCapture,
    startCamera,
    stopCamera,
    endScreen,
    setAudio,
    setMic,
    setLocked: setLockedRoom,
  }
}
