import { describe, expect, it } from 'bun:test'
import {
  CAPTURE_CAMERA,
  CAPTURE_MIC,
  CAPTURE_VIDEO,
  cameraConstraints,
  captureVideoFor,
  closedSourceMessage,
  matchAudioApp,
  micConstraints,
  resolveAudioMode,
} from '../src/lib/captureConfig'

const apps = [
  { pid: 10, name: 'Spotify.exe' },
  { pid: 20, name: 'Google Chrome' },
  { pid: 30, name: 'A' },
]

describe('closedSourceMessage', () => {
  it('mostra um erro visível com o nome da janela fechada', () => {
    expect(closedSourceMessage('message.txt — Bloco de notas')).toBe(
      'A janela transmitida foi fechada: message.txt — Bloco de notas',
    )
    expect(closedSourceMessage('')).toBe('A janela transmitida foi fechada.')
  })
})

describe('matchAudioApp', () => {
  it('casa pelo nome do executável sem extensão', () => {
    expect(matchAudioApp('Spotify Premium', apps)?.pid).toBe(10)
  })

  it('casa pela primeira palavra quando ela é específica', () => {
    expect(matchAudioApp('Qualquer coisa - Google Chrome', apps)?.pid).toBe(20)
  })

  it('não casa com primeira palavra curta (evita falso positivo)', () => {
    expect(matchAudioApp('Alguma janela', apps)).toBeNull()
  })

  it('sem correspondência devolve null', () => {
    expect(matchAudioApp('Bloco de Notas', apps)).toBeNull()
  })
})

describe('captureVideoFor', () => {
  it('pede 60 fps sem teto de 1080p na captura', () => {
    const constraints = captureVideoFor()
    expect(constraints.width).toEqual({ max: 7680 })
    expect(constraints.height).toEqual({ max: 4320 })
    expect(captureVideoFor()).toMatchObject({ frameRate: { ideal: 60 } })
    expect(captureVideoFor('auto')).toMatchObject({ frameRate: { ideal: 60, max: 60 } })
    expect(captureVideoFor('sharp')).toMatchObject({ frameRate: { ideal: 60, max: 60 } })
    expect(captureVideoFor('fluid')).toMatchObject({ frameRate: { ideal: 120, max: 120 } })
  })

  it('o perfil Automático é a captura padrão exportada', () => {
    expect(CAPTURE_VIDEO).toEqual(captureVideoFor('auto'))
  })
})

describe('cameraConstraints', () => {
  it('pede 720p30 para o PiP', () => {
    expect(CAPTURE_CAMERA).toMatchObject({
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30, max: 30 },
    })
  })

  it('sem escolha usa a câmera padrão do sistema', () => {
    expect(cameraConstraints(null)).toBe(CAPTURE_CAMERA)
    expect(cameraConstraints('')).toBe(CAPTURE_CAMERA)
  })

  it('com escolha exige o dispositivo salvo', () => {
    expect(cameraConstraints('abc')).toMatchObject({ deviceId: { exact: 'abc' }, width: { ideal: 1280 } })
  })
})

describe('micConstraints', () => {
  it('pede voz com os filtros do Chromium', () => {
    expect(CAPTURE_MIC).toMatchObject({
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    })
  })

  it('sem escolha usa o microfone padrão do sistema', () => {
    expect(micConstraints(null)).toBe(CAPTURE_MIC)
    expect(micConstraints('')).toBe(CAPTURE_MIC)
  })

  it('com escolha exige o dispositivo salvo', () => {
    expect(micConstraints('abc')).toMatchObject({ deviceId: { exact: 'abc' }, autoGainControl: true })
  })
})

describe('resolveAudioMode', () => {
  const base = { includeAudio: true, audioChoice: 'auto', audioApps: apps, sourceName: 'Spotify' }

  it('respeita o áudio desligado', () => {
    expect(resolveAudioMode({ ...base, includeAudio: false })).toEqual({ kind: 'none' })
  })

  it('respeita a escolha explícita', () => {
    expect(resolveAudioMode({ ...base, audioChoice: 'system' })).toEqual({ kind: 'system' })
    expect(resolveAudioMode({ ...base, audioChoice: 'none' })).toEqual({ kind: 'none' })
    expect(resolveAudioMode({ ...base, audioChoice: '42' })).toEqual({ kind: 'app', pid: 42 })
  })

  it('automático casa pelo nome', () => {
    expect(resolveAudioMode({ ...base, sourceName: 'Spotify — música' })).toEqual({ kind: 'app', pid: 10 })
  })

  it('automático sem correspondência fica sem áudio', () => {
    expect(resolveAudioMode({ ...base, sourceName: 'Bloco de Notas' })).toEqual({ kind: 'none' })
  })

  it('pid inválido cai no automático em vez de virar NaN', () => {
    expect(resolveAudioMode({ ...base, audioChoice: 'abc', sourceName: 'Spotify' })).toEqual({ kind: 'app', pid: 10 })
  })
})
