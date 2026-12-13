export type Mixer = {
  track: MediaStreamTrack
  micTrack: MediaStreamTrack
  setApp: (track: MediaStreamTrack | null) => void
  setMic: (track: MediaStreamTrack | null) => void
  setMicGain: (gain: number) => void
  dispose: () => void
}

type Source = { node: MediaStreamAudioSourceNode; track: MediaStreamTrack; gain?: GainNode }

export function createMixer(): Mixer | null {
  let ctx: AudioContext
  try {
    ctx = new AudioContext({ sampleRate: 48000 })
  } catch {
    return null
  }
  void ctx.resume()

  const appDest = ctx.createMediaStreamDestination()
  const micDest = ctx.createMediaStreamDestination()
  const appOutput = appDest.stream.getAudioTracks()[0]
  const micOutput = micDest.stream.getAudioTracks()[0]
  appOutput.contentHint = 'music'
  micOutput.contentHint = 'speech'
  let app: Source | null = null
  let mic: Source | null = null
  let micGain = 1

  const drop = (source: Source | null) => {
    if (!source) return
    source.node.disconnect()
    source.gain?.disconnect()
  }

  return {
    track: appOutput,
    micTrack: micOutput,
    setApp(track) {
      if (app?.track === track) return
      drop(app)
      app = null
      if (!track) return
      const node = ctx.createMediaStreamSource(new MediaStream([track]))
      node.connect(appDest)
      app = { node, track }
    },
    setMic(track) {
      if (mic?.track === track) return
      drop(mic)
      mic = null
      if (!track) return
      const node = ctx.createMediaStreamSource(new MediaStream([track]))
      const gain = ctx.createGain()
      gain.gain.value = micGain
      node.connect(gain)
      gain.connect(micDest)
      mic = { node, track, gain }
    },
    setMicGain(gain) {
      micGain = Math.min(2, Math.max(0, gain))
      if (mic?.gain) mic.gain.gain.value = micGain
    },
    dispose() {
      drop(app)
      drop(mic)
      app = null
      mic = null
      appOutput.stop()
      micOutput.stop()
      void ctx.close()
    },
  }
}
