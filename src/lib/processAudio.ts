export type ProcessAudio = {
  stream: MediaStream
  peak: () => number
  dispose: () => void
}

const MAX_PENDING = 60

type GeneratorCtor = new (init: { kind: 'audio' }) => MediaStreamTrack & {
  writable: WritableStream<AudioData>
}

export async function startProcessAudio(pid: number): Promise<ProcessAudio | null> {
  const api = window.sinal
  if (!api?.onAudioData || !api.startAudioCapture) return null

  const Generator = (globalThis as unknown as { MediaStreamTrackGenerator?: GeneratorCtor }).MediaStreamTrackGenerator
  if (!Generator || typeof AudioData === 'undefined') return null

  const track = new Generator({ kind: 'audio' })
  const writer = track.writable.getWriter()
  track.contentHint = 'music'

  let peak = 0
  let timestamp = 0
  let pending = 0

  const unsubscribe = api.onAudioData((chunk) => {
    const raw = chunk?.buffer
    if (!raw || !raw.length) return

    const interleaved = raw instanceof Float32Array ? raw : Float32Array.from(raw as ArrayLike<number>)
    const sourceChannels = Math.max(1, Math.round(Number(chunk.channels) || 1))
    const channels = Math.min(2, sourceChannels)
    const sampleRate = Number(chunk.sampleRate) || 48000
    const frames = Math.floor(interleaved.length / sourceChannels)
    if (!frames) return
    if (pending >= MAX_PENDING) return

    const planar = new Float32Array(frames * channels)
    for (let i = 0; i < frames; i += 1) {
      for (let c = 0; c < channels; c += 1) {
        const value = interleaved[i * sourceChannels + c] || 0
        planar[c * frames + i] = value
        const level = Math.abs(value)
        if (level > peak) peak = level
      }
    }

    pending += 1
    const frame = new AudioData({
      format: 'f32-planar',
      sampleRate,
      numberOfFrames: frames,
      numberOfChannels: channels,
      timestamp,
      data: planar,
    })
    timestamp += Math.round((frames / sampleRate) * 1e6)
    writer
      .write(frame)
      .catch(() => {})
      .finally(() => {
        pending -= 1
        frame.close()
      })
  })

  const started = await api.startAudioCapture(pid)
  if (!started) {
    unsubscribe()
    void writer.close().catch(() => {})
    return null
  }

  return {
    stream: new MediaStream([track]),
    peak: () => peak,
    dispose: () => {
      unsubscribe()
      void api.stopAudioCapture?.()
      void writer.close().catch(() => {})
      track.stop()
    },
  }
}
