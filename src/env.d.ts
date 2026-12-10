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
      /** `name` é o rótulo do seletor: o id de uma janela pode mudar quando ela é recriada. */
      selectSource: (id: string, audio: boolean, name?: string) => Promise<void>
      clearSource: () => Promise<void>
      lanInfo: () => Promise<{ port: number; addresses: string[] }>
      /** Início com o sistema (mesmo ajuste do menu da bandeja). */
      getAutoStart: () => Promise<boolean>
      /** Devolve o valor que passou a valer: o Windows pode recusar o pedido. */
      setAutoStart: (on: boolean) => Promise<boolean>
      /** Sala de um link sinal://sala/CODE que chegou antes de a página carregar. */
      takePendingRoom: () => Promise<string | null>
      /** Link sinal://sala/CODE aberto com o app já em execução (inclusive na bandeja). */
      onOpenRoom: (callback: (code: string) => void) => () => void
      /** Convite de amigo sinal://amigo/CODE que chegou antes de a página carregar. */
      takePendingFriend: () => Promise<string | null>
      /** Link sinal://amigo/CODE aberto com o app já em execução. */
      onAddFriend: (callback: (code: string) => void) => () => void
      /** Controles da janela sem moldura (a topbar faz o que a barra do Windows faria). */
      minimizeWindow: () => Promise<void>
      toggleMaximizeWindow: () => Promise<boolean>
      closeWindow: () => Promise<void>
      /**
       * Modo imersivo: pede à janela para ir/vir de tela cheia. Não devolve o
       * resultado — no Windows ele chega depois do pedido, pelo evento
       * `onWindowState` (fullscreen).
       */
      setWindowFullscreen: (on: boolean) => Promise<void>
      onWindowState: (callback: (state: { maximized: boolean; fullscreen: boolean }) => void) => () => void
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
      /** Login com Google: abre o navegador e devolve o ID token (ou o erro). */
      googleIdToken: () => Promise<{ ok: boolean; idToken?: string; error?: string }>
      /** Servidor do modo de teste (scripts/dev-contas.mjs); vazio fora dele. */
      devSignalingUrl: string
      /** Sessão opaca guardada no disco (DPAPI); null quando não há. */
      readSession: () => Promise<{ token: string; user: { id: string; name: string; code: string } } | null>
      saveSession: (token: string, user: { id: string; name: string; code: string }) => Promise<boolean>
      clearSession: () => Promise<boolean>
      onRefit: (callback: () => void) => () => void
    }
  }
}
