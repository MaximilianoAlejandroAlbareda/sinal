import { useCallback, useEffect, useRef, useState } from 'react'
import { Signaling, localClientId, signalingUrl, type Peer, type ServerMessage } from './signaling'

export type ChatMessage = {
  id: string
  name: string
  text: string
  ts: number
  self: boolean
  system?: boolean
}

export type RoomState = 'connecting' | 'joined' | 'error' | 'closed'

export type PeerStat = {
  id: string
  kbps: number
  fps: number
  width: number
  height: number
  rtt: number | null
  limiter: string
}

export type StreamStats = {
  outKbps: number
  capture: { width: number; height: number; fps: number } | null
  peers: PeerStat[]
  // Frames que o encoder realmente produziu, somando os espectadores conectados. É o
  // que separa "a captura parou" de "a minha janela está atrás do jogo": o preview local
  // para de ser composto nesse caso, mas os frames continuam saindo.
  sentFrames: number
  connectedPeers: number
}

const EMPTY_STATS: StreamStats = {
  outKbps: 0,
  capture: null,
  peers: [],
  sentFrames: 0,
  connectedPeers: 0,
}

// Cada espectador custa um upload completo do anfitrião (mesh P2P): com mais gente
// na sala a qualidade por pessoa precisa cair, senão a banda estoura e todos travam.
function viewerProfile(viewers: number) {
  if (viewers <= 1) return { maxBitrate: 8_000_000, maxHeight: 0 }
  if (viewers === 2) return { maxBitrate: 6_000_000, maxHeight: 1080 }
  if (viewers === 3) return { maxBitrate: 4_000_000, maxHeight: 900 }
  return { maxBitrate: 2_500_000, maxHeight: 720 }
}

// O Opus do WebRTC abre ~32 kb/s em modo voz: serve para fala e vira chiado em
// música/som de jogo. Sobe o teto do áudio para o encoder usar banda de verdade.
function tuneAudioSender(sender: RTCRtpSender) {
  try {
    const params = sender.getParameters()
    params.encodings = params.encodings?.length ? params.encodings : [{}]
    params.encodings[0].maxBitrate = 128_000
    void sender.setParameters(params).catch(() => {})
  } catch {
    /* segue com o padrão do navegador */
  }
}

function rtcConfig(): RTCConfiguration {
  const iceServers: RTCIceServer[] = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ]
  const turnUrl = import.meta.env.VITE_TURN_URL as string | undefined
  if (turnUrl) {
    iceServers.push({
      urls: turnUrl,
      username: import.meta.env.VITE_TURN_USER as string | undefined,
      credential: import.meta.env.VITE_TURN_CREDENTIAL as string | undefined,
    })
  }
  return { iceServers, bundlePolicy: 'max-bundle' }
}

type SignalPayload = {
  kind: 'offer' | 'answer' | 'candidate' | 'request'
  // Direção da conexão **do ponto de vista de quem envia a mensagem**: 'out' = eu
  // transmito para o peer, 'in' = o peer transmite para mim. O mesmo par pode ter
  // as duas ao mesmo tempo, e sem essa marca as candidatas de uma cairiam na outra.
  // Quem recebe precisa inverter: a minha saída é a entrada do outro.
  pc?: 'out' | 'in'
  sdp?: RTCSessionDescriptionInit
  candidate?: RTCIceCandidateInit
}

const connKey = (dir: 'out' | 'in', id: string) => `${dir}:${id}`
const dirOf = (key: string) => (key.startsWith('in:') ? 'in' : 'out')
const peerOf = (key: string) => key.slice(key.indexOf(':') + 1)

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
  // Cada transmissor tem o seu stream: a sala pode estar com até três no ar.
  const [remoteStreams, setRemoteStreams] = useState<Map<string, MediaStream>>(new Map())
  // Ids de quem está no ar mas parou de mandar frame (captura morreu, tela cheia
  // exclusiva etc.): o tile some sem derrubar as outras transmissões.
  const [stalled, setStalled] = useState<string[]>([])
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)
  const [stats, setStats] = useState<StreamStats>(EMPTY_STATS)

  const sigRef = useRef<Signaling | null>(null)
  const selfIdRef = useRef<string | null>(null)
  const peersRef = useRef<Map<string, Peer>>(new Map())
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map())
  const localStreamRef = useRef<MediaStream | null>(null)
  const candidateQueue = useRef<Map<string, RTCIceCandidateInit[]>>(new Map())
  const unpublishRef = useRef<() => void>(() => {})
  const ownerIdRef = useRef<string | null>(null)
  const retriesRef = useRef<Map<string, number>>(new Map())

  const send = useCallback((message: Record<string, unknown>) => {
    sigRef.current?.send(message)
  }, [])

  const logSystem = useCallback((text: string) => {
    setMessages((prev) => [
      ...prev,
      { id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name: 'Sinal', text, ts: Date.now(), self: false, system: true },
    ])
  }, [])

  const upsertPeer = useCallback((peer: Peer) => {
    peersRef.current.set(peer.id, peer)
    setPeers([...peersRef.current.values()])
  }, [])

  const setStreamFor = useCallback((peerId: string, stream: MediaStream | null) => {
    setRemoteStreams((prev) => {
      const next = new Map(prev)
      if (stream) next.set(peerId, stream)
      else next.delete(peerId)
      return next
    })
  }, [])

  const closePc = useCallback((key: string) => {
    const pc = pcsRef.current.get(key)
    if (!pc) return
    pcsRef.current.delete(key)
    candidateQueue.current.delete(key)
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
  const tuneSender = useCallback(async (sender: RTCRtpSender, viewers: number) => {
    const profile = viewerProfile(viewers)
    const settings = localStreamRef.current?.getVideoTracks()[0]?.getSettings()
    const sourceHeight = Number(settings?.height ?? 0)
    const scale = profile.maxHeight && sourceHeight > profile.maxHeight ? sourceHeight / profile.maxHeight : 1
    try {
      const params = sender.getParameters()
      params.encodings = params.encodings?.length ? params.encodings : [{}]
      params.encodings[0].maxBitrate = profile.maxBitrate
      params.encodings[0].maxFramerate = 60
      params.encodings[0].scaleResolutionDownBy = Math.max(1, Math.min(4, Math.round(scale * 100) / 100))
      // Prioriza fluidez: se a rede/CPU apertar, cai a resolução e mantém o framerate.
      params.degradationPreference = 'maintain-framerate'
      await sender.setParameters(params)
    } catch {
      /* alguns navegadores recusam — segue com o padrão */
    }
  }, [])

  const retune = useCallback(() => {
    const viewers = Math.max(1, outCount())
    for (const [key, pc] of pcsRef.current) {
      if (dirOf(key) !== 'out') continue
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind === 'video') void tuneSender(sender, viewers)
      }
    }
  }, [outCount, tuneSender])

  const offerTo = useCallback(
    async (peerId: string) => {
      const stream = localStreamRef.current
      if (!stream) return
      if (peerId === selfIdRef.current) return

      const key = connKey('out', peerId)
      closePc(key)

      const pc = new RTCPeerConnection(rtcConfig())
      pcsRef.current.set(key, pc)

      for (const track of stream.getTracks()) pc.addTrack(track, stream)

      pc.onicecandidate = (event) => {
        if (!event.candidate) return
        send({ type: 'signal', to: peerId, data: { kind: 'candidate', pc: 'out', candidate: event.candidate.toJSON() } })
      }

      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)

      const videoSender = pc.getSenders().find((item) => item.track?.kind === 'video')
      if (videoSender) await tuneSender(videoSender, Math.max(1, outCount()))

      const audioSender = pc.getSenders().find((item) => item.track?.kind === 'audio')
      if (audioSender) tuneAudioSender(audioSender)

      send({ type: 'signal', to: peerId, data: { kind: 'offer', pc: 'out', sdp: pc.localDescription } })
    },
    [closePc, outCount, send, tuneSender],
  )

  const handleSignal = useCallback(
    async (from: string, data: unknown) => {
      const payload = data as SignalPayload
      if (!payload || typeof payload.kind !== 'string') return
      if (from === selfIdRef.current) return

      if (payload.kind === 'request') {
        if (localStreamRef.current) void offerTo(from)
        return
      }

      if (payload.kind === 'offer' && payload.sdp) {
        const key = connKey('in', from)
        closePc(key)

        const pc = new RTCPeerConnection(rtcConfig())
        pcsRef.current.set(key, pc)

        pc.onicecandidate = (event) => {
          if (!event.candidate) return
          send({ type: 'signal', to: from, data: { kind: 'candidate', pc: 'in', candidate: event.candidate.toJSON() } })
        }

        pc.ontrack = (event) => {
          const remote = event.streams[0]
          if (!remote) return
          // Oferta de quem não está marcado como ao vivo é transmissão recusada pelo
          // servidor (cadeado ou limite): não vale gastar banda com ela.
          if (!peersRef.current.get(from)?.live) return
          setStreamFor(from, remote)
          setStalled((prev) => (prev.includes(from) ? prev.filter((id) => id !== from) : prev))
        }

        pc.onconnectionstatechange = () => {
          if (pc.connectionState === 'connected') {
            retriesRef.current.delete(from)
            return
          }
          if (pc.connectionState !== 'failed') return
          // Quem recebe pede uma oferta nova, até 3 vezes por transmissor.
          const tries = retriesRef.current.get(from) ?? 0
          if (tries >= 3) return
          retriesRef.current.set(from, tries + 1)
          send({ type: 'signal', to: from, data: { kind: 'request' } })
        }

        await pc.setRemoteDescription(payload.sdp)
        await flushCandidates(key, pc)

        const answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)
        send({ type: 'signal', to: from, data: { kind: 'answer', pc: 'in', sdp: pc.localDescription } })
        return
      }

      if (payload.kind === 'answer' && payload.sdp) {
        const key = connKey('out', from)
        const pc = pcsRef.current.get(key)
        if (!pc) return
        await pc.setRemoteDescription(payload.sdp)
        await flushCandidates(key, pc)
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
    [closePc, flushCandidates, offerTo, send, setStreamFor],
  )

  const unpublish = useCallback(() => {
    // Só as conexões de saída são nossas: as de entrada são de quem transmite para
    // nós e continuam de pé quando a nossa transmissão acaba.
    for (const key of [...pcsRef.current.keys()]) {
      if (dirOf(key) === 'out') closePc(key)
    }

    const stream = localStreamRef.current
    localStreamRef.current = null
    stream?.getTracks().forEach((track) => track.stop())

    setLocalStream(null)
    send({ type: 'live', live: false })
  }, [closePc, send])

  useEffect(() => {
    unpublishRef.current = unpublish
  }, [unpublish])

  const publish = useCallback(
    (stream: MediaStream) => {
      localStreamRef.current = stream
      setLocalStream(stream)
      stream.getVideoTracks().forEach((track) => {
        // "motion" = jogo/vídeo em movimento; o encoder prefere fluidez a detalhe fino.
        track.contentHint = 'motion'
        track.addEventListener('ended', () => unpublishRef.current())
      })
      stream.getAudioTracks().forEach((track) => {
        track.contentHint = 'music'
      })
      // O servidor confirma com um `live`; se recusar (cadeado ou teto de três), manda
      // um aviso e a captura é desfeita.
      send({ type: 'live', live: true })
      for (const peerId of peersRef.current.keys()) void offerTo(peerId)
    },
    [offerTo, send],
  )

  const replaceCapture = useCallback(
    (stream: MediaStream) => {
      const previous = localStreamRef.current
      if (!previous) {
        publish(stream)
        return
      }

      const video = stream.getVideoTracks()[0]
      const audio = stream.getAudioTracks()[0]
      if (video) {
        video.contentHint = 'motion'
        video.addEventListener('ended', () => unpublishRef.current())
      }

      if (audio) {
        audio.contentHint = 'music'
      }

      localStreamRef.current = stream
      setLocalStream(stream)

      // Troca a track sem renegociar: os espectadores não veem o vídeo parar.
      for (const [key, pc] of pcsRef.current) {
        if (dirOf(key) !== 'out') continue
        for (const sender of pc.getSenders()) {
          if (sender.track?.kind === 'video' && video) void sender.replaceTrack(video).catch(() => {})
          if (sender.track?.kind === 'audio' && audio) void sender.replaceTrack(audio).catch(() => {})
        }
      }

      // A recaptura de vídeo reaproveita a track de áudio que já está no ar: parar
      // tudo o que veio da captura anterior matava justamente esse som.
      const kept = new Set(stream.getTracks())
      previous.getTracks().forEach((track) => {
        if (!kept.has(track)) track.stop()
      })
    },
    [publish],
  )

  const sendChat = useCallback(
    (text: string) => {
      const clean = text.trim()
      if (!clean) return
      send({ type: 'chat', text: clean })
    },
    [send],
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
            logSystem(
              reconnected
                ? `Reconectado à sala ${message.room.code}.`
                : `Você entrou na sala ${message.room.code}.`,
            )

            if (reconnected) {
              // Todo mundo chegou com id novo e as conexões antigas ainda estariam
              // mandando vídeo em duplicidade: refaz a malha do zero.
              for (const key of [...pcsRef.current.keys()]) closePc(key)
              setRemoteStreams(new Map())
              setStalled([])
              retriesRef.current.clear()

              if (localStreamRef.current) {
                // Transmissor que voltou: reanuncia e chama cada presente.
                send({ type: 'live', live: true })
                for (const peer of others) void offerTo(peer.id)
              } else {
                // Quem assiste pede uma oferta nova a cada transmissor que continua
                // no ar — sem isso a tela ficaria na espera até alguém reofertar.
                for (const peer of others) {
                  if (peer.live) send({ type: 'signal', to: peer.id, data: { kind: 'request' } })
                }
              }
            }
            break
          }

          case 'peer-joined':
            upsertPeer(message.peer)
            logSystem(`${message.peer.name} entrou na sala.`)
            if (localStreamRef.current) {
              void offerTo(message.peer.id)
              retune()
            }
            break

          case 'peer-left': {
            const gone = peersRef.current.get(message.id)
            peersRef.current.delete(message.id)
            setPeers([...peersRef.current.values()])
            closePc(connKey('in', message.id))
            closePc(connKey('out', message.id))
            setStreamFor(message.id, null)
            setStalled((prev) => prev.filter((id) => id !== message.id))
            if (gone) logSystem(`${gone.name} saiu da sala.`)
            retune()
            break
          }

          case 'chat':
            setMessages((prev) => [
              ...prev,
              {
                id: `m-${message.ts}-${message.from}`,
                name: message.name,
                text: message.text,
                ts: message.ts,
                self: message.from === selfIdRef.current,
              },
            ])
            break

          case 'live': {
            if (message.from === selfIdRef.current) break
            const peer = peersRef.current.get(message.from)
            if (!peer || peer.live === message.live) break
            upsertPeer({ ...peer, live: message.live })
            logSystem(
              message.live ? `${peer.name} começou a transmitir.` : `${peer.name} parou de transmitir.`,
            )
            if (!message.live) {
              closePc(connKey('in', message.from))
              setStreamFor(message.from, null)
              setStalled((prev) => prev.filter((id) => id !== message.from))
            }
            break
          }

          case 'lock':
            setLocked(message.locked)
            setOwnerId(message.ownerId)
            ownerIdRef.current = message.ownerId
            logSystem(
              message.reason === 'owner-left'
                ? 'Quem criou a sala saiu: o bloqueio de transmissão foi desligado.'
                : message.locked
                  ? 'Transmissão bloqueada: só quem criou a sala pode transmitir.'
                  : 'Qualquer pessoa na sala pode transmitir agora.',
            )
            break

          case 'notice':
            logSystem(message.message)
            // A captura já tinha começado: desfaz para não ficar um preview local de
            // uma transmissão que o servidor não aceitou.
            if (message.code === 'publish-denied' || message.code === 'limit') unpublishRef.current()
            break

          case 'signal':
            void handleSignal(message.from, message.data)
            break

          case 'error':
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
      localStreamRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, name, isOwner])

  // Amostra a cada segundo o que está saindo de verdade para cada espectador.
  useEffect(() => {
    if (!localStream) {
      setStats(EMPTY_STATS)
      return
    }

    let stopped = false
    const previous = new Map<string, { bytes: number; at: number }>()

    const sample = async () => {
      const rows: PeerStat[] = []
      let total = 0
      let sent = 0

      for (const [key, pc] of pcsRef.current) {
        if (dirOf(key) !== 'out' || pc.connectionState !== 'connected') continue
        let report: RTCStatsReport
        try {
          report = await pc.getStats()
        } catch {
          continue
        }

        const byId = new Map<string, any>()
        report.forEach((entry) => byId.set(entry.id, entry))
        const video = [...byId.values()].find((entry) => entry.type === 'outbound-rtp' && entry.kind === 'video')
        if (!video) continue

        const peerId = peerOf(key)
        const bytes = Number(video.bytesSent ?? 0)
        const at = Number(video.timestamp ?? performance.now())
        const last = previous.get(peerId)
        const kbps = last && at > last.at ? Math.max(0, ((bytes - last.bytes) * 8) / (at - last.at)) : 0
        previous.set(peerId, { bytes, at })
        total += kbps
        sent += Number(video.framesEncoded ?? video.framesSent ?? 0)

        const transport = [...byId.values()].find((entry) => entry.type === 'transport')
        const pair = transport?.selectedCandidatePairId ? byId.get(transport.selectedCandidatePairId) : null

        rows.push({
          id: peerId,
          kbps: Math.round(kbps),
          fps: Math.round(Number(video.framesPerSecond ?? 0)),
          width: Number(video.frameWidth ?? 0),
          height: Number(video.frameHeight ?? 0),
          rtt: typeof pair?.currentRoundTripTime === 'number' ? Math.round(pair.currentRoundTripTime * 1000) : null,
          limiter: String(video.qualityLimiterReason ?? ''),
        })
      }

      if (stopped) return

      const settings = localStreamRef.current?.getVideoTracks()[0]?.getSettings()
      setStats({
        outKbps: Math.round(total),
        capture:
          settings?.width && settings?.height
            ? { width: settings.width, height: settings.height, fps: Math.round(settings.frameRate ?? 0) }
            : null,
        peers: rows,
        sentFrames: sent,
        connectedPeers: rows.length,
      })
    }

    void sample()
    const timer = window.setInterval(() => void sample(), 1000)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [localStream])

  // A captura de quem transmite pode parar sem aviso: a janela compartilhada fecha,
  // o jogo pausa ou a captura é encerrada no sistema. A track remota continua "viva",
  // mas sem frame novo, e quem assiste fica com o último quadro congelado. O contador
  // de bytes que chegam é o sinal que sobra — por transmissor, para um não esconder o
  // outro. Parado, o tile sai; voltando a subir, a imagem volta sozinha.
  useEffect(() => {
    let stopped = false
    const track = new Map<string, { bytes: number; changedAt: number; started: boolean }>()

    const sample = async () => {
      const next = new Map<string, boolean>()

      for (const [key, pc] of pcsRef.current) {
        if (dirOf(key) !== 'in' || pc.connectionState !== 'connected') continue
        const peerId = peerOf(key)

        let bytes = 0
        try {
          const report = await pc.getStats()
          report.forEach((entry: any) => {
            if (entry.type === 'inbound-rtp' && entry.kind === 'video') bytes += Number(entry.bytesReceived ?? 0)
          })
        } catch {
          continue
        }

        const prev = track.get(peerId)
        // Antes do primeiro frame chegar não há o que comparar: o vídeo ainda está
        // conectando, não parado.
        if (!prev) {
          track.set(peerId, { bytes, changedAt: performance.now(), started: bytes > 0 })
          continue
        }
        if (bytes > prev.bytes) {
          prev.bytes = bytes
          prev.changedAt = performance.now()
          prev.started = true
          continue
        }
        prev.bytes = bytes
        if (prev.started) next.set(peerId, performance.now() - prev.changedAt > 4000)
      }

      if (stopped) return
      const list = [...next.entries()].filter(([, on]) => on).map(([id]) => id)
      setStalled((prev) => (prev.length === list.length && prev.every((id, index) => id === list[index]) ? prev : list))
    }

    void sample()
    const timer = window.setInterval(() => void sample(), 1000)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [remoteStreams.size])

  const live = localStream !== null || peers.some((peer) => peer.live)

  return {
    state,
    error,
    selfId,
    selfClient,
    ownerId,
    locked,
    peers,
    live,
    stalled,
    messages,
    remoteStreams,
    localStream,
    stats,
    publish,
    unpublish,
    replaceCapture,
    sendChat,
    setLocked: setLockedRoom,
  }
}
