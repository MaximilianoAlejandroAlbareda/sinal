export type AudioChain = {
  stream: MediaStream
  peak: () => number
  dispose: () => void
}

const TARGET_PEAK = 0.45
const SILENCE = 0.002
const MAX_GAIN = 12
const TICK_MS = 50

export function boostAudio(
  source: MediaStream,
  onSwitch?: () => void
): AudioChain | null {
  const track = source.getAudioTracks()[0]
  if (!track) return null

  const ctx = new AudioContext({ sampleRate: 48000 })
  void ctx.resume()
  const input = ctx.createMediaStreamSource(new MediaStream([track]))

  const gain = ctx.createGain()
  const destination = ctx.createMediaStreamDestination()
  input.connect(gain)
  gain.connect(destination)

  const analyser = ctx.createAnalyser()
  analyser.fftSize = 2048
  input.connect(analyser)
  const buffer = new Float32Array(analyser.fftSize)

  let peak = 0
  let envelope = 0
  let current = 1
  const timer = window.setInterval(() => {
    analyser.getFloatTimeDomainData(buffer)
    peak = 0
    for (const value of buffer) peak = Math.max(peak, Math.abs(value))

    envelope = peak > 0 ? Math.max(peak, envelope * 0.9) : envelope * 0.98

    let target =
      envelope < SILENCE ? 1 : Math.min(MAX_GAIN, TARGET_PEAK / Math.max(envelope, 0.0001))
    if (target < 1) target = 1

    const smoothing = target < current ? 0.35 : 0.12
    current += (target - current) * smoothing

    const now = ctx.currentTime
    gain.gain.cancelScheduledValues(now)
    gain.gain.setTargetAtTime(current, now, 0.03)
  }, TICK_MS)

  const output = destination.stream.getAudioTracks()[0]
  output.contentHint = 'music'

  return {
    stream: new MediaStream([output]),
    peak: () => peak,
    dispose: () => {
      window.clearInterval(timer)
      output.stop()
      track.stop()
      void ctx.close()
      onSwitch?.()
    },
  }
}
