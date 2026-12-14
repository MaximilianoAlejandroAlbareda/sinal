import { useEffect, useRef } from 'react'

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
