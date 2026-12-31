import { describe, expect, it } from 'bun:test'
import { readMetrics } from '../src/lib/diagnostics'
import {
  answerVideoIsH264,
  answerVideoIsH265,
  audioRoleForMid,
  cameraProfile,
  connKey,
  dirOf,
  evenScaleFactor,
  initialScreenCapState,
  peerOf,
  preferHardwareCodecs,
  planScreenCap,
  planSenderRecovery,
  preferHardwareEncoding,
  rtcConfig,
  SCREEN_RECOVERY_TRIES,
  sdpDirections,
  type ScreenCapState,
  sourceBitrateCap,
  setSenderFramerate,
  setSenderScale,
  tuneVideoReceiver,
  tuneVideoSender,
  videoRoleForMid,
  viewerProfile,
  withH264Level42,
  type VideoCodecCapability,
} from '../src/lib/webrtc'

type SendParams = {
  encodings: { maxBitrate?: number; maxFramerate?: number; scaleResolutionDownBy?: number }[]
  degradationPreference?: string
}

function fakeSender() {
  const calls: SendParams[] = []
  const sender = {
    getParameters: () => ({ encodings: [{}] }) as unknown as RTCRtpSendParameters,
    setParameters: async (params: RTCRtpSendParameters) => {
      calls.push(params as unknown as SendParams)
    },
  } as unknown as RTCRtpSender
  return { sender, calls }
}

describe('viewerProfile', () => {
  it('usa teto fixo por número de espectadores, como antes', () => {
    expect(viewerProfile(0)).toEqual({ maxBitrate: 8_000_000, maxHeight: 0 })
    expect(viewerProfile(1)).toEqual({ maxBitrate: 8_000_000, maxHeight: 0 })
    expect(viewerProfile(2)).toEqual({ maxBitrate: 6_000_000, maxHeight: 0 })
    expect(viewerProfile(3)).toEqual({ maxBitrate: 4_000_000, maxHeight: 0 })
    expect(viewerProfile(4)).toEqual({ maxBitrate: 2_500_000, maxHeight: 0 })
    expect(viewerProfile(10)).toEqual({ maxBitrate: 2_500_000, maxHeight: 0 })
  })

  it('o perfil 120 fps dobra o teto fixo', () => {
    expect(viewerProfile(1, 'fluid')).toEqual({ maxBitrate: 16_000_000, maxHeight: 0 })
    expect(viewerProfile(4, 'fluid')).toEqual({ maxBitrate: 5_000_000, maxHeight: 0 })
  })
})

describe('teto com folga de banda', () => {
  const folga = { availableKbps: 8_500, rttMs: 12, lossPct: 0 }

  function run(start: ScreenCapState, from: number, seconds: number, patch: Partial<Parameters<typeof planScreenCap>[0]> = {}) {
    let current = start
    for (let at = from; at <= from + seconds * 1000; at += 1_000) {
      current = planScreenCap({ at, ...folga, ...patch }, current)
    }
    return current
  }

  it('sobe para 6 Mb/s com três ou quatro espectadores, só no automático', () => {
    expect(viewerProfile(1, 'auto', true).maxBitrate).toBe(8_000_000)
    expect(viewerProfile(2, 'auto', true).maxBitrate).toBe(6_000_000)
    expect(viewerProfile(3, 'auto', true).maxBitrate).toBe(6_000_000)
    expect(viewerProfile(4, 'auto', true).maxBitrate).toBe(6_000_000)
    expect(viewerProfile(5, 'auto', true).maxBitrate).toBe(2_500_000)
    expect(viewerProfile(3, 'fluid', true).maxBitrate).toBe(8_000_000)
  })

  it('só sobe depois de cinco segundos de folga com a rede limpa', () => {
    expect(run(initialScreenCapState(), 0, 4).raised).toBe(false)
    expect(run(initialScreenCapState(), 0, 5).raised).toBe(true)
    expect(run(initialScreenCapState(), 0, 20, { availableKbps: 6_500 }).raised).toBe(false)
    expect(run(initialScreenCapState(), 0, 20, { availableKbps: null }).raised).toBe(false)
    expect(run(initialScreenCapState(), 0, 20, { lossPct: 2 }).raised).toBe(false)
    expect(run(initialScreenCapState(), 0, 20, { rttMs: 200 }).raised).toBe(false)
  })

  it('desce quando a banda cai e espera antes de subir de novo', () => {
    const raised: ScreenCapState = { raised: true, changeSince: null, loweredAt: null }
    expect(run(raised, 0, 1, { availableKbps: 4_000 }).raised).toBe(true)
    expect(run(raised, 0, 20, { availableKbps: 5_500 }).raised).toBe(true)
    const lowered = run(raised, 0, 2, { availableKbps: 4_000 })
    expect(lowered).toEqual({ raised: false, changeSince: null, loweredAt: 2_000 })
    expect(run(lowered, 3_000, 28).raised).toBe(false)
    expect(run(lowered, 3_000, 40).raised).toBe(true)
  })

  it('aplica o teto maior no envio', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 3, 1080, 'screen', 'auto', {}, { raisedCap: true })
    expect(calls[0].encodings[0].maxBitrate).toBe(6_000_000)
  })
})

describe('tuneVideoSender', () => {
  it('aplica degradationPreference no topo dos parâmetros', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 1440)
    expect(calls[0].degradationPreference).toBe('maintain-framerate')
    expect(calls[0].encodings[0].maxBitrate).toBe(8_000_000)
    expect(calls[0].encodings[0].maxFramerate).toBe(60)
    expect(calls[0].encodings[0].scaleResolutionDownBy).toBe(1)
  })

  it('a tela e a câmera protegem o frame rate', async () => {
    const screen = fakeSender()
    await tuneVideoSender(screen.sender, 1, 1080, 'screen')
    expect(screen.calls[0].degradationPreference).toBe('maintain-framerate')

    const camera = fakeSender()
    await tuneVideoSender(camera.sender, 1, 720, 'camera')
    expect(camera.calls[0].degradationPreference).toBe('maintain-framerate')
  })

  it('mantém a resolução com dois espectadores', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 2, 1440)
    expect(calls[0].encodings[0].maxBitrate).toBe(6_000_000)
    expect(calls[0].encodings[0].scaleResolutionDownBy).toBe(1)
  })

  it('nunca amplia a imagem (scale mínimo 1)', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 4, 480)
    expect(calls[0].encodings[0].scaleResolutionDownBy).toBe(1)
  })

  it('registra o teto devolvido por getParameters depois do ajuste', async () => {
    let applied: number | undefined
    const sender = {
      getParameters: () => ({ encodings: [{ maxBitrate: applied }] }) as unknown as RTCRtpSendParameters,
      setParameters: async (params: RTCRtpSendParameters) => {
        applied = params.encodings[0].maxBitrate
      },
    } as unknown as RTCRtpSender
    await tuneVideoSender(sender, 1, 1080)
    expect(applied).toBe(8_000_000)
    expect(readMetrics()['rtc.maxBitrateKbps']?.value).toBe(8_000)
  })

  it('setParameters recusado não derruba a transmissão', async () => {
    const sender = {
      getParameters: () => ({ encodings: [{}] }),
      setParameters: async () => {
        throw new Error('recusado')
      },
    } as unknown as RTCRtpSender
    await expect(tuneVideoSender(sender, 1, 1080, 'screen', 'fluid', { width: 1366, fps: 100 })).resolves.toBeUndefined()
  })
})

describe('tuneVideoSender com o adaptativo ativo', () => {
  function statefulSender() {
    let current: SendParams = { encodings: [{}] }
    const calls: SendParams[] = []
    const sender = {
      getParameters: () => structuredClone(current) as unknown as RTCRtpSendParameters,
      setParameters: async (params: RTCRtpSendParameters) => {
        current = structuredClone(params) as unknown as SendParams
        calls.push(current)
      },
    } as unknown as RTCRtpSender
    return { sender, calls }
  }

  it('mantém a resolução reduzida ao mudar o fps, em uma única chamada', async () => {
    const { sender, calls } = statefulSender()
    const adaptive = { scale: 2, fpsCap: 120 }
    await tuneVideoSender(sender, 1, 1080, 'screen', 'fluid', { width: 1920, fps: 90 }, adaptive)
    await tuneVideoSender(sender, 1, 1080, 'screen', 'fluid', { width: 1920, fps: 100 }, adaptive)
    expect(calls.map((call) => call.encodings[0].scaleResolutionDownBy)).toEqual([2, 2])
    expect(calls.map((call) => call.encodings[0].maxFramerate)).toEqual([90, 100])
  })

  it('usa a mesma escala par de setSenderScale em 1366×768', async () => {
    const { sender, calls } = statefulSender()
    await tuneVideoSender(sender, 1, 768, 'screen', 'fluid', { width: 1366, fps: 100 }, { scale: 2 })
    expect(calls[0].encodings[0].scaleResolutionDownBy).toBe(evenScaleFactor(1366, 768, 2))
  })

  it('respeita o limite de fps do adaptativo sem passar do fps da fonte', async () => {
    const { sender, calls } = statefulSender()
    await tuneVideoSender(sender, 1, 1080, 'screen', 'fluid', { width: 1920, fps: 100 }, { fpsCap: 80 })
    await tuneVideoSender(sender, 1, 1080, 'screen', 'fluid', { width: 1920, fps: 60 }, { fpsCap: 80 })
    expect(calls.map((call) => call.encodings[0].maxFramerate)).toEqual([80, 60])
  })

  it('mantém a resolução só quando pedido e nunca na câmera', async () => {
    const { sender, calls } = statefulSender()
    const source = { width: 1920, fps: 100 }
    await tuneVideoSender(sender, 1, 1080, 'screen', 'fluid', source, { keepResolution: true })
    await tuneVideoSender(sender, 1, 1080, 'screen', 'fluid', source, { keepResolution: false })
    await tuneVideoSender(sender, 1, 720, 'camera', 'fluid', {}, { keepResolution: true })
    expect(calls.map((call) => call.degradationPreference)).toEqual([
      'maintain-resolution',
      'maintain-framerate',
      'maintain-framerate',
    ])
  })

  it('não chama setParameters quando nada mudou', async () => {
    const { sender, calls } = statefulSender()
    for (let i = 0; i < 3; i += 1) {
      await tuneVideoSender(sender, 1, 1080, 'screen', 'fluid', { width: 1920, fps: 100 }, { scale: 2 })
    }
    expect(calls).toHaveLength(1)
  })
})

describe('setSenderFramerate', () => {
  it('muda só o frame rate, sem tocar no teto', async () => {
    const { sender, calls } = fakeSender()
    await setSenderFramerate(sender, 40)
    expect(calls[0].encodings[0].maxFramerate).toBe(40)
    expect(calls[0].encodings[0].maxBitrate).toBeUndefined()
  })

  it('não chama setParameters quando o valor já é o atual', async () => {
    let calls = 0
    const sender = {
      getParameters: () => ({ encodings: [{ maxFramerate: 40 }] }) as unknown as RTCRtpSendParameters,
      setParameters: async () => {
        calls += 1
      },
    } as unknown as RTCRtpSender
    await setSenderFramerate(sender, 40)
    expect(calls).toBe(0)
  })

  it('recusa não derruba a transmissão', async () => {
    const sender = {
      getParameters: () => ({ encodings: [{}] }),
      setParameters: async () => {
        throw new Error('recusado')
      },
    } as unknown as RTCRtpSender
    await expect(setSenderFramerate(sender, 40)).resolves.toBeUndefined()
  })
})

describe('tuneVideoSender com perfil de qualidade', () => {
  it('Nitidez mantém 60 fps e o teto fixo', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 1080, 'screen', 'sharp')
    expect(calls[0].encodings[0].maxFramerate).toBe(60)
    expect(calls[0].encodings[0].maxBitrate).toBe(8_000_000)
    expect(calls[0].degradationPreference).toBe('maintain-framerate')
  })

  it('a câmera não muda com o perfil da tela', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 720, 'camera', 'sharp')
    expect(calls[0].encodings[0].maxFramerate).toBe(30)
    expect(calls[0].encodings[0].maxBitrate).toBe(1_200_000)
  })

  it('120 fps envia a 120 fps com teto fixo maior', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 1080, 'screen', 'fluid')
    expect(calls[0].encodings[0].maxFramerate).toBe(120)
    expect(calls[0].encodings[0].maxBitrate).toBe(16_000_000)
    expect(calls[0].degradationPreference).toBe('maintain-framerate')
  })

  it('a câmera continua em 30 fps com o perfil de 120 fps', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 720, 'camera', 'fluid')
    expect(calls[0].encodings[0].maxFramerate).toBe(30)
    expect(calls[0].encodings[0].maxBitrate).toBe(1_200_000)
  })

  it('usa o fps real da fonte como teto de envio no perfil de 120 fps', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 1080, 'screen', 'fluid', { width: 1920, fps: 100 })
    expect(calls[0].encodings[0].maxFramerate).toBe(100)
    expect(calls[0].encodings[0].maxBitrate).toBe(16_000_000)
  })

  it('limita o teto de bitrate pelo custo de pixel no perfil de 120 fps', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 768, 'screen', 'fluid', { width: 1366, fps: 100 })
    expect(calls[0].encodings[0].maxFramerate).toBe(100)
    expect(calls[0].encodings[0].maxBitrate).toBe(8_400_000)
  })

  it('não sobe o teto de bitrate acima do teto fixo por espectadores', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 4, 1080, 'screen', 'fluid', { width: 1920, fps: 120 })
    expect(calls[0].encodings[0].maxBitrate).toBe(5_000_000)
    expect(calls[0].encodings[0].maxFramerate).toBe(120)
  })

  it('não muda o teto nem o fps dos perfis de 60 fps com os dados da fonte', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 768, 'screen', 'sharp', { width: 1366, fps: 60 })
    expect(calls[0].encodings[0].maxFramerate).toBe(60)
    expect(calls[0].encodings[0].maxBitrate).toBe(8_000_000)
  })
})

describe('sourceBitrateCap', () => {
  it('calcula 0,08 bit por pixel e arredonda para 100 kb/s', () => {
    expect(sourceBitrateCap(1920, 1080, 100)).toBe(16_600_000)
    expect(sourceBitrateCap(1366, 768, 100)).toBe(8_400_000)
    expect(sourceBitrateCap(1920, 1080, 60)).toBe(10_000_000)
  })

  it('sem dimensões ou fps devolve null', () => {
    expect(sourceBitrateCap(0, 1080, 100)).toBeNull()
    expect(sourceBitrateCap(1920, 0, 100)).toBeNull()
    expect(sourceBitrateCap(1920, 1080, 0)).toBeNull()
  })
})

describe('cameraProfile', () => {
  it('é fixo, independente de espectadores', () => {
    expect(cameraProfile()).toEqual({ maxBitrate: 1_200_000, maxFramerate: 30 })
  })
})

describe('tuneVideoSender da câmera', () => {
  it('usa o perfil próprio e não reduz a resolução', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 720, 'camera')
    expect(calls[0].encodings[0].maxBitrate).toBe(1_200_000)
    expect(calls[0].encodings[0].maxFramerate).toBe(30)
    expect(calls[0].encodings[0].scaleResolutionDownBy).toBe(1)
  })

  it('continua barata com a sala cheia', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 4, 1080, 'camera')
    expect(calls[0].encodings[0].maxBitrate).toBe(1_200_000)
    expect(calls[0].encodings[0].scaleResolutionDownBy).toBe(1)
  })
})

describe('sdpDirections', () => {
  it('lê a direção de cada m-line na ordem da oferta', () => {
    const sdp = [
      'v=0',
      'm=video 9 UDP/TLS/RTP/SAVPF 96',
      'a=mid:0',
      'a=recvonly',
      'm=video 9 UDP/TLS/RTP/SAVPF 96',
      'a=mid:1',
      'a=inactive',
      'm=audio 9 UDP/TLS/RTP/SAVPF 111',
      'a=mid:2',
      'a=recvonly',
    ].join('\r\n')
    expect(sdpDirections(sdp)).toEqual(['recvonly', 'inactive', 'recvonly'])
  })

  it('sem m-lines devolve vazio', () => {
    expect(sdpDirections('v=0')).toEqual([])
  })
})

describe('videoRoleForMid', () => {
  it('m0 é a tela e m1 a câmera, com ou sem prefixo', () => {
    expect(videoRoleForMid('0')).toBe('screen')
    expect(videoRoleForMid('1')).toBe('camera')
    expect(videoRoleForMid('m0')).toBe('screen')
    expect(videoRoleForMid('m1')).toBe('camera')
  })

  it('sem mid cai na tela, que é o que um cliente antigo também assume', () => {
    expect(videoRoleForMid(null)).toBe('screen')
    expect(videoRoleForMid(undefined)).toBe('screen')
    expect(videoRoleForMid('')).toBe('screen')
  })
})

describe('audioRoleForMid', () => {
  it('m3 é o microfone e m2 o áudio da transmissão', () => {
    expect(audioRoleForMid('2')).toBe('stream')
    expect(audioRoleForMid('3')).toBe('mic')
    expect(audioRoleForMid('m3')).toBe('mic')
  })

  it('cliente antigo (só m2) cai no áudio da transmissão', () => {
    expect(audioRoleForMid(null)).toBe('stream')
    expect(audioRoleForMid('')).toBe('stream')
  })
})

describe('answerVideoIsH264', () => {
  it('reconhece H.264 na resposta e ignora H.265', () => {
    const h264 =
      'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\n' +
      'a=rtpmap:102 H264/90000\r\na=fmtp:102 packetization-mode=1;profile-level-id=42001f'
    const h265 =
      'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 49\r\n' +
      'a=rtpmap:49 H265/90000\r\na=fmtp:49 level-id=123;profile-id=1'
    const h265WithH264Fallback =
      'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 49 102 103\r\n' +
      'a=rtpmap:49 H265/90000\r\na=rtpmap:102 H264/90000\r\na=fmtp:49 level-id=123;profile-id=1'
    expect(answerVideoIsH264(h264)).toBe(true)
    expect(answerVideoIsH264(h265)).toBe(false)
    expect(answerVideoIsH264(h265WithH264Fallback)).toBe(false)
    expect(answerVideoIsH264('v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111')).toBe(false)
    expect(answerVideoIsH265(h265)).toBe(true)
    expect(answerVideoIsH265(h265WithH264Fallback)).toBe(true)
    expect(answerVideoIsH265(h264)).toBe(false)
  })
})

describe('setSenderScale', () => {
  it('muda só a escala, sem tocar em teto nem frame rate', async () => {
    const { sender, calls } = fakeSender()
    await setSenderScale(sender, 2)
    expect(calls[0].encodings[0].scaleResolutionDownBy).toBe(2)
    expect(calls[0].encodings[0].maxBitrate).toBeUndefined()
    expect(calls[0].encodings[0].maxFramerate).toBeUndefined()
  })

  it('não chama setParameters quando a escala já é a atual', async () => {
    const calls: SendParams[] = []
    const sender = {
      getParameters: () => ({ encodings: [{ scaleResolutionDownBy: 2 }] }) as unknown as RTCRtpSendParameters,
      setParameters: async (params: RTCRtpSendParameters) => {
        calls.push(params as unknown as SendParams)
      },
    } as unknown as RTCRtpSender
    await setSenderScale(sender, 2)
    expect(calls.length).toBe(0)
  })
})

describe('evenScaleFactor', () => {
  it('mantém 2 quando a metade já dá dimensões pares', () => {
    expect(evenScaleFactor(1920, 1080)).toBe(2)
    expect(evenScaleFactor(1280, 720)).toBe(2)
    expect(evenScaleFactor(960, 540)).toBe(2)
  })

  it('evita a metade ímpar que derruba o encoder de hardware', () => {
    expect(evenScaleFactor(1366, 768)).toBe(1.998)
  })

  it('sem dimensões usa o fator pedido', () => {
    expect(evenScaleFactor(0, 0)).toBe(2)
  })
})

describe('setSenderScale', () => {
  it('corrige o fator para a metade ficar par', async () => {
    const calls: SendParams[] = []
    const sender = {
      track: { getSettings: () => ({ width: 1366, height: 768 }) },
      getParameters: () => ({ encodings: [{}] }) as unknown as RTCRtpSendParameters,
      setParameters: async (params: RTCRtpSendParameters) => {
        calls.push(params as unknown as SendParams)
      },
    } as unknown as RTCRtpSender
    await setSenderScale(sender, 2)
    expect(calls[0].encodings[0].scaleResolutionDownBy).toBe(1.998)
  })
})

describe('withH264Level42', () => {
  it('sobe o nível do H.264, preserva o resto e não põe dica de bitrate', () => {
    const sdp =
      'a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f\r\n' +
      'a=fmtp:49 level-id=123;profile-id=1;tier-flag=0;tx-mode=SRST'
    const out = withH264Level42(sdp)
    expect(out).toContain('profile-level-id=42002a')
    expect(out).toContain('packetization-mode=1')
    expect(out).toContain('tx-mode=SRST')
    expect(out).not.toContain('x-google')
  })
})

describe('preferHardwareEncoding', () => {
  const codecs = [
    { mimeType: 'video/VP8' },
    { mimeType: 'video/rtx' },
    { mimeType: 'video/H264' },
    { mimeType: 'video/H265' },
    { mimeType: 'video/VP9' },
  ] as VideoCodecCapability[]

  it('põe H.264 na frente da tela para evitar o H.265 do Media Foundation', () => {
    expect(preferHardwareCodecs(codecs).map((codec) => codec.mimeType)).toEqual([
      'video/H264',
      'video/H265',
      'video/VP8',
      'video/rtx',
      'video/VP9',
    ])
  })

  it('mantém H.265 na frente da câmera', () => {
    expect(preferHardwareCodecs(codecs, 'camera').map((codec) => codec.mimeType)).toEqual([
      'video/H265',
      'video/H264',
      'video/VP8',
      'video/rtx',
      'video/VP9',
    ])
  })

  it('sem H.264/H.265 devolve a lista como veio', () => {
    const without = [codecs[0], codecs[4]]
    expect(preferHardwareCodecs(without)).toBe(without)
  })

  it('sem H.264 mas com H.265 ainda põe H.265 na frente', () => {
    const onlyHevc = [codecs[0], codecs[3]]
    expect(preferHardwareCodecs(onlyHevc).map((codec) => codec.mimeType)).toEqual([
      'video/H265',
      'video/VP8',
    ])
  })

  it('aplica a ordem na transceiver antes da oferta', () => {
    const applied: VideoCodecCapability[][] = []
    const globals = globalThis as unknown as { RTCRtpSender?: unknown }
    const original = globals.RTCRtpSender
    globals.RTCRtpSender = { getCapabilities: () => ({ codecs }) }
    try {
      const transceiver = {
        setCodecPreferences: (list: VideoCodecCapability[]) => applied.push(list),
      } as unknown as RTCRtpTransceiver
      const order = preferHardwareEncoding(transceiver, 'screen')
      expect(order[0]).toBe('video/H264')
      expect(applied[0][0].mimeType).toBe('video/H264')
    } finally {
      globals.RTCRtpSender = original
    }
  })

  it('transceiver sem setCodecPreferences não derruba a transmissão', () => {
    const globals = globalThis as unknown as { RTCRtpSender?: unknown }
    const original = globals.RTCRtpSender
    globals.RTCRtpSender = { getCapabilities: () => ({ codecs }) }
    try {
      const transceiver = {
        setCodecPreferences: () => {
          throw new Error('recusado')
        },
      } as unknown as RTCRtpTransceiver
      expect(preferHardwareEncoding(transceiver, 'screen')).toEqual([])
    } finally {
      globals.RTCRtpSender = original
    }
  })
})

describe('rtcConfig', () => {
  it('sempre traz STUN e não vaza TURN sem configuração', () => {
    const config = rtcConfig({})
    expect(config.iceServers?.length).toBe(1)
    expect(config.bundlePolicy).toBe('max-bundle')
  })

  it('adiciona TURN quando as variáveis existem', () => {
    const config = rtcConfig({ VITE_TURN_URL: 'turn:exemplo:3478', VITE_TURN_USER: 'u', VITE_TURN_CREDENTIAL: 'p' })
    expect(config.iceServers?.length).toBe(2)
    expect(config.iceServers?.[1]).toMatchObject({ urls: 'turn:exemplo:3478', username: 'u' })
  })
})

describe('planSenderRecovery', () => {
  it('aceita o sender que está produzindo quadros', () => {
    expect(planSenderRecovery(10, 11, 0)).toBe('ok')
    expect(planSenderRecovery(0, 3, 0)).toBe('ok')
  })

  it('refaz a conexão quando o encoder não produziu nenhum quadro', () => {
    expect(planSenderRecovery(0, 0, 0)).toBe('refazer')
    expect(planSenderRecovery(8, 8, 1)).toBe('refazer')
  })

  it('desiste depois das tentativas: captura parada só cairia em laço', () => {
    expect(planSenderRecovery(0, 0, SCREEN_RECOVERY_TRIES)).toBe('desistir')
  })

  it('sem leitura de stats não mexe na conexão', () => {
    expect(planSenderRecovery(null, 5, 0)).toBe('ok')
    expect(planSenderRecovery(5, null, 0)).toBe('ok')
  })
})

describe('tuneVideoReceiver', () => {
  it('ajusta o alvo do buffer de jitter quando o navegador suporta', () => {
    const receiver = { jitterBufferTarget: 200 } as unknown as RTCRtpReceiver
    tuneVideoReceiver(receiver)
    expect((receiver as unknown as { jitterBufferTarget: number }).jitterBufferTarget).toBe(100)
  })

  it('não falha quando o navegador não tem jitterBufferTarget', () => {
    expect(() => tuneVideoReceiver({} as RTCRtpReceiver)).not.toThrow()
  })
})

describe('chaves de conexão', () => {
  it('separa saída e entrada da mesma dupla', () => {
    expect(connKey('out', 'p1')).toBe('out:p1')
    expect(connKey('in', 'p1')).toBe('in:p1')
    expect(dirOf('out:p1')).toBe('out')
    expect(dirOf('in:p1')).toBe('in')
    expect(peerOf('in:p1')).toBe('p1')
    expect(peerOf('out:p1')).toBe('p1')
  })
})
