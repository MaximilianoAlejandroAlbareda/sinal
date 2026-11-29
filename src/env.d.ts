/// <reference types="vite/client" />

export type CaptureSource = {
  id: string
  name: string
  thumbnail: string
}

export type AudioProcess = {
  pid: number
  name: string
}

export type AudioChunk = {
  buffer: Float32Array | number[]
  channels: number
  sampleRate: number
}

declare global {
  interface Window {
    sinal?: {
      isDesktop: true
      listSources: () => Promise<CaptureSource[]>
      selectSource: (id: string, audio: boolean) => Promise<void>
      clearSource: () => Promise<void>
      lanInfo: () => Promise<{ port: number; addresses: string[] }>
      listAudioProcesses: () => Promise<AudioProcess[]>
      /**
       * Processo que entrega o áudio da janela capturada (desktop, Windows).
       * `playing: false` = o app estava pausado na seleção; o alvo é o dono da
       * janela e o som entra quando ele voltar a tocar.
       */
      resolveAudioForSource: (sourceId: string) => Promise<{ pid: number; playing: boolean } | null>
      startAudioCapture: (pid: number) => Promise<boolean>
      stopAudioCapture: () => Promise<boolean>
      onAudioData: (callback: (chunk: AudioChunk) => void) => () => void
      onRefit: (callback: () => void) => () => void
    }
  }
}
