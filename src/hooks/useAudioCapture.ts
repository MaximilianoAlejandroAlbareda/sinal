import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { boostAudio, type AudioChain } from '../lib/audio'
import { startProcessAudio, type ProcessAudio } from '../lib/processAudio'
import {
  CAPTURE_AUDIO,
  captureVideoFor,
  describeAudioTracks,
  describeVideoTrack,
  resolveAudioMode,
  type AudioMode,
} from '../lib/captureConfig'
import type { Quality } from '../lib/settings'
import { debugLog, describeError, infoLog, warnLog } from '../lib/diagnostics'
import { createMixer, type Mixer } from '../lib/mixer'
import type { AudioProcess } from '../env'

type Options = {
  includeAudio: boolean
  audioChoice: string
  audioApps: AudioProcess[]
  /** Perfil de qualidade da tela (configurações); 'auto' é o de sempre. */
  quality: Quality
}

export type AudioCapture = {
  /** Aviso atual sobre o áudio da transmissão (vazio = tudo certo). */
  warning: string
  setWarning: (message: string) => void
  clearWarning: () => void
  /** Fonte de áudio escolhida para a captura em andamento (usada no refit). */
  modeRef: MutableRefObject<AudioMode>
  /** Mede o nível por alguns segundos e avisa se o áudio está mudo. */
  check: (stream: MediaStream, sourceKind?: 'app' | 'system', paused?: boolean) => void
  /** Envolve a captura com o ganho adaptativo e devolve o stream publicado. */
  boost: (captured: MediaStream, onSwitch?: () => void) => MediaStream
  /** Para medidores, ganho e captura por processo. */
  release: () => void
  captureSystem: (sourceId: string, audio: boolean, sourceName?: string) => Promise<MediaStream>
  captureSelection: (sourceId: string, sourceName: string) => Promise<MediaStream>
  /** O microfone está aberto e entra na mistura. */
  micOn: boolean
  /** Abre o mic e devolve a track publicável (a do mixer, quando existe). */
  startMic: (stream: MediaStream) => MediaStreamTrack | null
  /** Fecha o mic e libera o dispositivo; o áudio do app continua na mistura. */
  stopMic: () => void
  /** Track do microfone publicável agora (separada do áudio do app). */
  micTrack: () => MediaStreamTrack | null
  /** Ganho do microfone publicado: 1 é o nível do dispositivo, até 2 amplifica. */
  setMicGain: (gain: number) => void
}

/**
 * Tudo que envolve o áudio da transmissão: medidor de nível, ganho adaptativo e a
 * captura por aplicativo (WASAPI process loopback). Fica fora do Room.tsx para o
 * ciclo de vida (criar, trocar e descartar o AudioContext) ter um dono só.
 *
 * O que é capturado entra no stream, que o WebRTC envia: aqui só se decide de onde
 * vem o som e se ele está audível.
 */
export function useAudioCapture(options: Options): AudioCapture {
  const [warning, setWarning] = useState('')
  const [micOn, setMicOn] = useState(false)
  const checkRef = useRef<{ timer: number; ctx: AudioContext } | null>(null)
  const chainRef = useRef<AudioChain | null>(null)
  const processRef = useRef<ProcessAudio | null>(null)
  const modeRef = useRef<AudioMode>({ kind: 'none' })
  // A mistura vive enquanto a sala viver: as tracks que saem dela são as mesmas
  // durante toda a transmissão, então ligar/desligar o mic não mexe no sender.
  const mixerRef = useRef<Mixer | null>(null)
  const micStreamRef = useRef<MediaStream | null>(null)
  // O ganho pode ser escolhido antes do mixer nascer (mic ainda desligado): fica
  // guardado para ser aplicado quando ele existir.
  const micGainRef = useRef(1)
  // As opções mudam a cada render; os callbacks estáveis leem sempre a última.
  const optionsRef = useRef(options)
  optionsRef.current = options

  const stopCheck = useCallback(() => {
    const running = checkRef.current
    if (!running) return
    window.clearInterval(running.timer)
    void running.ctx.close()
    checkRef.current = null
  }, [])

  const clearWarning = useCallback(() => setWarning(''), [])

  const ensureMixer = useCallback(() => {
    if (!mixerRef.current) mixerRef.current = createMixer()
    return mixerRef.current
  }, [])

  const micTrack = useCallback(
    () => mixerRef.current?.micTrack ?? micStreamRef.current?.getAudioTracks()[0] ?? null,
    [],
  )

  const setMicGain = useCallback((gain: number) => {
    micGainRef.current = Math.min(2, Math.max(0, gain))
    mixerRef.current?.setMicGain(micGainRef.current)
  }, [])

  const startMic = useCallback(
    (stream: MediaStream): MediaStreamTrack | null => {
      const track = stream.getAudioTracks()[0]
      if (!track) return null
      const previous = micStreamRef.current
      micStreamRef.current = stream
      track.contentHint = 'speech'
      setMicOn(true)
      const mixer = ensureMixer()
      mixer?.setMicGain(micGainRef.current)
      mixer?.setMic(track)
      // A track anterior só é parada depois que a nova já entrou na mistura.
      previous?.getTracks().forEach((old) => {
        if (old !== track) old.stop()
      })
      infoLog('audio', 'microfone aberto', { label: track.label, settings: track.getSettings() })
      return mixer?.micTrack ?? track
    },
    [ensureMixer],
  )

  const stopMic = useCallback(() => {
    const stream = micStreamRef.current
    micStreamRef.current = null
    mixerRef.current?.setMic(null)
    stream?.getTracks().forEach((track) => track.stop())
    setMicOn(false)
    infoLog('audio', 'microfone fechado')
  }, [])

  // O loopback do Windows captura a saída padrão; se ela for um dispositivo
  // virtual (Sonar, Voicemod, NVIDIA) ou estiver sem volume, sai silêncio e o
  // espectador não ouve nada. Medir o nível logo após publicar torna isso visível.
  const check = useCallback(
    (stream: MediaStream, sourceKind?: 'app' | 'system', paused = false) => {
      stopCheck()

      const track = stream.getAudioTracks()[0]
      if (!track) {
        warnLog('audio', 'transmissão sem track de áudio', describeAudioTracks(stream))
        setWarning(
          'A transmissão saiu sem áudio. Marque "Incluir áudio" e use "Alterar janela" para recapturar com som, sem encerrar a transmissão.',
        )
        return
      }

      // Pausado na seleção: a track já está no ar (o alvo é o processo dono da
      // janela) e o som entra quando o app voltar a tocar, sem retransmitir.
      if (paused) {
        setWarning(
          'O aplicativo estava pausado. A transmissão já vai com a faixa de áudio: o som entra assim que ele voltar a tocar.',
        )
      }

      let ctx: AudioContext
      try {
        ctx = new AudioContext()
      } catch (error) {
        warnLog('audio', 'não foi possível abrir o contexto para medir o nível', describeError(error))
        return
      }
      // Sem resume o contexto pode nascer suspenso (principalmente na recaptura, que
      // não vem de um clique) e o medidor leria zero: falso aviso de "sem som".
      void ctx.resume()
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
        if (paused && peak > 0.002) setWarning('')
        if (Date.now() - started < 5000) return
        window.clearInterval(timer)
        checkRef.current = null
        void ctx.close()
        const isSystem = sourceKind === 'system'
        debugLog('audio', 'nível medido', { peak: Number(peak.toFixed(4)), sourceKind: sourceKind ?? 'app', paused })
        if (isSystem && peak < 0.002) {
          setWarning(
            'O áudio do sistema está saindo mudo. O Windows captura o dispositivo de saída padrão: se ele for virtual (SteelSeries Sonar, Voicemod, NVIDIA) ou estiver sem volume, os espectadores não ouvem nada. Troque a saída padrão para o fone ou a caixa e use "Alterar janela" para recapturar o som.',
          )
        } else if (!paused) {
          setWarning('')
        }
      }, 200)

      checkRef.current = { timer, ctx }
    },
    [stopCheck],
  )

  // Publica o áudio já ampliado: o que sai para os espectadores tem nível audível
  // e silêncio de verdade nas pausas, sem depender do dispositivo de saída do PC.
  const boost = useCallback(
    (captured: MediaStream, onSwitch?: () => void): MediaStream => {
      chainRef.current?.dispose()
      chainRef.current = null
      const chain = boostAudio(captured, onSwitch)
      if (!chain) {
        // Captura sem som nesta troca: a mistura não pode ficar com a fonte antiga.
        // O microfone é uma track à parte e não entra aqui — o vídeo vai sozinho.
        mixerRef.current?.setApp(null)
        return new MediaStream([...captured.getVideoTracks()])
      }
      chainRef.current = chain
      const appTrack = chain.stream.getAudioTracks()[0] ?? null
      const mixer = ensureMixer()
      mixer?.setApp(appTrack)
      const audio = mixer ? mixer.track : appTrack
      return new MediaStream([...captured.getVideoTracks(), ...(audio ? [audio] : [])])
    },
    [ensureMixer],
  )

  const release = useCallback(() => {
    stopCheck()
    // Só a fonte do app sai da mistura: o microfone é uma captura à parte e continua
    // no ar quando a tela é encerrada.
    mixerRef.current?.setApp(null)
    chainRef.current?.dispose()
    chainRef.current = null
    processRef.current?.dispose()
    processRef.current = null
    modeRef.current = { kind: 'none' }
  }, [stopCheck])

  const captureSystem = useCallback(
    async (sourceId: string, audio: boolean, sourceName = ''): Promise<MediaStream> => {
      infoLog('capture', 'abrindo captura do sistema', { sourceId, sourceName, audio })
      await window.sinal?.selectSource(sourceId, audio, sourceName)
      let captured: MediaStream
      try {
        captured = await navigator.mediaDevices.getDisplayMedia({
          video: captureVideoFor(optionsRef.current.quality),
          audio: audio ? CAPTURE_AUDIO : false,
        })
      } catch (error) {
        // A escolha pendente ficaria valendo para a próxima captura e entregaria a
        // janela errada (ou uma tela qualquer) sem aviso.
        try {
          await window.sinal?.clearSource?.()
        } catch {
          /* sem ponte com o processo principal */
        }
        warnLog('capture', 'getDisplayMedia falhou', { sourceId, audio, ...describeError(error) })
        throw error
      }
      const video = describeVideoTrack(captured)
      const audioTracks = describeAudioTracks(captured)
      infoLog('capture', 'captura do sistema pronta', { video, audio: audioTracks })
      if (audio) check(captured, 'system')
      return boost(captured)
    },
    [boost, check],
  )

  const captureSelection = useCallback(
    async (sourceId: string, sourceName: string): Promise<MediaStream> => {
      const { includeAudio, audioChoice, audioApps } = optionsRef.current
      let mode = resolveAudioMode({ includeAudio, audioChoice, audioApps, sourceName })
      let paused = false

      // O nome só casa quando o título da janela traz o nome do app. O pid dono da
      // janela acerta nos dois casos — inclusive com o app pausado, quando a sessão
      // de áudio dele não aparece entre as ativas.
      if (includeAudio && audioChoice === 'auto') {
        try {
          const detected = await window.sinal?.resolveAudioForSource?.(sourceId)
          if (detected) {
            mode = { kind: 'app', pid: detected.pid }
            paused = !detected.playing
          }
        } catch (error) {
          debugLog('audio', 'mapa janela/processo indisponível; seguindo pelo nome', describeError(error))
        }
      }
      modeRef.current = mode
      infoLog('audio', 'fonte de áudio escolhida', { mode, sourceName, paused })
      release()

      // Modo automático sem aplicativo correspondente: antes saía mudo e sem aviso.
      if (mode.kind === 'none' && includeAudio && audioChoice === 'auto') {
        setWarning(
          'A transmissão saiu sem som: a janela escolhida não bateu com nenhum aplicativo tocando áudio. Em "Áudio de", escolha o app (ou "Todo o som do sistema") e use "Alterar janela" para trocar a fonte com som.',
        )
      }

      if (mode.kind === 'app') {
        await window.sinal?.selectSource(sourceId, false, sourceName)
        let video: MediaStream
        try {
          video = await navigator.mediaDevices.getDisplayMedia({
            video: captureVideoFor(optionsRef.current.quality),
            audio: false,
          })
        } catch (error) {
          try {
            await window.sinal?.clearSource?.()
          } catch {
            /* sem ponte com o processo principal */
          }
          warnLog('capture', 'getDisplayMedia falhou (captura por aplicativo)', {
            sourceId,
            pid: mode.pid,
            ...describeError(error),
          })
          throw error
        }

        const processAudio = await startProcessAudio(mode.pid)
        if (processAudio) {
          processRef.current = processAudio
          check(processAudio.stream, 'app', paused)
          const boosted = boost(processAudio.stream)
          infoLog('capture', 'captura por aplicativo pronta', {
            pid: mode.pid,
            video: describeVideoTrack(video),
            audio: describeAudioTracks(boosted),
          })
          return new MediaStream([...video.getVideoTracks(), ...boosted.getAudioTracks()])
        }

        // Sem captura por aplicativo, não cai para o som do sistema: seria justamente
        // o mix com a call e o resto do PC. Melhor transmitir só a imagem.
        modeRef.current = { kind: 'none' }
        warnLog('audio', 'captura por aplicativo indisponível', { pid: mode.pid })
        setWarning(
          'Não foi possível capturar o áudio desse aplicativo. A transmissão saiu sem som — confira em "Áudio de" se ele aparece tocando e use "Alterar janela" para tentar de novo.',
        )
        return new MediaStream([...video.getVideoTracks()])
      }

      return captureSystem(sourceId, mode.kind === 'system', sourceName)
    },
    [boost, captureSystem, check, release],
  )

  // O componente pode sair da sala com o medidor ou o ganho ainda de pé.
  useEffect(
    () => () => {
      const running = checkRef.current
      if (running) {
        window.clearInterval(running.timer)
        void running.ctx.close()
        checkRef.current = null
      }
      chainRef.current?.dispose()
      chainRef.current = null
      processRef.current?.dispose()
      processRef.current = null
      micStreamRef.current?.getTracks().forEach((track) => track.stop())
      micStreamRef.current = null
      mixerRef.current?.dispose()
      mixerRef.current = null
    },
    [],
  )

  return {
    warning,
    setWarning,
    clearWarning,
    modeRef,
    check,
    boost,
    release,
    captureSystem,
    captureSelection,
    micOn,
    startMic,
    stopMic,
    micTrack,
    setMicGain,
  }
}
