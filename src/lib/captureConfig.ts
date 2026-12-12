// Regras puras da captura: restrições de mídia, escolha da fonte de áudio e um
// retrato da track de vídeo para logs/diagnóstico.

import type { AudioProcess } from '../env'
import { qualityProfile, type Quality } from './settings'

const SCREEN_BASE = {
  // A captura não corta em 1920×1080. O teto existe só para declarar o tamanho
  // desejado: sem limite nenhum, o Chromium encaixa a fonte na resolução do monitor
  // principal (uma janela de 2200×1100 saía 1920×960). 8K cobre qualquer tela comum,
  // o navegador nunca amplia e quem não sustenta cede pixels pelo controlador
  // adaptativo, com medição.
  width: { max: 7680 },
  height: { max: 4320 },
  // resizeMode: 'none' pede para o navegador não encaixar a fonte num tamanho fixo.
  // Sem isso, quando a janela capturada muda de formato (ex.: vídeo em tela cheia) o
  // Chromium recorta a imagem para caber no enquadramento antigo — some a parte de baixo.
  resizeMode: 'none',
}

/**
 * Restrições da captura de tela para o perfil escolhido. Os dois perfis pedem 60 fps:
 * o controlador adaptativo pode baixar o teto do sender depois, sem recapturar, e
 * devolve o frame rate quando a imagem melhora (ver adaptive.ts).
 */
export function captureVideoFor(quality: Quality = 'auto'): MediaTrackConstraints {
  const { fps } = qualityProfile(quality)
  return { ...SCREEN_BASE, frameRate: { ideal: fps, max: fps } } as unknown as MediaTrackConstraints
}

/** Captura do perfil Automático, para quem só precisa do caso de sempre. */
export const CAPTURE_VIDEO = captureVideoFor('auto')

// Áudio do sistema não é voz: os filtros de voz do Chromium (cancela eco, corta
// ruído, ajusta ganho) abafam música e som de jogo. Pedimos a captura crua.
export const CAPTURE_AUDIO = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: 2,
} as unknown as MediaTrackConstraints

// Câmera: 720p30 é o que o PiP precisa. Pedir 1080p só gastaria banda e CPU num
// quadro que aparece pequeno na tela de quem assiste; o teto de banda também é
// próprio (ver cameraProfile em webrtc.ts).
export const CAPTURE_CAMERA = {
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30, max: 30 },
} as unknown as MediaTrackConstraints

/** Restrições da câmera: a escolhida no seletor (exata) ou a padrão do sistema. */
export function cameraConstraints(deviceId?: string | null): MediaTrackConstraints {
  if (!deviceId) return CAPTURE_CAMERA
  return { ...CAPTURE_CAMERA, deviceId: { exact: deviceId } } as unknown as MediaTrackConstraints
}

// Microfone é voz: aqui os filtros do Chromium (cancela eco, corta ruído, ajusta o
// ganho) são o comportamento desejado — o contrário do som do sistema, que pede a
// captura crua.
export const CAPTURE_MIC = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
} as unknown as MediaTrackConstraints

/** Restrições do microfone: o escolhido no seletor (exato) ou o padrão do sistema. */
export function micConstraints(deviceId?: string | null): MediaTrackConstraints {
  if (!deviceId) return CAPTURE_MIC
  return { ...CAPTURE_MIC, deviceId: { exact: deviceId } } as unknown as MediaTrackConstraints
}

// De onde vem o som transmitido: um aplicativo específico (o do que está sendo
// compartilhado), a saída toda do Windows, ou nada.
export type AudioMode = { kind: 'app'; pid: number } | { kind: 'system' } | { kind: 'none' }

/**
 * Casamento por nome, usado só quando o pid da janela não pôde ser resolvido.
 * O nome só casa quando o título da janela traz o nome do app: o Spotify mostra o
 * nome da faixa, jogo mostra o nome da cena. Por isso o pid é o caminho preferido.
 */
export function matchAudioApp(sourceName: string, apps: AudioProcess[]): AudioProcess | null {
  const title = sourceName.toLowerCase()
  return (
    apps.find((app) => {
      const name = app.name.toLowerCase().replace(/\.exe$/, '')
      // Nome de 1–2 letras casa com quase todo título: antes um app chamado "A"
      // virava o áudio de qualquer janela.
      if (name.length < 3) return false
      if (title.includes(name)) return true
      const first = name.split(' ')[0]
      return first.length > 3 && title.includes(first)
    }) ?? null
  )
}

/**
 * Decide a fonte de áudio. Sem correspondência no modo automático fica sem áudio:
 * puxar o som do sistema inteiro traria justamente a call e os outros apps que a
 * captura por aplicativo evita.
 */
export function resolveAudioMode(options: {
  includeAudio: boolean
  audioChoice: string
  audioApps: AudioProcess[]
  sourceName: string
}): AudioMode {
  const { includeAudio, audioChoice, audioApps, sourceName } = options
  if (!includeAudio) return { kind: 'none' }
  if (audioChoice === 'system') return { kind: 'system' }
  if (audioChoice === 'none') return { kind: 'none' }
  if (audioChoice !== 'auto') {
    const pid = Number(audioChoice)
    if (Number.isFinite(pid)) return { kind: 'app', pid }
  }
  const match = matchAudioApp(sourceName, audioApps)
  return match ? { kind: 'app', pid: match.pid } : { kind: 'none' }
}

/** Retrato da track de vídeo para log e painel de depuração. */
export function describeVideoTrack(stream: MediaStream | null | undefined) {
  const track = stream?.getVideoTracks()[0]
  if (!track) return null
  const settings: MediaTrackSettings & { displaySurface?: string } = track.getSettings()
  return {
    label: track.label,
    readyState: track.readyState,
    muted: track.muted,
    width: Number(settings.width ?? 0),
    height: Number(settings.height ?? 0),
    frameRate: Number(settings.frameRate ?? 0),
    displaySurface: String(settings.displaySurface ?? ''),
  }
}

/** Áudio: quantas tracks, qualidade e se o encoder vai receber alguma coisa. */
export function describeAudioTracks(stream: MediaStream | null | undefined) {
  const tracks = stream?.getAudioTracks() ?? []
  return {
    count: tracks.length,
    readyState: tracks.map((track) => track.readyState),
    muted: tracks.map((track) => track.muted),
    label: tracks[0]?.label ?? '',
  }
}
