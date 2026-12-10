import { describe, expect, it } from 'bun:test'
import { readMetrics } from '../src/lib/diagnostics'
import {
  audioRoleForMid,
  cameraProfile,
  connKey,
  dirOf,
  peerOf,
  preferHardwareCodecs,
  preferHardwareEncoding,
  rtcConfig,
  sdpDirections,
  tuneVideoSender,
  videoRoleForMid,
  viewerProfile,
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
  it('reduz banda e resolução conforme entram espectadores', () => {
    expect(viewerProfile(0)).toEqual({ maxBitrate: 12_000_000, maxHeight: 0 })
    expect(viewerProfile(1)).toEqual({ maxBitrate: 12_000_000, maxHeight: 0 })
    expect(viewerProfile(2)).toEqual({ maxBitrate: 6_000_000, maxHeight: 1080 })
    expect(viewerProfile(3)).toEqual({ maxBitrate: 4_000_000, maxHeight: 900 })
    expect(viewerProfile(4)).toEqual({ maxBitrate: 2_500_000, maxHeight: 720 })
  })
})

describe('tuneVideoSender', () => {
  // Regressão: a 0.5.1/0.5.2 gravava degradationPreference dentro de encodings[0] e o
  // Chrome ignorava — a política de qualidade nunca era aplicada.
  it('aplica degradationPreference no topo dos parâmetros', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 1440)
    expect(calls[0].degradationPreference).toBe('maintain-resolution')
    expect(calls[0].encodings[0].maxBitrate).toBe(12_000_000)
    expect(calls[0].encodings[0].maxFramerate).toBe(60)
    expect(calls[0].encodings[0].scaleResolutionDownBy).toBe(1)
  })

  // Regressão da 0.8.0: a tela também ia com `maintain-framerate`, e o Chromium
  // cortava a imagem para 960×540 na primeira queda de banda sem voltar depois —
  // quadro estável e transmissão borrada até o fim. Quem cede frame rate é a câmera.
  it('a tela protege a resolução e a câmera protege o frame rate', async () => {
    const screen = fakeSender()
    await tuneVideoSender(screen.sender, 1, 1080, 'screen')
    expect(screen.calls[0].degradationPreference).toBe('maintain-resolution')

    const camera = fakeSender()
    await tuneVideoSender(camera.sender, 1, 720, 'camera')
    expect(camera.calls[0].degradationPreference).toBe('maintain-framerate')
  })

  it('reduz a resolução de uma fonte 1440p para dois espectadores', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 2, 1440)
    expect(calls[0].encodings[0].maxBitrate).toBe(6_000_000)
    expect(calls[0].encodings[0].scaleResolutionDownBy).toBeCloseTo(1.33, 2)
  })

  it('nunca amplia a imagem (scale mínimo 1)', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 4, 480)
    expect(calls[0].encodings[0].scaleResolutionDownBy).toBe(1)
  })

  // Regressão da 0.6.3: o relatório mostrava o teto pedido, não o que o navegador
  // aceitou. Aqui o sender só devolve o valor depois do setParameters.
  it('registra o teto devolvido por getParameters depois do ajuste', async () => {
    let applied: number | undefined
    const sender = {
      getParameters: () => ({ encodings: [{ maxBitrate: applied }] }) as unknown as RTCRtpSendParameters,
      setParameters: async (params: RTCRtpSendParameters) => {
        applied = params.encodings[0].maxBitrate
      },
    } as unknown as RTCRtpSender
    await tuneVideoSender(sender, 1, 1080)
    expect(applied).toBe(12_000_000)
    expect(readMetrics()['rtc.maxBitrateKbps']?.value).toBe(12_000)
  })

  it('setParameters recusado não derruba a transmissão', async () => {
    const sender = {
      getParameters: () => ({ encodings: [{}] }),
      setParameters: async () => {
        throw new Error('recusado')
      },
    } as unknown as RTCRtpSender
    await expect(tuneVideoSender(sender, 1, 1080)).resolves.toBeUndefined()
  })
})

describe('tuneVideoSender com perfil de qualidade', () => {
  // O perfil escolhido nas configurações chega aqui pelo quinto argumento. Sem ele o
  // comportamento é o de sempre (Automático), que é o que os testes acima cobrem.
  it('Nitidez segura 30 fps e reduz o teto de banda da tela', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 1080, 'screen', 'sharp')
    expect(calls[0].encodings[0].maxFramerate).toBe(30)
    expect(calls[0].encodings[0].maxBitrate).toBe(7_200_000)
    expect(calls[0].degradationPreference).toBe('maintain-resolution')
  })

  // A diferença que a pessoa sente no jogo: sob aperto, quem cede é a resolução.
  it('Fluidez deixa a resolução ceder antes do frame rate', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 1080, 'screen', 'smooth')
    expect(calls[0].encodings[0].maxFramerate).toBe(60)
    expect(calls[0].encodings[0].maxBitrate).toBe(12_000_000)
    expect(calls[0].degradationPreference).toBe('maintain-framerate')
  })

  it('a câmera não muda com o perfil da tela', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 720, 'camera', 'sharp')
    expect(calls[0].encodings[0].maxFramerate).toBe(30)
    expect(calls[0].encodings[0].maxBitrate).toBe(1_200_000)
  })
})

describe('cameraProfile', () => {
  // A câmera tem teto próprio: ela não acompanha o número de espectadores, senão
  // disputaria com a tela a banda que o PiP pequeno não precisa.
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
  // A ordem da oferta é tela (m0), câmera (m1), áudio (m2): o mid é a única marca
  // que chega junto com a track de quem assiste.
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
  // A ordem da oferta é tela (m0), câmera (m1), áudio do app (m2), microfone (m3):
  // separar a voz do som da transmissão é o que impede o mudo de calar o microfone.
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

describe('preferHardwareEncoding', () => {
  const codecs = [
    { mimeType: 'video/VP8' },
    { mimeType: 'video/rtx' },
    { mimeType: 'video/H264' },
    { mimeType: 'video/VP9' },
  ] as VideoCodecCapability[]

  // Regressão da 0.6.5: sem preferência o Chromium escolhia VP8/libvpx, que só roda em
  // software, e o encoder não dava conta de 1080p60 com o jogo na mesma máquina.
  it('põe H.264 na frente e mantém os outros na ordem original', () => {
    expect(preferHardwareCodecs(codecs).map((codec) => codec.mimeType)).toEqual([
      'video/H264',
      'video/VP8',
      'video/rtx',
      'video/VP9',
    ])
  })

  it('sem H.264 devolve a lista como veio', () => {
    const without = [codecs[0], codecs[3]]
    expect(preferHardwareCodecs(without)).toBe(without)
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
      const order = preferHardwareEncoding(transceiver)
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
      expect(preferHardwareEncoding(transceiver)).toEqual([])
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
