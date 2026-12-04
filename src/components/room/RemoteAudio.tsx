import { useEffect, useRef } from 'react'

// A voz de quem está no microfone toca num elemento escondido: ela não mora no vídeo da
// transmissão, para o volume dos dois ser independente. O som passa pelo Web Audio
// porque o ganho pode ir até 200% (microfone baixo) e `HTMLMediaElement.volume` para em 1.
export default function RemoteAudio({ stream, volume }: { stream: MediaStream; volume: number }) {
  const ref = useRef<HTMLAudioElement>(null)
  const gainRef = useRef<GainNode | null>(null)

  useEffect(() => {
    const element = ref.current
    if (!element) return
    element.srcObject = stream
    void element.play().catch(() => {})

    let ctx: AudioContext | null = null
    let source: MediaStreamAudioSourceNode | null = null
    let gain: GainNode | null = null
    try {
      ctx = new AudioContext()
      source = ctx.createMediaStreamSource(stream)
      gain = ctx.createGain()
      gain.gain.value = volume
      source.connect(gain)
      gain.connect(ctx.destination)
      // Sem resume o contexto pode nascer suspenso (o autoplay só libera depois de um
      // gesto) e a voz sairia muda; o primeiro clique/toque no app libera o áudio.
      const unlock = () => void ctx?.resume().catch(() => {})
      void ctx.resume().catch(() => {})
      window.addEventListener('pointerdown', unlock)
      window.addEventListener('keydown', unlock)
      element.muted = true
      gainRef.current = gain
      return () => {
        window.removeEventListener('pointerdown', unlock)
        window.removeEventListener('keydown', unlock)
        element.srcObject = null
        source?.disconnect()
        gain?.disconnect()
        void ctx?.close()
        gainRef.current = null
      }
    } catch {
      // Sem Web Audio o volume volta para o elemento (que só chega a 100%).
      element.muted = false
      element.volume = Math.min(1, volume)
      return () => {
        element.srcObject = null
      }
    }
  }, [stream])

  useEffect(() => {
    const gain = gainRef.current
    const element = ref.current
    if (gain) {
      gain.gain.value = volume
      return
    }
    if (!element) return
    element.muted = volume === 0
    element.volume = Math.min(1, volume)
  }, [volume])

  return <audio ref={ref} className="remote-audio" autoPlay playsInline />
}
