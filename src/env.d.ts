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
      selectSource: (id: string, audio: boolean, name?: string) => Promise<void>
      clearSource: () => Promise<void>
      lanInfo: () => Promise<{ port: number; addresses: string[] }>
      getAutoStart: () => Promise<boolean>
      setAutoStart: (on: boolean) => Promise<boolean>
      takePendingRoom: () => Promise<string | null>
      onOpenRoom: (callback: (code: string) => void) => () => void
      takePendingFriend: () => Promise<string | null>
      onAddFriend: (callback: (code: string) => void) => () => void
      minimizeWindow: () => Promise<void>
      toggleMaximizeWindow: () => Promise<boolean>
      closeWindow: () => Promise<void>
      setWindowFullscreen: (on: boolean) => Promise<void>
      onWindowState: (callback: (state: { maximized: boolean; fullscreen: boolean }) => void) => () => void
      listAudioProcesses: () => Promise<AudioProcess[]>
      resolveAudioForSource: (sourceId: string) => Promise<{ pid: number; playing: boolean } | null>
      startAudioCapture: (pid: number) => Promise<boolean>
      stopAudioCapture: () => Promise<boolean>
      onAudioData: (callback: (chunk: AudioChunk) => void) => () => void
      googleIdToken: () => Promise<{ ok: boolean; idToken?: string; error?: string }>
      devSignalingUrl: string
      readSession: () => Promise<{ token: string; user: { id: string; name: string; code: string } } | null>
      saveSession: (token: string, user: { id: string; name: string; code: string }) => Promise<boolean>
      clearSession: () => Promise<boolean>
      onRefit: (callback: () => void) => () => void
      nativeCapture?: boolean
      startNativeCapture?: (
        sourceId: string,
        requestId: number,
      ) => Promise<{
        ok: boolean
        session?: number
        width?: number
        height?: number
        cursor?: string
        reason?: string
        interrupted?: boolean
      }>
      stopNativeCapture?: () => Promise<boolean>
    }
  }
}
