// O áudio do aplicativo e o microfone saem em tracks SEPARADAS: no espectador cada um
// tem o próprio volume, e silenciar a transmissão não pode emudecer a voz de quem fala.
// As duas tracks vivem enquanto a sala durar: ligar o mic, trocar de dispositivo ou
// recapturar o app é só conectar outra fonte no destino — sem replaceTrack e sem
// renegociar com quem está assistindo.
export type Mixer = {
  /** Áudio do aplicativo (a tela compartilhada). */
  track: MediaStreamTrack
  /** Microfone, já com o ganho escolhido por quem fala. */
  micTrack: MediaStreamTrack
  setApp: (track: MediaStreamTrack | null) => void
  setMic: (track: MediaStreamTrack | null) => void
  /** Ganho do microfone: 1 é o nível do dispositivo, até 2 amplifica. */
  setMicGain: (gain: number) => void
  dispose: () => void
}

type Source = { node: MediaStreamAudioSourceNode; track: MediaStreamTrack; gain?: GainNode }

export function createMixer(): Mixer | null {
  // Sem AudioContext não há mistura: quem chama cai na track crua.
  let ctx: AudioContext
  try {
    ctx = new AudioContext({ sampleRate: 48000 })
  } catch {
    return null
  }
  // A recaptura automática não vem de um clique: sem resume o contexto pode nascer
  // suspenso e o áudio sairia mudo.
  void ctx.resume()

  const appDest = ctx.createMediaStreamDestination()
  const micDest = ctx.createMediaStreamDestination()
  const appOutput = appDest.stream.getAudioTracks()[0]
  const micOutput = micDest.stream.getAudioTracks()[0]
  // O som do app pode ser jogo/música: o encoder trata melhor com esta dica do que
  // com o padrão de voz. O microfone é voz e isso ajuda o Opus a economizar banda.
  appOutput.contentHint = 'music'
  micOutput.contentHint = 'speech'
  let app: Source | null = null
  let mic: Source | null = null
  // O ganho escolhido sobrevive à troca de dispositivo: o nó novo já nasce com ele.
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
      // O microfone passa por um ganho próprio: é ele que o ajuste de volume do
      // espectador e o do próprio dono controlam, sem tocar no som do app.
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
