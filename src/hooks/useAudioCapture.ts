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
import { startNativeVideo } from '../lib/nativeCapture'

type Options = {
  includeAudio: boolean
  audioChoice: string
  audioApps: AudioProcess[]
  quality: Quality
  onNativeEnded?: (sourceId: string) => void
}

export type AudioCapture = {
  warning: string
  setWarning: (message: string) => void
  clearWarning: () => void
  modeRef: MutableRefObject<AudioMode>
  check: (stream: MediaStream, sourceKind?: 'app' | 'system', paused?: boolean) => void
  boost: (captured: MediaStream, onSwitch?: () => void) => MediaStream
  release: () => void
  captureSystem: (sourceId: string, audio: boolean, sourceName?: string) => Promise<MediaStream>
  captureSelection: (sourceId: string, sourceName: string) => Promise<MediaStream>
  hasNative: () => boolean
  micOn: boolean
  startMic: (stream: MediaStream) => MediaStreamTrack | null
  stopMic: () => void
  micTrack: () => MediaStreamTrack | null
  setMicGain: (gain: number) => void
}

export function useAudioCapture(options: Options): AudioCapture {
  const [warning, setWarning] = useState('')
  const [micOn, setMicOn] = useState(false)
  const checkRef = useRef<{ timer: number; ctx: AudioContext } | null>(null)
  const chainRef = useRef<AudioChain | null>(null)
  const processRef = useRef<ProcessAudio | null>(null)
  const modeRef = useRef<AudioMode>({ kind: 'none' })
  const mixerRef = useRef<Mixer | null>(null)
  const micStreamRef = useRef<MediaStream | null>(null)
  const micGainRef = useRef(1)
  const optionsRef = useRef(options)
  optionsRef.current = options
  const nativeDisabledRef = useRef<Set<string>>(new Set())
  const activeNativeRef = useRef<{ sourceId: string; stop: () => void } | null>(null)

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

  const boost = useCallback(
    (captured: MediaStream, onSwitch?: () => void): MediaStream => {
      chainRef.current?.dispose()
      chainRef.current = null
      const chain = boostAudio(captured, onSwitch)
      if (!chain) {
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
    activeNativeRef.current?.stop()
    activeNativeRef.current = null
    mixerRef.current?.setApp(null)
    chainRef.current?.dispose()
    chainRef.current = null
    processRef.current?.dispose()
    processRef.current = null
    modeRef.current = { kind: 'none' }
  }, [stopCheck])

  const hasNative = useCallback(() => Boolean(activeNativeRef.current), [])

  const nativeVideoFor = useCallback(
    async (sourceId: string): Promise<{ track: MediaStreamTrack } | null> => {
      if (!window.sinal?.nativeCapture || nativeDisabledRef.current.has(sourceId)) return null
      activeNativeRef.current?.stop()
      activeNativeRef.current = null
      const result = await startNativeVideo(sourceId, {
        onEnded: (reason) => {
          nativeDisabledRef.current.add(sourceId)
          if (activeNativeRef.current?.sourceId === sourceId) activeNativeRef.current = null
          warnLog('capture', 'captura nativa terminou; trocando para a captura do Chromium', {
            sourceId,
            reason,
          })
          optionsRef.current.onNativeEnded?.(sourceId)
        },
      })
      if (!result.video) {
        if (!result.interrupted) nativeDisabledRef.current.add(sourceId)
        warnLog('capture', 'captura nativa indisponível; usando a captura do Chromium', {
          sourceId,
          reason: result.reason,
        })
        return null
      }
      activeNativeRef.current = { sourceId, stop: result.video.stop }
      infoLog('capture', 'captura nativa iniciada', {
        sourceId,
        session: result.video.session,
        video: result.video.info(),
      })
      return { track: result.video.track }
    },
    [],
  )

  const captureSystem = useCallback(
    async (sourceId: string, audio: boolean, sourceName = ''): Promise<MediaStream> => {
      infoLog('capture', 'abrindo captura do sistema', { sourceId, sourceName, audio })
      const native = await nativeVideoFor(sourceId)
      if (native) {
        if (!audio) {
          const stream = new MediaStream([native.track])
          infoLog('capture', 'captura do sistema pronta (vídeo nativo, sem áudio)', {
            video: describeVideoTrack(stream),
          })
          return boost(stream)
        }
        await window.sinal?.selectSource(sourceId, true, sourceName)
        let captured: MediaStream
        try {
          captured = await navigator.mediaDevices.getDisplayMedia({
            video: captureVideoFor(optionsRef.current.quality),
            audio: CAPTURE_AUDIO,
          })
        } catch (error) {
          activeNativeRef.current?.stop()
          activeNativeRef.current = null
          try {
            await window.sinal?.clearSource?.()
          } catch {
          }
          warnLog('capture', 'getDisplayMedia falhou (áudio do sistema)', {
            sourceId,
            sourceName,
            ...describeError(error),
          })
          throw error
        }
        const audioTracks = captured.getAudioTracks()
        captured.getVideoTracks().forEach((track) => track.stop())
        const stream = new MediaStream([native.track, ...audioTracks])
        infoLog('capture', 'captura do sistema pronta (vídeo nativo)', {
          video: describeVideoTrack(stream),
          audio: describeAudioTracks(stream),
        })
        check(stream, 'system')
        return boost(stream)
      }
      await window.sinal?.selectSource(sourceId, audio, sourceName)
      let captured: MediaStream
      try {
        captured = await navigator.mediaDevices.getDisplayMedia({
          video: captureVideoFor(optionsRef.current.quality),
          audio: audio ? CAPTURE_AUDIO : false,
        })
      } catch (error) {
        try {
          await window.sinal?.clearSource?.()
        } catch {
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
    [boost, check, nativeVideoFor],
  )

  const captureSelection = useCallback(
    async (sourceId: string, sourceName: string): Promise<MediaStream> => {
      const { includeAudio, audioChoice, audioApps } = optionsRef.current
      let mode = resolveAudioMode({ includeAudio, audioChoice, audioApps, sourceName })
      let paused = false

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

      if (mode.kind === 'none' && includeAudio && audioChoice === 'auto') {
        setWarning(
          'A transmissão saiu sem som: a janela escolhida não bateu com nenhum aplicativo tocando áudio. Em "Áudio de", escolha o app (ou "Todo o som do sistema") e use "Alterar janela" para trocar a fonte com som.',
        )
      }

      if (mode.kind === 'app') {
        const native = await nativeVideoFor(sourceId)
        if (native) {
          const processAudio = await startProcessAudio(mode.pid)
          if (processAudio) {
            processRef.current = processAudio
            check(processAudio.stream, 'app', paused)
            const boosted = boost(processAudio.stream)
            infoLog('capture', 'captura por aplicativo pronta (vídeo nativo)', {
              pid: mode.pid,
              video: describeVideoTrack(new MediaStream([native.track])),
              audio: describeAudioTracks(boosted),
            })
            return new MediaStream([native.track, ...boosted.getAudioTracks()])
          }
          modeRef.current = { kind: 'none' }
          warnLog('audio', 'captura por aplicativo indisponível (vídeo nativo)', { pid: mode.pid })
          setWarning(
            'Não foi possível capturar o áudio desse aplicativo. A transmissão saiu sem som — confira em "Áudio de" se ele aparece tocando e use "Alterar janela" para tentar de novo.',
          )
          return new MediaStream([native.track])
        }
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

        modeRef.current = { kind: 'none' }
        warnLog('audio', 'captura por aplicativo indisponível', { pid: mode.pid })
        setWarning(
          'Não foi possível capturar o áudio desse aplicativo. A transmissão saiu sem som — confira em "Áudio de" se ele aparece tocando e use "Alterar janela" para tentar de novo.',
        )
        return new MediaStream([...video.getVideoTracks()])
      }

      return captureSystem(sourceId, mode.kind === 'system', sourceName)
    },
    [boost, captureSystem, check, nativeVideoFor, release],
  )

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
      activeNativeRef.current?.stop()
      activeNativeRef.current = null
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
    hasNative,
    micOn,
    startMic,
    stopMic,
    micTrack,
    setMicGain,
  }
}
