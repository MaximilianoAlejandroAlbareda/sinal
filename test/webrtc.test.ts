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
  peerOf,
  preferHardwareCodecs,
  planSenderRecovery,
  preferHardwareEncoding,
  rtcConfig,
  SCREEN_RECOVERY_TRIES,
  sdpDirections,
  screenCapKbps,
  SCREEN_BOOTSTRAP_KBPS,
  SCREEN_MIN_CAP_KBPS,
  setSenderCap,
  setSenderFramerate,
  setSenderScale,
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
  // O corte fixo por espectador prendia quem tem upload de sobra em 720p/2,5 Mb/s.
  // Quem regula agora é a estimativa de banda de cada conexão.
  it('não reduz a qualidade pelo número de espectadores', () => {
    for (const viewers of [0, 1, 2, 3, 4, 10]) {
      expect(viewerProfile(viewers)).toEqual({ maxBitrate: 50_000_000, maxHeight: 0 })
    }
  })
})

describe('tuneVideoSender', () => {
  // Regressão: a 0.5.1/0.5.2 gravava degradationPreference dentro de encodings[0] e o
  // Chrome ignorava — a política de qualidade nunca era aplicada.
  it('aplica degradationPreference no topo dos parâmetros', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 1440)
    expect(calls[0].degradationPreference).toBe('maintain-resolution')
    expect(calls[0].encodings[0].maxBitrate).toBe(50_000_000)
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

  it('mantém a resolução com dois espectadores', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 2, 1440)
    expect(calls[0].encodings[0].maxBitrate).toBe(50_000_000)
    expect(calls[0].encodings[0].scaleResolutionDownBy).toBe(1)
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
    expect(applied).toBe(50_000_000)
    expect(readMetrics()['rtc.maxBitrateKbps']?.value).toBe(50_000)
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

  // Regressão: toda oferta recriava o sender com o valor de partida (50 Mb/s) e o teto
  // medido só voltava no ciclo seguinte do controlador. Numa conexão de 4 Mb/s isso era
  // até 500 ms tentando 50 Mb/s a cada oferta.
  it('usa o teto medido quando recebe um, no mesmo setParameters do perfil', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 1080, 'screen', 'auto', 7_000)
    expect(calls.length).toBe(1)
    expect(calls[0].encodings[0].maxBitrate).toBe(7_000_000)
    expect(calls[0].encodings[0].maxFramerate).toBe(60)
  })

  it('a câmera mantém o teto dela mesmo com teto medido', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 720, 'camera', 'auto', 7_000)
    expect(calls[0].encodings[0].maxBitrate).toBe(1_200_000)
  })
})

describe('screenCapKbps', () => {
  // O teto é política de banda, não de qualidade: sai da medição da conexão.
  it('segue a banda medida com folga', () => {
    // 40 Mb/s de estimativa com alvo de 30: vale 1,25× a estimativa (50) ou 2× o alvo
    // (60), o que for maior.
    expect(screenCapKbps(40_000, 30_000)).toBe(60_000)
    expect(screenCapKbps(200_000, 150_000)).toBe(300_000)
    expect(screenCapKbps(4_000, 3_500)).toBe(7_000)
    expect(screenCapKbps(30_000, 5_000)).toBe(37_500)
  })

  it('deixa o alvo crescer quando a estimativa ainda está baixa', () => {
    // Estimativa de 4 Mb/s com alvo de 3,5: o teto vale 7 Mb/s (2× o alvo), senão a
    // estimativa não teria como subir quando a rede abrisse.
    expect(screenCapKbps(4_000, 3_500)).toBeGreaterThan(3_500 * 2 - 1)
  })

  it('sem medição usa o valor de partida da oferta', () => {
    expect(screenCapKbps(null, null)).toBe(SCREEN_BOOTSTRAP_KBPS)
    expect(screenCapKbps(0, 0)).toBe(SCREEN_BOOTSTRAP_KBPS)
  })

  it('não desce abaixo do piso do encoder', () => {
    expect(screenCapKbps(100, 50)).toBe(SCREEN_MIN_CAP_KBPS)
  })
})

describe('setSenderCap', () => {
  it('aplica só o teto, sem tocar em frame rate nem resolução', async () => {
    const { sender, calls } = fakeSender()
    await setSenderCap(sender, 7_000)
    expect(calls[0].encodings[0].maxBitrate).toBe(7_000_000)
    expect(calls[0].encodings[0].maxFramerate).toBeUndefined()
    expect(calls[0].encodings[0].scaleResolutionDownBy).toBeUndefined()
  })

  it('não chama o navegador quando o teto já é o pedido', async () => {
    const calls: SendParams[] = []
    const params: SendParams = { encodings: [{}] }
    const sender = {
      getParameters: () => params as unknown as RTCRtpSendParameters,
      setParameters: async (novo: RTCRtpSendParameters) => {
        calls.push(novo as unknown as SendParams)
        params.encodings[0].maxBitrate = novo.encodings[0].maxBitrate
      },
    } as unknown as RTCRtpSender
    await setSenderCap(sender, 7_000)
    await setSenderCap(sender, 7_000)
    expect(calls.length).toBe(1)
  })

  it('tolera o navegador recusar', async () => {
    const sender = {
      getParameters: () => ({ encodings: [{}] }),
      setParameters: async () => {
        throw new Error('recusado')
      },
    } as unknown as RTCRtpSender
    await expect(setSenderCap(sender, 5_000)).resolves.toBeUndefined()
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
  // O perfil escolhido nas configurações chega aqui pelo quinto argumento. Sem ele o
  // comportamento é o de sempre (Automático), que é o que os testes acima cobrem.
  it('Nitidez mantém 60 fps e o teto cheio', async () => {
    const { sender, calls } = fakeSender()
    await tuneVideoSender(sender, 1, 1080, 'screen', 'sharp')
    expect(calls[0].encodings[0].maxFramerate).toBe(60)
    expect(calls[0].encodings[0].maxBitrate).toBe(50_000_000)
    expect(calls[0].degradationPreference).toBe('maintain-resolution')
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
    // 1366/2 = 683 (ímpar) fazia o Chrome cair para OpenH264; 684×384 fica em
    // MediaFoundation. Medido neste PC.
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
    // Nível 4.2: o 3.1 não comporta 720p60 e o encoder cede fps com QP 35.
    expect(out).toContain('profile-level-id=42002a')
    expect(out).toContain('packetization-mode=1')
    // O HEVC não tem nível de H.264 para subir: a linha fica como veio.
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

  // H.265 primeiro quando os dois lados falam HEVC; H.264 logo atrás como fallback.
  // No teste real de tela pesada, o HEVC de hardware manteve 61 fps/~10 Mb/s, e o
  // H.264 de hardware no mesmo cenário ficou em 26 fps/QP 35.
  it('põe H.265 e H.264 na frente e mantém os outros na ordem original', () => {
    expect(preferHardwareCodecs(codecs).map((codec) => codec.mimeType)).toEqual([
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
      const order = preferHardwareEncoding(transceiver)
      expect(order[0]).toBe('video/H265')
      expect(applied[0][0].mimeType).toBe('video/H265')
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

describe('planSenderRecovery', () => {
  // Medido: depois de fechar uma conexão e abrir outra na mesma track, o encoder de
  // hardware às vezes não inicia. A conexão fica `connected`, a track `live` e o
  // encoding `active`, mas `framesEncoded` não sobe e nenhum erro aparece. Reanexar a
  // track, alternar `enabled` e reanexar uma cópia não resolve; só uma conexão nova.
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
