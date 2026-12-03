import { useCallback, useEffect, useRef, useState } from 'react'
import { Signaling, localClientId, signalingUrl, type Peer, type ServerMessage } from './signaling'
import { playJoin, playLeave } from './sounds'
import { debugLog, infoLog, incrementMetric, recordMetric, warnLog } from './diagnostics'
import { connKey, dirOf, peerOf, preferHardwareEncoding, rtcConfig, tuneAudioSender, tuneVideoSender } from './webrtc'

export type RoomState = 'connecting' | 'joined' | 'error' | 'closed'

export type PeerStat = {
  id: string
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
}

// O que chega em quem assiste — o outro lado do StreamStats. Sem isso, um "a tela
// travou" só podia ser investigado pela máquina de quem transmite.
export type ViewerStat = {
  id: string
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
  // Tipos dos candidatos selecionados (host/srflx/relay), para saber se o vídeo está
  // indo direto ou passando por TURN.
  route: string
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
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)
  const [stats, setStats] = useState<StreamStats>(EMPTY_STATS)
  const [viewerStats, setViewerStats] = useState<ViewerStat[]>([])

  const sigRef = useRef<Signaling | null>(null)
  const selfIdRef = useRef<string | null>(null)
  const peersRef = useRef<Map<string, Peer>>(new Map())
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map())
  const localStreamRef = useRef<MediaStream | null>(null)
  const candidateQueue = useRef<Map<string, RTCIceCandidateInit[]>>(new Map())
  const unpublishRef = useRef<() => void>(() => {})
  const ownerIdRef = useRef<string | null>(null)
  const retriesRef = useRef<Map<string, number>>(new Map())
  // Último codificador de vídeo que o navegador reportou. Vive fora do efeito de
  // amostragem para sobreviver às recapturas e registrar só a troca.
  const encoderSeenRef = useRef('')

  const send = useCallback((message: Record<string, unknown>) => {
    sigRef.current?.send(message)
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
    const settings = localStreamRef.current?.getVideoTracks()[0]?.getSettings()
    await tuneVideoSender(sender, viewers, Number(settings?.height ?? 0))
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

      // VP8 (o padrão do Chromium) só existe em software: 1080p60 de jogo satura a CPU
      // e o encoder entrega ~15 fps com a rede folgada. H.264 na frente usa o encoder de
      // hardware da placa. Precisa acontecer antes do createOffer, que é onde o Chrome
      // decide os codecs que vão na oferta.
      const videoTransceiver = pc.getTransceivers().find((item) => item.sender.track?.kind === 'video')
      if (videoTransceiver) {
        const codecs = preferHardwareEncoding(videoTransceiver)
        debugLog('rtc', 'codecs de vídeo oferecidos', { preferido: codecs[0] ?? '', total: codecs.length })
      }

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

      debugLog('rtc', 'oferta enviada', { to: peerId, tracks: stream.getTracks().map((track) => track.kind) })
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
    infoLog('rtc', 'transmissão despublicada', { tracks: stream?.getTracks().map((track) => track.kind) ?? [] })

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
      infoLog('rtc', 'transmissão publicada', {
        tracks: stream.getTracks().map((track) => ({ kind: track.kind, label: track.label, state: track.readyState })),
        peers: peersRef.current.size,
      })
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
              setRemoteStreams(new Map())
              setStalled([])
              retriesRef.current.clear()

              if (!localStreamRef.current) {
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
            if (localStreamRef.current) {
              send({ type: 'live', live: true })
              for (const peer of others) void offerTo(peer.id)
            }
            break
          }

          case 'peer-joined':
            // Só avisa quem já estava na sala: a lista inicial chega em 'joined' e
            // não passa por aqui, então entrar numa sala cheia não vira rajada de sons.
            playJoin()
            upsertPeer(message.peer)
            if (localStreamRef.current) {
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
            setStreamFor(message.id, null)
            setStalled((prev) => prev.filter((id) => id !== message.id))
            retune()
            break
          }

          case 'live': {
            if (message.from === selfIdRef.current) break
            const peer = peersRef.current.get(message.from)
            if (!peer || peer.live === message.live) break
            upsertPeer({ ...peer, live: message.live })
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
            break

          case 'notice':
            // A captura já tinha começado: desfaz para não ficar um preview local de
            // uma transmissão que o servidor não aceitou.
            if (message.code === 'publish-denied' || message.code === 'limit') unpublishRef.current()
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
      let captureFps: number | null = null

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

        // Frames que CHEGAM da captura (a track local), antes do encoder. Sem isso, o
        // relatório só mostra o que saiu: um fps baixo não diz se a captura parou de
        // entregar ou se o encoder é que não está dando conta.
        const source = [...byId.values()].find((entry) => entry.type === 'media-source' && entry.kind === 'video')
        if (source && typeof source.framesPerSecond === 'number') captureFps = Math.round(source.framesPerSecond)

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
          // O campo do Chrome é `qualityLimitationReason` ("cpu", "bandwidth", "other").
          // Com o nome errado o relatório saía sempre com "limite" vazio, justo o dado
          // que diz se o problema é a máquina ou a rede.
          limiter: String(video.qualityLimitationReason ?? ''),
          encoderImplementation: String(video.encoderImplementation ?? ''),
          powerEfficientEncoder:
            typeof video.powerEfficientEncoder === 'boolean' ? video.powerEfficientEncoder : null,
        })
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

  // Do lado de quem assiste o que importa é o que chega: bytes, fps, jitter, perda de
  // pacotes e o caminho da conexão. A mesma amostra resolve o congelamento — a track
  // remota continua "viva" sem frame novo quando a captura de quem transmite morre — e
  // alimenta o diagnóstico, que antes só enxergava o lado de quem transmite.
  useEffect(() => {
    if (remoteStreams.size === 0) {
      setViewerStats([])
      setStalled((prev) => (prev.length ? [] : prev))
      return
    }

    let cancelled = false
    let stalledNow: string[] = []
    const previous = new Map<
      string,
      {
        bytes: number
        at: number
        audioBytes: number
        audioAt: number
        dropped: number
        freezes: number
        changedAt: number
        started: boolean
        logged: boolean
        lossy: boolean
      }
    >()

    const sample = async () => {
      const rows: ViewerStat[] = []
      const next = new Map<string, boolean>()

      for (const [key, pc] of pcsRef.current) {
        if (dirOf(key) !== 'in' || pc.connectionState !== 'connected') continue
        const peerId = peerOf(key)

        let entries: any[]
        try {
          const report = await pc.getStats()
          entries = []
          report.forEach((entry: any) => entries.push(entry))
        } catch {
          continue
        }

        const byId = new Map<string, any>(entries.map((entry) => [entry.id, entry]))
        const video = entries.find((entry) => entry.type === 'inbound-rtp' && entry.kind === 'video')
        const audio = entries.find((entry) => entry.type === 'inbound-rtp' && entry.kind === 'audio')
        const bytes = Number(video?.bytesReceived ?? 0)
        // timestamp do RTCStats vem em milissegundos: bits/ms é kbit/s.
        const at = Number(video?.timestamp ?? performance.now())
        const audioBytes = Number(audio?.bytesReceived ?? 0)
        const dropped = Number(video?.framesDropped ?? 0)
        const freezes = Number(video?.freezeCount ?? 0)

        const prev = previous.get(peerId) ?? {
          bytes,
          at,
          audioBytes,
          audioAt: at,
          dropped,
          freezes,
          changedAt: performance.now(),
          started: bytes > 0,
          logged: false,
          lossy: false,
        }

        const kbps = at > prev.at ? Math.max(0, ((bytes - prev.bytes) * 8) / (at - prev.at)) : 0
        const audioKbps = at > prev.audioAt ? Math.max(0, ((audioBytes - prev.audioBytes) * 8) / (at - prev.audioAt)) : 0

        // Antes do primeiro frame chegar não há o que comparar: o vídeo ainda está
        // conectando, não parado.
        if (bytes > prev.bytes) {
          prev.changedAt = performance.now()
          prev.started = true
          next.set(peerId, false)
        } else if (prev.started) {
          next.set(peerId, performance.now() - prev.changedAt > 4000)
        }

        const lost = Number(video?.packetsLost ?? 0)
        const received = Number(video?.packetsReceived ?? 0)
        const totalPackets = lost + received
        const lossPct = totalPackets > 0 ? Math.round((lost / totalPackets) * 1000) / 10 : 0
        const droppedFrames = Math.max(0, dropped - prev.dropped)

        const transport = entries.find((entry) => entry.type === 'transport')
        const pair = transport?.selectedCandidatePairId ? byId.get(transport.selectedCandidatePairId) : null
        const local = pair?.localCandidateId ? byId.get(pair.localCandidateId) : null
        const remote = pair?.remoteCandidateId ? byId.get(pair.remoteCandidateId) : null
        const route =
          local?.candidateType && remote?.candidateType ? `${local.candidateType}→${remote.candidateType}` : ''

        const row: ViewerStat = {
          id: peerId,
          kbps: Math.round(kbps),
          fps: Math.round(Number(video?.framesPerSecond ?? 0)),
          width: Number(video?.frameWidth ?? 0),
          height: Number(video?.frameHeight ?? 0),
          jitterMs: Math.round(Number(video?.jitter ?? 0) * 1000),
          lossPct,
          rtt: typeof pair?.currentRoundTripTime === 'number' ? Math.round(pair.currentRoundTripTime * 1000) : null,
          audioKbps: Math.round(audioKbps),
          audioJitterMs: Math.round(Number(audio?.jitter ?? 0) * 1000),
          droppedFrames,
          freezes,
          route,
        }

        // Uma linha por transmissor: "a tela do Fulano travou" passa a vir com números.
        if (!prev.logged && bytes > 0) {
          prev.logged = true
          infoLog('viewer', 'recebendo vídeo', { peer: peerId, size: `${row.width}×${row.height}`, route })
        }
        // Perda alta é avisada na entrada do estado, não a cada segundo — o histórico tem
        // 400 eventos e uma rede ruim encheria tudo sozinha.
        if (lossPct >= 5 && !prev.lossy) {
          prev.lossy = true
          warnLog('viewer', 'perda de pacotes na chegada', { peer: peerId, lossPct, rtt: row.rtt, route })
        } else if (lossPct < 1) {
          prev.lossy = false
        }
        if (droppedFrames > 0) incrementMetric('viewer.framesDropped', droppedFrames)
        if (freezes > prev.freezes) incrementMetric('viewer.freezes', freezes - prev.freezes)

        previous.set(peerId, { ...prev, bytes, at, audioBytes, audioAt: at, dropped, freezes })
        rows.push(row)
      }

      if (cancelled) return

      const list = [...next.entries()].filter(([, on]) => on).map(([id]) => id)
      for (const id of list) if (!stalledNow.includes(id)) warnLog('viewer', 'imagem parou de chegar', { peer: id })
      for (const id of stalledNow) if (!list.includes(id)) infoLog('viewer', 'imagem voltou', { peer: id })
      stalledNow = list
      setStalled((prevList) =>
        prevList.length === list.length && prevList.every((id, index) => id === list[index]) ? prevList : list,
      )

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
    remoteStreams,
    localStream,
    stats,
    viewerStats,
    publish,
    unpublish,
    replaceCapture,
    setLocked: setLockedRoom,
  }
}
