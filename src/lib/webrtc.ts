// Peças de WebRTC que não dependem de React: teto de banda dos senders,
// configuração de ICE e ajuste dos parâmetros. Quem decide o quanto cabe em cada
// conexão é a estimativa de banda do navegador; o app só define o teto e a política.

import { debugLog, describeError, recordMetric } from './diagnostics'
import { qualityProfile, type Quality } from './settings'

// O teto é o mesmo para qualquer tamanho de sala. O corte fixo por espectador
// (2,5 Mb/s e 720p a partir de quatro pessoas) prendia quem tem upload de sobra e
// não ajudava quem não tem: a estimativa de banda de cada conexão já regula o que
// cabe.
//
// O teto é meio, não qualidade obrigatória: quem tem banda envia muito; quem não tem
// fica na estimativa de congestionamento. Medido nesta máquina: 1080p50 de texto saiu
// nítido com QP 10 a 2,5 Mb/s; ruído em movimento a 24 Mb/s ficou em QP 36 (blocos).
//
// O teto não desce mais. Baixar o teto não melhora imagem: só limita. E a
// estimativa não serve de prova para subir ou descer — na mesma máquina ela
// apareceu em 24000 kb/s com teto de 24 e em 10097 kb/s com teto de 3, ou seja, não
// é comparável com o teto de forma confiável. O antigo controlador descia o teto
// quando a estimativa caía e exigia estimativa acima do teto para devolvê-lo; o
// resultado era uma catraca: cada rede apertada prendia a qualidade pelo resto da
// sessão. Agora a única adaptação de qualidade é a resolução (ver adaptive.ts).
// O teto da tela não é uma escolha de qualidade: sai da banda que o navegador mede
// para aquela conexão (ver `screenCapKbps`). Um número fixo aqui era o gargalo — com
// 24 Mb/s o alvo parava em 24 000 enquanto o estimador marcava 32 500.
//
// `SCREEN_BOOTSTRAP_KBPS` é só o valor da oferta, antes de existir estatística. Não é
// política: na primeira amostra o teto passa a seguir a medição.
export const SCREEN_BOOTSTRAP_KBPS = 50_000

/** Folga sobre a banda medida: o encoder pode usar a estimativa inteira e um pouco
 * mais sem que o teto do app vire o gargalo. */
export const SCREEN_CAP_HEADROOM = 1.25
/** Piso do teto: abaixo disto um quadro 1080p não tem com o que ser montado. */
export const SCREEN_MIN_CAP_KBPS = 600

/**
 * Teto do sender derivado da medição, nunca de uma constante de qualidade.
 *
 * Usa a maior das duas provas disponíveis: a estimativa de banda da conexão (com
 * folga) e o dobro do alvo do encoder. O dobro do alvo existe para a estimativa poder
 * subir quando a rede abre — um teto colado na estimativa a impede de crescer, que era
 * a catraca do controlador antigo. O alvo em si continua vindo do controle de
 * congestionamento; o teto só não pode ser menor que ele.
 */
export function screenCapKbps(availableKbps: number | null, targetKbps: number | null): number {
  const available = availableKbps !== null && availableKbps > 0 ? availableKbps : 0
  const target = targetKbps !== null && targetKbps > 0 ? targetKbps : 0
  const base = Math.max(available * SCREEN_CAP_HEADROOM, target * 2)
  if (base <= 0) return SCREEN_BOOTSTRAP_KBPS
  return Math.max(SCREEN_MIN_CAP_KBPS, Math.round(base))
}

export function viewerProfile(_viewers: number): { maxBitrate: number; maxHeight: number } {
  return { maxBitrate: SCREEN_BOOTSTRAP_KBPS * 1000, maxHeight: 0 }
}

/** Papel de uma track de vídeo publicada: a tela (principal) ou a câmera (PiP). */
export type VideoRole = 'screen' | 'camera'

/**
 * Perfil da câmera: fixo e independente do número de espectadores.
 *
 * A câmera é um PiP pequeno: 720p30 a 1,2 Mb/s já entrega imagem melhor do que o
 * tamanho em que ela aparece. Um teto próprio também impede que ela dispute banda
 * com a tela — dois encoders por espectador custam upload e CPU.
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
 *
 * `capKbps` é o teto medido da conexão (ver `screenCapKbps`). Vai no mesmo
 * `setParameters` do perfil de propósito: uma oferta nova criava o sender com o valor
 * de partida e o teto medido só voltava no ciclo seguinte do controlador, até 500 ms
 * depois — tempo em que a conexão apertada já podia tentar 50 Mb/s.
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
  capKbps: number | null = null,
) {
  // A câmera não acompanha o número de espectadores: 720p30 a 1,2 Mb/s basta para um
  // PiP e assim ela não consome a banda que a tela precisa.
  const camera = role === 'camera'
  const chosen = qualityProfile(quality)
  const profile = camera
    ? { maxBitrate: cameraProfile().maxBitrate, maxHeight: 0 }
    : viewerProfile(viewers)
  // O perfil de qualidade escolhe o frame rate e a dica de conteúdo, não um corte
  // fixo de banda: o teto é o mesmo e a estimativa de banda decide o quanto usar.
  const maxBitrate =
    !camera && capKbps !== null && capKbps > 0
      ? Math.max(SCREEN_MIN_CAP_KBPS, Math.round(capKbps)) * 1000
      : profile.maxBitrate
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
    // A tela fica em maintain-resolution para o encoder não trocar a resolução
    // sozinho. A única escala da tela é a do controlador adaptativo (H.264 de
    // hardware comprimido), que volta para 1 quando a fonte fica leve. Com
    // maintain-framerate o Chromium cortava a imagem e não voltava mais.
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
 * Ajusta só o teto de banda da tela, sem tocar em frame rate nem em resolução.
 *
 * O controlador chama isto com o valor de `screenCapKbps`. Separado de
 * `tuneVideoSender` de propósito: aquele também grava o frame rate do perfil e
 * desfaria o teto de fps que o controlador cedeu por CPU.
 */
export async function setSenderCap(sender: RTCRtpSender, maxBitrateKbps: number) {
  try {
    const params = sender.getParameters()
    params.encodings = params.encodings?.length ? params.encodings : [{}]
    const valor = Math.max(SCREEN_MIN_CAP_KBPS, Math.round(maxBitrateKbps)) * 1000
    if (params.encodings[0].maxBitrate === valor) return
    params.encodings[0].maxBitrate = valor
    await sender.setParameters(params)
    const applied = appliedMaxBitrate(sender, valor)
    recordMetric('rtc.maxBitrateKbps', Math.round(applied / 1000))
    debugLog('rtc', 'teto pela banda medida', { kbps: Math.round(valor / 1000) })
  } catch (error) {
    debugLog('rtc', 'setParameters de teto recusado', describeError(error))
  }
}

/**
 * Ajusta só o frame rate da tela, sem tocar no teto de banda nem no encoder.
 *
 * O controlador adaptativo usa isto quando o QP confirma pixelização: com menos
 * quadros por segundo, o mesmo alvo de bits rende mais detalhe por quadro. É uma
 * redução temporária — `planAdaptive` devolve o frame rate quando a imagem melhora.
 */
export async function setSenderFramerate(sender: RTCRtpSender, maxFramerate: number) {
  try {
    const params = sender.getParameters()
    params.encodings = params.encodings?.length ? params.encodings : [{}]
    if (params.encodings[0].maxFramerate === maxFramerate) return
    params.encodings[0].maxFramerate = maxFramerate
    await sender.setParameters(params)
    recordMetric('rtc.adaptiveFps', maxFramerate)
    debugLog('rtc', 'frame rate adaptado', { maxFramerate })
  } catch (error) {
    debugLog('rtc', 'setParameters de frame rate recusado', describeError(error))
  }
}

/**
 * Fator de escala que resulta em largura E altura pares.
 *
 * O encoder de hardware do Windows recusa dimensão ímpar e cai para OpenH264 em
 * software. Metade de 1366×768 é 683×384: largura ímpar. No teste real isto criou um
 * vaivém — o controlador reduzia para 683×384, o encoder virava software, o guarda
 * devolvia 1366×768 e a compressão reduzia de novo. Um fator logo abaixo de 2 gera
 * 684×384 e mantém o encoder de hardware (medido no mesmo PC).
 */
export function evenScaleFactor(width: number, height: number, target = 2): number {
  if (!(width > 0) || !(height > 0)) return target
  const scaledEven = (factor: number) => {
    const w = Math.round(width / factor)
    const h = Math.round(height / factor)
    return w > 0 && h > 0 && w % 2 === 0 && h % 2 === 0
  }
  if (scaledEven(target)) return target
  // Meio por mil é o passo que separou 683 de 684 no teste real; 20 passos cobrem
  // qualquer largura ímpar comum sem sair da metade.
  for (let step = 1; step <= 20; step += 1) {
    const below = Math.round((target - step * 0.001) * 1000) / 1000
    if (below >= 1 && scaledEven(below)) return below
    const above = Math.round((target + step * 0.001) * 1000) / 1000
    if (scaledEven(above)) return above
  }
  return target
}

/**
 * Ajusta só a escala de resolução da tela, sem tocar no teto nem no frame rate:
 * é reversível e voltar para 1 restaura a resolução original. O fator é corrigido
 * para gerar dimensões pares (ver `evenScaleFactor`).
 */
export async function setSenderScale(sender: RTCRtpSender, scaleResolutionDownBy: number) {
  try {
    const settings = sender.track?.getSettings()
    const factor = evenScaleFactor(
      Number(settings?.width ?? 0),
      Number(settings?.height ?? 0),
      scaleResolutionDownBy,
    )
    const params = sender.getParameters()
    params.encodings = params.encodings?.length ? params.encodings : [{}]
    if (params.encodings[0].scaleResolutionDownBy === factor) return
    params.encodings[0].scaleResolutionDownBy = factor
    await sender.setParameters(params)
    recordMetric('rtc.adaptiveScale', factor)
    debugLog('rtc', 'resolução adaptada', {
      scale: factor,
      fonte: settings?.width && settings?.height ? `${settings.width}×${settings.height}` : null,
    })
  } catch (error) {
    debugLog('rtc', 'setParameters de resolução recusado', describeError(error))
  }
}

/**
 * O vídeo da resposta é H.264? É lido do SDP remoto, antes de o ICE começar a
 * mandar mídia, para o arranque já nascer numa resolução que o level 3.1 sustenta.
 * H.265 tem `rtpmap` próprio e não é tocado.
 */
export function answerVideoIsH264(sdp: string): boolean {
  return answerVideoCodec(sdp) === 'H264'
}

export function answerVideoIsH265(sdp: string): boolean {
  return answerVideoCodec(sdp) === 'H265'
}

/**
 * Codec de vídeo realmente aceito na resposta, pelo primeiro payload da m-line.
 * A resposta pode listar H.264 como fallback depois do codec escolhido; olhar o
 * fmtp inteiro fazia o HEVC com fallback H.264 ser escalado como H.264.
 */
export function answerVideoCodec(sdp: string): string {
  const video = sdp.split(/\r?\nm=/).find((section) => section.startsWith('video'))
  if (!video) return ''
  const firstPayload = /^video\s+\d+\s+\S+\s+(\S+)/.exec(video)?.[1]
  if (!firstPayload) return ''
  const rtpmap = new RegExp(`a=rtpmap:${firstPayload} (H26[45])/90000`, 'i').exec(video)?.[1]
  return rtpmap ? rtpmap.toUpperCase() : ''
}

/**
 * Nível 4.2 do H.264: 720p60 cabe no limite de macroblocos (3600 × 60 =
 * 216000/s), enquanto o 3.1 que o Chromium negociava só comporta ~30 fps. Era
 * essa a causa estrutural do 720p a 36–47 fps e QP 35, não a banda.
 */
const H264_LEVEL_42 = '2a'

/**
 * Sobe o `profile-level-id` do H.264 para o nível 4.2 e não mexe em mais nada no SDP.
 *
 * O nível é a única parte da negociação que mudou o resultado medido: o H.265 de
 * hardware e o H.264 continuam como o navegador os descreve. As dicas
 * `x-google-start-bitrate` saíram porque o teste com relay mostrou que o alvo do
 * encoder não sobe por elas: cada conexão nova começa em 1–3 Mb/s do mesmo jeito.
 */
export function withH264Level42(sdp: string): string {
  return sdp.replace(
    /(a=fmtp:(\d+) ([^\r\n]*(?:profile-level-id|profile-id)=[^\r\n]*))/g,
    (linha, _full, payload: string, params: string) => {
      if (!/profile-level-id=[0-9a-f]{6}/i.test(params)) return linha
      const next = params.replace(
        /profile-level-id=([0-9a-f]{4})[0-9a-f]{2}/i,
        `profile-level-id=$1${H264_LEVEL_42}`,
      )
      return `a=fmtp:${payload} ${next}`
    },
  )
}

/**
 * Ordena os codecs de vídeo com H.265 na frente, H.264 logo atrás e o resto na
 * ordem original. Reordenar é preferência, não restrição: se o outro lado não falar
 * H.265, a negociação fecha em H.264 (ou no próximo comum).
 *
 * H.265 usa o encoder HEVC de hardware (Media Foundation/NVENC) e entrega mais fps e
 * detalhe no mesmo teto: no teste de tela pesada, o H.264 de hardware ficou em ~26 fps
 * e QP 35, enquanto o HEVC manteve 60 fps, ~10 Mb/s e o receptor sem congelar. H.264
 * continua na lista como fallback para quem não tem HEVC.
 */
/** Só o campo que a ordenação usa: o tipo de codec do DOM muda entre versões. */
export type VideoCodecCapability = { mimeType: string }

export function preferHardwareCodecs<T extends VideoCodecCapability>(codecs: T[]): T[] {
  const isH265 = (codec: T) => /^video\/h265/i.test(codec.mimeType)
  const isH264 = (codec: T) => /^video\/h264/i.test(codec.mimeType)
  const h265 = codecs.filter(isH265)
  const h264 = codecs.filter(isH264)
  if (!h265.length && !h264.length) return codecs
  return [...h265, ...h264, ...codecs.filter((codec) => !isH265(codec) && !isH264(codec))]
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

/**
 * Quantas vezes uma conexão nova pode ser refeita quando o sender da tela fica sem
 * quadros. Medido no teste real: depois de fechar uma conexão e abrir outra na mesma
 * track, o encoder de hardware (HEVC via Media Foundation) às vezes não inicia — a
 * conexão fica `connected`, a track `live` e o encoding `active`, mas `framesEncoded`
 * não sobe e `encoderImplementation` fica vazio, sem nenhum erro. Reanexar a track,
 * desligar e religar (`enabled`) e reanexar uma cópia não resolve; só uma conexão
 * nova. Duas tentativas cobrem a corrida sem entrar em laço com uma captura parada.
 */
export const SCREEN_RECOVERY_TRIES = 2

/**
 * O que fazer com o sender da tela a partir da contagem de quadros do encoder.
 *
 * `depois > antes` é a única prova de que a imagem está saindo: a conexão pode estar
 * `connected` e a track `live` com o encoder parado, que é justamente o estado que
 * deixa a tela preta para quem assiste depois de um refazer de conexão.
 */
export function planSenderRecovery(
  antes: number | null,
  depois: number | null,
  tentativas: number,
): 'ok' | 'refazer' | 'desistir' {
  if (antes === null || depois === null) return 'ok'
  if (depois > antes) return 'ok'
  return tentativas < SCREEN_RECOVERY_TRIES ? 'refazer' : 'desistir'
}

// Chave de uma conexão: a mesma dupla tem uma de saída (eu transmito) e uma de
// entrada (o peer transmite). Sem a direção, as candidatas de uma cairiam na outra.
export const connKey = (dir: 'out' | 'in', id: string) => `${dir}:${id}`
export const dirOf = (key: string): 'out' | 'in' => (key.startsWith('in:') ? 'in' : 'out')
export const peerOf = (key: string) => key.slice(key.indexOf(':') + 1)
