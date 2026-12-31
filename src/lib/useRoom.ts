import { useCallback, useEffect, useRef, useState } from 'react'
import {
  rolesFromLive,
  Signaling,
  localClientId,
  signalingUrl,
  type Peer,
  type ServerMessage,
} from './signaling'
import { readSession } from './identity'
import { useTelemetry } from '../hooks/useTelemetry'
import { playJoin, playLeave } from './sounds'
import { qualityProfile, readSettings, SETTINGS_EVENT, type Quality } from './settings'
import { debugLog, infoLog, incrementMetric, recordMetric, warnLog } from './diagnostics'
import type { DeliveredRoles } from './stage'
import { initialAdaptiveState, planAdaptive, type AdaptiveSample, type AdaptiveState } from './adaptive'
import { isNativeTrack, isTrackIdle, needsTrackConstraints, sourceInfoFor } from './captureConfig'
import { adaptiveSourceFps, createFpsCeiling, resolveSourceFps } from './nativeCapture'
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
  setSenderScale,
  tuneAudioSender,
  tuneVideoReceiver,
  initialScreenCapState,
  planScreenCap,
  tuneVideoSender,
  type ScreenCapState,
  withH264Level42,
  sdpDirections,
  videoRoleForMid,
  type VideoRole,
} from './webrtc'

export type RoomState = 'connecting' | 'joined' | 'error' | 'closed'

export type PeerStat = {
  id: string
  role: VideoRole
  kbps: number
  fps: number
  width: number
  height: number
  rtt: number | null
  limiter: string
  encoderImplementation: string
  powerEfficientEncoder: boolean | null
  targetKbps: number
  availableKbps: number | null
  qp: number | null
  bpp: number
  codec: string
  route: string
  lossPct: number
  nack: number
  pli: number
  fir: number
  encodeMs: number
  sendDelayMs: number
  captureFps: number
  maxBitrateKbps: number
  maxFramerate: number
  scale: number
  limiterDurations: Record<string, number>
}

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
  droppedFrames: number
  freezes: number
  freezeMs: number
  decoder: string
  jitterBufferMs: number
  nack: number
  pli: number
  route: string
}

export type StreamStats = {
  outKbps: number
  capture: { width: number; height: number; fps: number } | null
  camera: { width: number; height: number; fps: number } | null
  peers: PeerStat[]
  sentFrames: number
  screenFrames: number
  connectedPeers: number
}

export type RemoteStreams = { screen: MediaStream; camera: MediaStream; mic: MediaStream }

type PublishedTracks = {
  screen: MediaStreamTrack | null
  camera: MediaStreamTrack | null
  audio: MediaStreamTrack | null
  mic: MediaStreamTrack | null
}

type SenderSet = {
  screen: RTCRtpSender
  camera: RTCRtpSender
  audio: RTCRtpSender
  mic: RTCRtpSender
}

function bitsPerPixel(targetBps: number, width: number, height: number, fps: number): number {
  const pixels = width * height * fps
  if (!(targetBps > 0) || !(pixels > 0)) return 0
  return Math.round((targetBps / pixels) * 1000) / 1000
}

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
  pc?: 'out' | 'in'
  sdp?: RTCSessionDescriptionInit
  candidate?: RTCIceCandidateInit
  feedback?: ReceiverFeedback
}

export function useRoom(room: string, name: string, isOwner: boolean) {
  const [state, setState] = useState<RoomState>('connecting')
  const [error, setError] = useState<string | null>(null)
  const [selfId, setSelfId] = useState<string | null>(null)
  const [selfClient, setSelfClient] = useState<string | null>(null)
  const [peers, setPeers] = useState<Peer[]>([])
  const [ownerId, setOwnerId] = useState<string | null>(null)
  const [locked, setLocked] = useState(false)
  const [remoteStreams, setRemoteStreams] = useState<Map<string, RemoteStreams>>(new Map())
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)
  const [localCameraStream, setLocalCameraStream] = useState<MediaStream | null>(null)
  const [stats, setStats] = useState<StreamStats>(EMPTY_STATS)
  const [viewerStats, setViewerStats] = useState<ViewerStat[]>([])
  const [delivered, setDelivered] = useState<Map<string, DeliveredRoles>>(new Map())
  const [denied, setDenied] = useState<{ id: number; message: string } | null>(null)
  const [quality, setQuality] = useState<Quality>(() => readSettings().quality)
  const [telemetryAvailable, setTelemetryAvailable] = useState(false)

  const sigRef = useRef<Signaling | null>(null)
  const selfIdRef = useRef<string | null>(null)
  const peersRef = useRef<Map<string, Peer>>(new Map())
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map())
  const localStreamRef = useRef<MediaStream | null>(null)
  const localCameraStreamRef = useRef<MediaStream | null>(null)
  const publishedRef = useRef<PublishedTracks>({ screen: null, camera: null, audio: null, mic: null })
  const sendersRef = useRef<Map<string, SenderSet>>(new Map())
  const remoteRef = useRef<Map<string, RemoteStreams>>(new Map())
  const stopCameraRef = useRef<() => void>(() => {})
  const endScreenRef = useRef<() => void>(() => {})
  const cameraWatchRef = useRef(0)
  const screenWatchRef = useRef<Map<string, number>>(new Map())
  const offerBusyRef = useRef<Set<string>>(new Set())
  const offerPendingRef = useRef<Set<string>>(new Set())
  const screenRetryRef = useRef<Map<string, { count: number; since: number }>>(new Map())
  const ensureScreenDeliveryRef = useRef<(key: string) => void>(() => {})
  const candidateQueue = useRef<Map<string, RTCIceCandidateInit[]>>(new Map())
  const unpublishRef = useRef<() => void>(() => {})
  const ownerIdRef = useRef<string | null>(null)
  const retriesRef = useRef<Map<string, number>>(new Map())
  const encoderSeenRef = useRef('')
  const deliveredRef = useRef<Map<string, DeliveredRoles>>(new Map())
  const adaptiveRef = useRef<Map<string, AdaptiveState>>(new Map())
  const receiverFeedbackRef = useRef<
    Map<string, ReceiverFeedback & { receivedAt: number }>
  >(new Map())
  const adaptivePrevRef = useRef<
    Map<string, { bytes: number; at: number; frames: number; qpSum: number }>
  >(new Map())
  const offerToRef = useRef<(peerId: string) => Promise<void>>(async () => {})
  const screenCapRef = useRef<Map<string, ScreenCapState>>(new Map())
  const tunedSourceFpsRef = useRef<Map<string, number>>(new Map())
  const sourceFpsCeilingRef = useRef<Map<string, ReturnType<typeof createFpsCeiling>>>(new Map())

  const send = useCallback((message: Record<string, unknown>) => {
    sigRef.current?.send(message)
  }, [])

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
    adaptivePrevRef.current.delete(key)
    screenCapRef.current.delete(key)
    tunedSourceFpsRef.current.delete(key)
    sourceFpsCeilingRef.current.delete(key)
    pc.close()
  }, [])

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

  const tuneSender = useCallback(
    async (key: string, sender: RTCRtpSender, viewers: number, role: VideoRole, fpsOverride = 0) => {
      const track = role === 'camera' ? publishedRef.current.camera : publishedRef.current.screen
      const info = sourceInfoFor(track)
      const sourceFps = fpsOverride > 0 ? fpsOverride : info.fps
      if (role === 'screen') tunedSourceFpsRef.current.set(key, sourceFps)
      const applied = role === 'screen' ? adaptiveRef.current.get(key) : undefined
      await tuneVideoSender(
        sender,
        viewers,
        info.height,
        role,
        quality,
        { width: info.width, fps: sourceFps },
        {
          scale: applied?.scale,
          fpsCap: applied?.fpsCap,
          keepResolution: role === 'screen' && isNativeTrack(track),
          raisedCap: role === 'screen' && screenCapRef.current.get(key)?.raised === true,
        },
      )
    },
    [quality],
  )

  const applyTrack = useCallback(
    (role: 'screen' | 'camera' | 'audio' | 'mic', track: MediaStreamTrack | null) => {
      for (const [key] of pcsRef.current) {
        if (dirOf(key) !== 'out') continue
        const sender = sendersRef.current.get(key)?.[role]
        if (!sender || sender.track === track) continue
        const swap = sender.replaceTrack(track).catch(() => {})
        if (role === 'camera' && track) void tuneSender(key, sender, Math.max(1, outCount()), 'camera')
        if (role === 'screen' && track) {
          void swap.then(async () => {
            await tuneSender(key, sender, Math.max(1, outCount()), 'screen')
            ensureScreenDeliveryRef.current(key)
          })
        }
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
      if (senders.screen.track) void tuneSender(key, senders.screen, viewers, 'screen')
      if (senders.camera.track) void tuneSender(key, senders.camera, viewers, 'camera')
    }
  }, [outCount, tuneSender])

  useEffect(() => {
    const onSettings = () => setQuality(readSettings().quality)
    window.addEventListener(SETTINGS_EVENT, onSettings)
    return () => window.removeEventListener(SETTINGS_EVENT, onSettings)
  }, [])

  useEffect(() => {
    const profile = qualityProfile(quality)
    for (const state of adaptiveRef.current.values()) {
      const previousCeiling = state.fpsCeiling
      state.fpsCeiling = profile.fps
      state.fpsCap = profile.fps > previousCeiling ? profile.fps : Math.min(state.fpsCap, profile.fps)
    }
    const screen = publishedRef.current.screen
    if (screen) {
      screen.contentHint = profile.contentHint
      if (needsTrackConstraints(screen)) {
        void screen.applyConstraints({ frameRate: { ideal: profile.fps, max: profile.fps } }).catch(() => {})
      }
    }
    retune()
  }, [quality, retune])

  const offerTo = useCallback(
    async (peerId: string) => {
      const published = publishedRef.current
      if (!published.screen && !published.camera && !published.audio && !published.mic) return
      if (peerId === selfIdRef.current) return

      const key = connKey('out', peerId)
      if (offerBusyRef.current.has(key)) {
        offerPendingRef.current.add(key)
        return
      }
      offerBusyRef.current.add(key)
      window.setTimeout(() => {
        if (!offerBusyRef.current.has(key)) return
        offerBusyRef.current.delete(key)
        offerPendingRef.current.delete(key)
        warnLog('rtc', 'oferta demorou demais; liberando a conexão', { peer: peerId })
      }, 15_000)
      closePc(key)

      const pc = new RTCPeerConnection(rtcConfig())
      pcsRef.current.set(key, pc)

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

      for (const [role, transceiver] of [
        ['screen', screenTx],
        ['camera', cameraTx],
      ] as const) {
        const codecs = preferHardwareEncoding(transceiver, role)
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
        await tuneSender(key, screenTx.sender, viewers, 'screen')
      }
      if (cameraTx.sender.track) await tuneSender(key, cameraTx.sender, viewers, 'camera')
      if (audioTx.sender.track) tuneAudioSender(audioTx.sender)
      if (micTx.sender.track) tuneAudioSender(micTx.sender)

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
      if (offerPendingRef.current.delete(key)) void offerToRef.current(peerId)
    },
    [closePc, outCount, send, tuneSender],
  )

  useEffect(() => {
    offerToRef.current = offerTo
  }, [offerTo])

  const ensureScreenDelivery = useCallback(
    (key: string) => {
      const geracao = (screenWatchRef.current.get(key) ?? 0) + 1
      screenWatchRef.current.set(key, geracao)
      const vivo = () => screenWatchRef.current.get(key) === geracao

      const quadros = async (): Promise<{ quadros: number; bytes: number; encoder: string } | null> => {
        const sender = sendersRef.current.get(key)?.screen
        if (!sender?.track) return null
        try {
          let quadros = 0
          let bytes = 0
          let encoder = ''
          const relatorio = await sender.getStats()
          relatorio.forEach((entrada: any) => {
            if (entrada.type === 'outbound-rtp' && entrada.kind === 'video') {
              quadros = Math.max(quadros, Number(entrada.framesEncoded ?? entrada.framesSent ?? 0))
              bytes += Number(entrada.bytesSent ?? 0)
              encoder = String(entrada.encoderImplementation ?? encoder)
            }
          })
          return { quadros, bytes, encoder }
        } catch {
          return null
        }
      }

      const esperar = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))

      const conferir = async (): Promise<void> => {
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
        await esperar(2_500)
        if (!vivo()) return
        const antes = await quadros()
        await esperar(1_500)
        if (!vivo()) return
        const depois = await quadros()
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
        const baseline = new Map<string, { sender: RTCRtpSender; frames: number }>()
        for (const [key] of pcsRef.current) {
          if (dirOf(key) !== 'out') continue
          const sender = sendersRef.current.get(key)?.camera
          if (!sender || sender.track !== track) continue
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
          const sender = sendersRef.current.get(key)?.camera
          if (sender !== entry.sender || sender.track !== track) continue
          const pc = pcsRef.current.get(key)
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
        if (!baseline.size) return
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
        clearRemote(from)

        const pc = new RTCPeerConnection(rtcConfig())
        pcsRef.current.set(key, pc)

        pc.onicecandidate = (event) => {
          if (!event.candidate) return
          send({ type: 'signal', to: from, data: { kind: 'candidate', pc: 'in', candidate: event.candidate.toJSON() } })
        }

        pc.ontrack = (event) => {
          if (event.track.kind === 'video') tuneVideoReceiver(event.receiver)
          if (!peersRef.current.get(from)?.live) return
          const entry = ensureRemote(from)
          if (event.track.kind === 'audio') {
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
        await flushCandidates(key, pc)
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
    for (const key of [...pcsRef.current.keys()]) {
      if (dirOf(key) === 'out') closePc(key)
    }

    const stream = localStreamRef.current
    const camera = localCameraStreamRef.current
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

  const endScreen = useCallback(() => {
    const stream = localStreamRef.current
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
    else announceLive()
  }, [announceLive, applyTrack])

  const stopCamera = useCallback(() => {
    if (!publishedRef.current.camera) return
    publishedRef.current.camera = null
    const stream = localCameraStreamRef.current
    localCameraStreamRef.current = null
    stream?.getTracks().forEach((track) => track.stop())
    setLocalCameraStream(null)
    cameraWatchRef.current += 1
    applyTrack('camera', null)
    infoLog('rtc', 'câmera desligada', { screen: Boolean(publishedRef.current.screen) })
    if (!publishedRef.current.screen && !publishedRef.current.audio && !publishedRef.current.mic)
      unpublishRef.current()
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

  const setAudio = useCallback(
    (track: MediaStreamTrack | null) => {
      if (publishedRef.current.audio === track) return
      publishedRef.current.audio = track
      applyTrack('audio', track)
      infoLog('rtc', 'áudio da transmissão publicado', { label: track?.label ?? null })
      if (publishedRef.current.screen || publishedRef.current.camera) return
      if (!track) {
        if (!publishedRef.current.mic) unpublishRef.current()
        return
      }
      announceLive()
      for (const peerId of peersRef.current.keys()) void offerTo(peerId)
    },
    [announceLive, applyTrack, offerTo],
  )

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
        video.contentHint = qualityProfile(quality).contentHint
        video.addEventListener('ended', () => endScreenRef.current())
      }
      if (audio) audio.contentHint = 'music'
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
    [offerTo, quality, send],
  )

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
      ensureCameraDelivery(track)
      if (!publishedRef.current.screen) {
        announceLive()
        for (const peerId of peersRef.current.keys()) void offerTo(peerId)
      }
    },
    [announceLive, applyTrack, ensureCameraDelivery, offerTo],
  )

  const replaceCapture = useCallback(
    (stream: MediaStream) => {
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
      const hadScreen = Boolean(publishedRef.current.screen)
      if (video) {
        video.contentHint = qualityProfile(quality).contentHint
        video.addEventListener('ended', () => endScreenRef.current())
      }

      publishedRef.current.screen = video
      localStreamRef.current = stream
      setLocalStream(stream)

      if (video) {
        applyTrack('screen', video)
        if (!hadScreen) announceLive()
      }

      if (previous) {
        const kept = new Set(stream.getTracks())
        if (previous.getAudioTracks()[0] === publishedRef.current.audio) kept.add(publishedRef.current.audio)
        previous.getTracks().forEach((track) => {
          if (!kept.has(track)) track.stop()
        })
      }
    },
    [announceLive, applyTrack, publish, quality],
  )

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
            const reconnected = selfIdRef.current !== null

            selfIdRef.current = message.self.id
            setSelfId(message.self.id)
            setSelfClient(message.self.client ?? message.self.id)
            setOwnerId(message.room.ownerId)
            ownerIdRef.current = message.room.ownerId
            setLocked(message.room.locked)
            setTelemetryAvailable(message.telemetry === true)
            const others = message.peers.filter((peer) => peer.id !== message.self.id)
            peersRef.current = new Map(others.map((peer) => [peer.id, peer]))
            setPeers(others)
            setState('joined')

            if (reconnected) {
              infoLog('rtc', 'reconectado à sala; refazendo a malha', { peers: others.length })
              incrementMetric('rtc.reconnects')
              for (const key of [...pcsRef.current.keys()]) closePc(key)
              clearAllRemote()
              retriesRef.current.clear()

              if (!publishedRef.current.screen && !publishedRef.current.camera) {
                for (const peer of others) {
                  if (peer.live) send({ type: 'signal', to: peer.id, data: { kind: 'request' } })
                }
              }
            }

            const published = publishedRef.current
            if (published.screen || published.camera || published.audio || published.mic) {
              announceLive()
              for (const peer of others) void offerTo(peer.id)
            }
            break
          }

          case 'peer-joined':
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
            if (gone) playLeave()
            peersRef.current.delete(message.id)
            setPeers([...peersRef.current.values()])
            closePc(connKey('in', message.id))
            closePc(connKey('out', message.id))
            clearRemote(message.id)
            retune()
            break
          }

          case 'live': {
            if (message.from === selfIdRef.current) break
            const peer = peersRef.current.get(message.from)
            const { video, screen } = rolesFromLive(message)
            if (!peer || peer.live === message.live) {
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
        if (status !== 'open') return
        void readSession().then((stored) => {
          sigRef.current?.send({
            type: 'join',
            room,
            name,
            create: isOwner,
            clientId: localClientId(),
            replace: true,
            session: stored?.token,
          })
        })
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

          const video =
            entries.find(
              (entry) =>
                entry.type === 'outbound-rtp' &&
                entry.kind === 'video' &&
                entry.framesEncoded !== undefined,
            ) ?? entries.find((entry) => entry.type === 'outbound-rtp' && entry.kind === 'video')
          if (!video) continue

          const source = entries.find((entry) => entry.type === 'media-source' && entry.kind === 'video')
          if (role === 'screen' && source && typeof source.framesPerSecond === 'number') {
            const track = publishedRef.current.screen
            captureFps = Math.round(isTrackIdle(track) ? sourceInfoFor(track).fps : source.framesPerSecond)
          }

          const bytes = Number(video.bytesSent ?? 0) - Number(video.retransmittedBytesSent ?? 0)
          const at = Number(video.timestamp ?? performance.now())
          const frames = Number(video.framesEncoded ?? video.framesSent ?? 0)
          const qpAvailable = video.qpSum !== undefined && Number.isFinite(Number(video.qpSum))
          const qpSum = Number(video.qpSum ?? 0)
          const encode = Number(video.totalEncodeTime ?? 0)
          const packets = Number(video.packetsSent ?? 0)
          const sendDelay = Number(video.totalPacketSendDelay ?? 0)
          const statKey = `${key}:${role}`
          const last = previous.get(statKey)
          const kbps = last && at > last.at ? Math.max(0, ((bytes - last.bytes) * 8) / (at - last.at)) : 0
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

      const cameraSettings = publishedRef.current.camera?.getSettings()
      const describe = (settings?: MediaTrackSettings) =>
        settings?.width && settings?.height
          ? { width: settings.width, height: settings.height, fps: Math.round(settings.frameRate ?? 0) }
          : null
      const screenInfo = publishedRef.current.screen ? sourceInfoFor(publishedRef.current.screen) : null

      setStats({
        outKbps: Math.round(total),
        capture:
          screenInfo && screenInfo.width && screenInfo.height
            ? { width: screenInfo.width, height: screenInfo.height, fps: Math.round(screenInfo.fps) }
            : null,
        camera: describe(cameraSettings),
        peers: rows,
        sentFrames: sent,
        screenFrames: screenSent,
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
        }

        const remoteIn = entries.find(
          (entry) =>
            entry.type === 'remote-inbound-rtp' &&
            entry.kind === 'video' &&
            entry.localId === video.id,
        )
        const codecEntry = entries.find((entry) => entry.type === 'codec' && entry.id === video.codecId)
        const encoder = String(video.encoderImplementation ?? '')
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
        const localScreen = localStreamRef.current?.getVideoTracks()[0]
        const screenIdle = isTrackIdle(localScreen)
        const storedSourceFps = sourceInfoFor(localScreen).fps
        const sourceFps = resolveSourceFps(sourceFpsCeilingRef.current.get(key) ?? createFpsCeiling(), {
          native: isNativeTrack(localScreen),
          trackFps: storedSourceFps,
          measuredFps: Number(mediaSource?.framesPerSecond ?? 0),
        })
        if (!screenIdle) sourceFpsCeilingRef.current.set(key, sourceFps.state)
        const current: AdaptiveSample = {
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
          width: Number(video.frameWidth ?? 0),
          height: Number(video.frameHeight ?? 0),
          sourceFps: screenIdle
            ? storedSourceFps
            : adaptiveSourceFps(sourceFps.adaptiveFps, qualityProfile(quality).fps),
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
          keepsResolution: isNativeTrack(localScreen),
        }

        let retuneFps = 0
        if (!screenIdle && sourceFps.sendFps > 0) {
          const tuned = tunedSourceFpsRef.current.get(key) ?? 0
          if (tuned <= 0 || Math.abs(tuned - sourceFps.sendFps) >= 2) {
            retuneFps = sourceFps.sendFps
          }
        }
        if (retuneFps > 0) {
          const viewers = Math.max(1, outCount())
          await tuneSender(key, sender, viewers, 'screen', retuneFps)
        }
        if (screenIdle) {
          const idleState = adaptiveRef.current.get(key)
          if (idleState) {
            idleState.qpHighSince = null
            idleState.qpLowSince = null
            idleState.lowSince = null
            idleState.receiverWeakSince = null
          }
          const ceiling = sourceFpsCeilingRef.current.get(key)
          if (ceiling && (ceiling.rise > 0 || ceiling.fall > 0)) {
            sourceFpsCeilingRef.current.set(key, { ...ceiling, rise: 0, fall: 0 })
          }
          continue
        }

        const capState = screenCapRef.current.get(key) ?? initialScreenCapState()
        const nextCapState = planScreenCap(current, capState)
        screenCapRef.current.set(key, nextCapState)
        if (nextCapState.raised !== capState.raised) {
          await tuneSender(key, sender, Math.max(1, outCount()), 'screen', tunedSourceFpsRef.current.get(key))
        }

        const state = adaptiveRef.current.get(key) ?? initialAdaptiveState(qualityProfile(quality).fps)
        const plan = planAdaptive(current, state, current.at)
        adaptiveRef.current.set(key, plan.state)

        if (plan.action.kind === 'fps') {
          await setSenderFramerate(sender, plan.action.maxFramerate)
        } else if (plan.action.kind === 'scale') {
          await setSenderScale(sender, plan.action.scale)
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
      for (const peerId of recoveries) void offerToRef.current(peerId)
    }

    let running = false
    const tick = async () => {
      if (running) return
      running = true
      try {
        await monitor()
      } finally {
        running = false
      }
    }

    void tick()
    const timer = window.setInterval(() => void tick(), 500)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [outCount, quality, tuneSender])

  useEffect(() => {
    if (remoteStreams.size === 0) {
      setViewerStats([])
      deliveredRef.current = new Map()
      setDelivered((prev) => (prev.size ? new Map() : prev))
      return
    }

    let cancelled = false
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
          const role = videoRoleForMid(video.mid)
          const statKey = `${peerId}:${role}`
          const bytes = Number(video.bytesReceived ?? 0)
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

          let stoppedNow = false
          if (bytes > prev.bytes) {
            prev.changedAt = performance.now()
            prev.started = true
          } else if (prev.started) {
            stoppedNow = performance.now() - prev.changedAt > 4000
          }
          const flags = deliveryNow.get(peerId)
          if (flags) flags[role] = prev.started && !stoppedNow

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

          if (!prev.logged && bytes > 0) {
            prev.logged = true
            infoLog('viewer', 'recebendo vídeo', {
              peer: peerId,
              papel: role,
              size: `${row.width}×${row.height}`,
              route,
            })
          }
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

  useTelemetry({
    available: telemetryAvailable,
    selfId,
    native: isNativeTrack(localStream?.getVideoTracks()[0]),
    stats,
    viewerStats,
    send,
  })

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
    telemetryAvailable,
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
