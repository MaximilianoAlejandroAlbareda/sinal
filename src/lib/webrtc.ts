// Peças de WebRTC que não dependem de React: perfil de qualidade por número de
// espectadores, configuração de ICE e ajuste dos senders.

import { debugLog, describeError, recordMetric } from './diagnostics'
import { qualityProfile, type Quality } from './settings'

// Cada espectador custa um upload completo do anfitrião (mesh P2P): com mais gente
// na sala a qualidade por pessoa precisa cair, senão a banda estoura e todos travam.
// Com uma pessoa só o teto subiu para 12 Mb/s na 0.6.3: o upload medido de quem
// transmite deu ~200 Mb/s, então os 8 Mb/s anteriores eram o teto do próprio app, não
// da conexão. Num espectador só, 1080p60 de jogo pede ~12 Mb/s pela conta de bolso
// (≈0,1 bit por pixel por quadro).
export function viewerProfile(viewers: number): { maxBitrate: number; maxHeight: number } {
  if (viewers <= 1) return { maxBitrate: 12_000_000, maxHeight: 0 }
  if (viewers === 2) return { maxBitrate: 6_000_000, maxHeight: 1080 }
  if (viewers === 3) return { maxBitrate: 4_000_000, maxHeight: 900 }
  return { maxBitrate: 2_500_000, maxHeight: 720 }
}

/** Papel de uma track de vídeo publicada: a tela (principal) ou a câmera (PiP). */
export type VideoRole = 'screen' | 'camera'

/**
 * Perfil da câmera: fixo e independente do número de espectadores.
 *
 * A tela pode cair de qualidade quando entra gente (é o que `viewerProfile` faz),
 * mas a câmera é um PiP pequeno: 720p30 a 1,2 Mb/s já entrega imagem melhor do que
 * o tamanho em que ela aparece. Um teto próprio também impede que ela dispute
 * banda com a tela — dois encoders por espectador custam upload e CPU.
 */
export function cameraProfile(): { maxBitrate: number; maxFramerate: number } {
  return { maxBitrate: 1_200_000, maxFramerate: 30 }
}

/**
 * Papel de uma track de vídeo recebida, lido do mid da transceiver.
 *
 * As transceivers são criadas sempre na mesma ordem na oferta — tela (m0), câmera
 * (m1), áudio (m2) —, então o mid é o que identifica o papel do outro lado, onde
 * não existe o mapa de senders. Chrome entrega o mid como "0"/"1"; o prefixo "m"
 * é aceito porque outras implementações o incluem. Sem mid (ou fora do padrão) o
 * primeiro vídeo é a tela, que é o que um cliente antigo também assume.
 */
/**
 * Direções (`sendrecv`/`sendonly`/`recvonly`/`inactive`) de cada m-line de um SDP,
 * na ordem em que aparecem.
 *
 * Serve para ver o que o outro lado aceitou: `replaceTrack` só envia mídia se o
 * envelope já negociado permitir. Uma m-line aceita como `inactive` não carrega
 * nada até uma nova oferta — e é isso que o fallback da câmera precisa detectar.
 */
export function sdpDirections(sdp: string): string[] {
  return sdp
    .split(/\r?\nm=/)
    .slice(1)
    .map((section) => /a=(sendrecv|sendonly|recvonly|inactive)/.exec(section)?.[1] ?? '')
}

export function videoRoleForMid(mid: string | null | undefined): VideoRole {
  const match = /^m?(\d+)$/.exec(String(mid ?? '').trim())
  if (!match) return 'screen'
  return Number(match[1]) === 1 ? 'camera' : 'screen'
}

/**
 * Papel de uma track de áudio recebida, lido do mid da transceiver.
 *
 * A ordem fixa da oferta é tela (m0), câmera (m1), áudio do app (m2) e microfone
 * (m3). O microfone tem track e volume próprios: separá-lo é o que impede o mudo da
 * transmissão de calar a voz. Cliente antigo (só três m-lines) manda tudo em m2.
 */
export type AudioRole = 'stream' | 'mic'

export function audioRoleForMid(mid: string | null | undefined): AudioRole {
  const match = /^m?(\d+)$/.exec(String(mid ?? '').trim())
  if (!match) return 'stream'
  return Number(match[1]) === 3 ? 'mic' : 'stream'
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
 *
 * A tela fica em `maintain-resolution` e a câmera em `maintain-framerate`. Com a tela
 * em `maintain-framerate`, o Chromium pagava qualquer aperto de banda baixando a
 * imagem para 960×540 (metade de 1080p) e não subia mais: a transmissão ficava com
 * 55 fps estáveis e borrada para sempre, mesmo depois de o estimador voltar a 8 Mb/s.
 * Cada papel prioriza o que o conteúdo pede — detalhe na tela, movimento na câmera.
 */
/**
 * Teto que o navegador aceitou de fato, lido de volta depois do setParameters.
 *
 * `setParameters` pode ser aceito e o valor ser ajustado por dentro (codec, transporte),
 * ou nem voltar em `getParameters()` em alguns caminhos. Sem ler de volta o relatório
 * mostrava o que o app pediu, não o que estava valendo de verdade.
 */
function appliedMaxBitrate(sender: RTCRtpSender, requested: number): number {
  try {
    const value = Number(sender.getParameters().encodings?.[0]?.maxBitrate)
    return Number.isFinite(value) && value > 0 ? value : requested
  } catch {
    return requested
  }
}

/** O perfil escolhido nas configurações vale para a tela; a câmera mantém o dela. */
export async function tuneVideoSender(
  sender: RTCRtpSender,
  viewers: number,
  sourceHeight: number,
  role: VideoRole = 'screen',
  quality: Quality = 'auto',
) {
  // A câmera não acompanha o número de espectadores: 720p30 a 1,2 Mb/s basta para um
  // PiP e assim ela não consome a banda que a tela precisa.
  const camera = role === 'camera'
  const chosen = qualityProfile(quality)
  const profile = camera
    ? { maxBitrate: cameraProfile().maxBitrate, maxHeight: 0 }
    : viewerProfile(viewers)
  // Em Nitidez o teto de banda cai junto com o frame rate: o quadro custa menos, então
  // a mesma imagem cabe em menos bits. Nos outros perfis a banda é a de sempre.
  const maxBitrate = camera ? profile.maxBitrate : Math.round(profile.maxBitrate * chosen.bitrateScale)
  const height = Number(sourceHeight) || 0
  const scale = profile.maxHeight && height > profile.maxHeight ? height / profile.maxHeight : 1
  try {
    const params = sender.getParameters()
    params.encodings = params.encodings?.length ? params.encodings : [{}]
    params.encodings[0].maxBitrate = maxBitrate
    params.encodings[0].maxFramerate = camera ? cameraProfile().maxFramerate : chosen.fps
    // A fonte da câmera já é 720p: reduzir mais só borra o rosto.
    params.encodings[0].scaleResolutionDownBy = camera
      ? 1
      : Math.max(1, Math.min(4, Math.round(scale * 100) / 100))
    // A tela sempre protege a resolução e só a câmera cede frame rate: com
    // maintain-framerate na tela o Chromium cortava a imagem e não voltava mais,
    // então nenhum perfil de qualidade pode trocar essa política.
    params.degradationPreference = camera ? 'maintain-framerate' : 'maintain-resolution'
    await sender.setParameters(params)
    const applied = appliedMaxBitrate(sender, maxBitrate)
    recordMetric('rtc.maxBitrateKbps', Math.round(applied / 1000))
    debugLog('rtc', 'sender de vídeo ajustado', {
      role,
      viewers,
      maxBitrate,
      appliedMaxBitrate: applied,
      scale: params.encodings[0].scaleResolutionDownBy,
      sourceHeight: height,
    })
  } catch (error) {
    debugLog('rtc', 'setParameters recusado pelo navegador', describeError(error))
  }
}

/**
 * Ordena os codecs de vídeo com H.264 na frente, mantendo todos os outros na ordem
 * original atrás — reordenar é preferência, não restrição: se o outro lado só falar
 * VP8, a negociação ainda fecha nele.
 */
/** Só o campo que a ordenação usa: o tipo de codec do DOM muda entre versões. */
export type VideoCodecCapability = { mimeType: string }

export function preferHardwareCodecs<T extends VideoCodecCapability>(codecs: T[]): T[] {
  const isH264 = (codec: T) => /^video\/h264/i.test(codec.mimeType)
  const h264 = codecs.filter(isH264)
  if (!h264.length) return codecs
  return [...h264, ...codecs.filter((codec) => !isH264(codec))]
}

/**
 * Manda a codificação de vídeo para o encoder de hardware da placa.
 *
 * Sem preferência, o Chromium escolhe VP8 (libvpx), que só existe em software: 1080p60
 * de jogo com o jogo rodando na mesma máquina satura a CPU e o encoder entrega 15–20
 * fps mesmo com a rede folgada. H.264 primeiro faz o navegador usar o encoder de
 * hardware (NVENC/Quick Sync via Media Foundation), que não disputa CPU com o jogo.
 *
 * Devolve a ordem aplicada (vazia quando não deu para aplicar) para o log.
 */
export function preferHardwareEncoding(transceiver: RTCRtpTransceiver): string[] {
  try {
    const capabilities = RTCRtpSender.getCapabilities?.('video')
    if (!capabilities?.codecs?.length) return []
    const ordered = preferHardwareCodecs(capabilities.codecs as VideoCodecCapability[])
    // O tipo do DOM pede Iterable<RTCRtpCodec>; o que o getCapabilities devolve são as
    // capacidades. Em tempo de execução é exatamente o que o Chrome espera.
    transceiver.setCodecPreferences(ordered as unknown as Parameters<RTCRtpTransceiver['setCodecPreferences']>[0])
    return ordered.map((codec) => codec.mimeType)
  } catch {
    // Navegador sem setCodecPreferences: segue com a escolha padrão dele.
    return []
  }
}

// Chave de uma conexão: a mesma dupla tem uma de saída (eu transmito) e uma de
// entrada (o peer transmite). Sem a direção, as candidatas de uma cairiam na outra.
export const connKey = (dir: 'out' | 'in', id: string) => `${dir}:${id}`
export const dirOf = (key: string): 'out' | 'in' => (key.startsWith('in:') ? 'in' : 'out')
export const peerOf = (key: string) => key.slice(key.indexOf(':') + 1)
