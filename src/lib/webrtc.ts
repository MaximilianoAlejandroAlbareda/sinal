// Peças de WebRTC que não dependem de React: perfil de qualidade por número de
// espectadores, configuração de ICE e ajuste dos senders.

import { debugLog, describeError } from './diagnostics'

// Cada espectador custa um upload completo do anfitrião (mesh P2P): com mais gente
// na sala a qualidade por pessoa precisa cair, senão a banda estoura e todos travam.
export function viewerProfile(viewers: number): { maxBitrate: number; maxHeight: number } {
  if (viewers <= 1) return { maxBitrate: 8_000_000, maxHeight: 0 }
  if (viewers === 2) return { maxBitrate: 6_000_000, maxHeight: 1080 }
  if (viewers === 3) return { maxBitrate: 4_000_000, maxHeight: 900 }
  return { maxBitrate: 2_500_000, maxHeight: 720 }
}

type ViteEnv = { VITE_TURN_URL?: string; VITE_TURN_USER?: string; VITE_TURN_CREDENTIAL?: string }

function viteEnv(): ViteEnv {
  const meta = import.meta as unknown as { env?: ViteEnv }
  return meta.env ?? {}
}

export function rtcConfig(env: ViteEnv = viteEnv()): RTCConfiguration {
  const iceServers: RTCIceServer[] = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ]
  if (env.VITE_TURN_URL) {
    iceServers.push({
      urls: env.VITE_TURN_URL,
      username: env.VITE_TURN_USER,
      credential: env.VITE_TURN_CREDENTIAL,
    })
  }
  return { iceServers, bundlePolicy: 'max-bundle' }
}

// O Opus do WebRTC abre ~32 kb/s em modo voz: serve para fala e vira chiado em
// música/som de jogo. Sobe o teto do áudio para o encoder usar banda de verdade.
export function tuneAudioSender(sender: RTCRtpSender) {
  try {
    const params = sender.getParameters()
    params.encodings = params.encodings?.length ? params.encodings : [{}]
    params.encodings[0].maxBitrate = 128_000
    void sender.setParameters(params).catch(() => {})
  } catch {
    /* segue com o padrão do navegador */
  }
}

/**
 * Ajusta o que sai para um espectador: teto de banda, framerate e resolução.
 *
 * `degradationPreference` é do conjunto de parâmetros (topo do objeto), não de cada
 * encoding. A versão anterior gravava em params.encodings[0] e o Chrome ignorava —
 * a política de qualidade nunca era aplicada, o que explicava a troca entre 0.5.1 e
 * 0.5.2 não mudar nada na prática.
 */
export async function tuneVideoSender(sender: RTCRtpSender, viewers: number, sourceHeight: number) {
  const profile = viewerProfile(viewers)
  const height = Number(sourceHeight) || 0
  const scale = profile.maxHeight && height > profile.maxHeight ? height / profile.maxHeight : 1
  try {
    const params = sender.getParameters()
    params.encodings = params.encodings?.length ? params.encodings : [{}]
    params.encodings[0].maxBitrate = profile.maxBitrate
    params.encodings[0].maxFramerate = 60
    params.encodings[0].scaleResolutionDownBy = Math.max(1, Math.min(4, Math.round(scale * 100) / 100))
    params.degradationPreference = 'maintain-framerate'
    await sender.setParameters(params)
    debugLog('rtc', 'sender de vídeo ajustado', {
      viewers,
      maxBitrate: profile.maxBitrate,
      scale: params.encodings[0].scaleResolutionDownBy,
      sourceHeight: height,
    })
  } catch (error) {
    debugLog('rtc', 'setParameters recusado pelo navegador', describeError(error))
  }
}

// Chave de uma conexão: a mesma dupla tem uma de saída (eu transmito) e uma de
// entrada (o peer transmite). Sem a direção, as candidatas de uma cairiam na outra.
export const connKey = (dir: 'out' | 'in', id: string) => `${dir}:${id}`
export const dirOf = (key: string): 'out' | 'in' => (key.startsWith('in:') ? 'in' : 'out')
export const peerOf = (key: string) => key.slice(key.indexOf(':') + 1)
