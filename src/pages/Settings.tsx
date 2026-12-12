import { useEffect, useRef, useState } from 'react'
import WindowControls from '../components/WindowControls'
import { Logo } from './Home'
import {
  DEFAULT_SETTINGS,
  QUALITY_LABEL,
  readSettings,
  resetSettings,
  writeSettings,
  type AudioDefault,
  type Quality,
  type Settings,
} from '../lib/settings'
import { micConstraints } from '../lib/captureConfig'
import { GAIN_MAX, readGain } from '../lib/volumes'
import type { Account } from '../lib/identity'

// As chaves dos dispositivos e do ganho do microfone são as mesmas que a sala lê: a
// configuração só define o padrão com que ela nasce.
const MIC_KEY = 'sinal:mic'
const CAMERA_KEY = 'sinal:camera'
const MIC_GAIN_KEY = 'sinal:mic-gain'

const QUALITY_HINT: Record<Quality, string> = {
  auto: '1080p a 60 fps, com o detalhe protegido e a banda ajustada à conexão de cada espectador.',
  sharp: 'Prioriza texto, planilha e código, com a imagem mais firme. A conexão continua decidindo a banda e o frame rate.',
}

// Cada categoria é uma página própria; o índice troca o cartão à vista. O id fica no
// painel para leitores de tela.
const SECTIONS = [
  { id: 'conta', label: 'Conta' },
  { id: 'voz', label: 'Voz e vídeo' },
  { id: 'transmissao', label: 'Transmissão' },
  { id: 'sistema', label: 'Sistema e avisos' },
  { id: 'padroes', label: 'Padrões' },
] as const

type SectionId = (typeof SECTIONS)[number]['id']

const AUDIO_LABEL: Record<AudioDefault, string> = {
  auto: 'Automático (o aplicativo da janela)',
  system: 'Todo o som do sistema',
  none: 'Sem áudio (só a imagem)',
}

type Props = {
  account?: Account | null
  onSignIn?: () => Promise<unknown>
  onSignOut?: () => Promise<void>
}

/**
 * Configurações do aparelho (#/config), divididas por categoria: o índice troca o
 * painel, em vez de uma coluna longa em que as duas últimas seções caíam no mesmo
 * ponto do rolo. Nada aqui muda a transmissão que está no ar: o perfil vale para a
 * próxima, e os dispositivos são o padrão com que a sala começa.
 */
export default function Settings({ account = null, onSignIn, onSignOut }: Props) {
  const [settings, setSettings] = useState<Settings>(() => readSettings())
  const [name, setName] = useState(() => localStorage.getItem('sinal:nome') ?? '')
  const [micId, setMicId] = useState(() => localStorage.getItem(MIC_KEY) ?? '')
  const [cameraId, setCameraId] = useState(() => localStorage.getItem(CAMERA_KEY) ?? '')
  const [micGain, setMicGain] = useState(() => {
    const stored = localStorage.getItem(MIC_GAIN_KEY)
    return stored === null ? 1 : (readGain(Number(stored)) ?? 1)
  })
  const [mics, setMics] = useState<MediaDeviceInfo[]>([])
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([])
  const [deviceError, setDeviceError] = useState('')
  const [micError, setMicError] = useState('')
  const [autoStart, setAutoStart] = useState<boolean | null>(null)
  const [autoStartError, setAutoStartError] = useState('')
  const [version, setVersion] = useState('')
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [authError, setAuthError] = useState('')
  const [message, setMessage] = useState('')
  // A tela salva sozinha; sem um aviso, não dava para saber se a escolha entrou.
  const [saved, setSaved] = useState(false)
  const savedTimer = useRef(0)
  const [section, setSection] = useState<SectionId>('conta')

  // Teste do microfone: um medidor de nível solto, que não publica nada. Ele só
  // existe enquanto esta tela estiver aberta.
  const [testing, setTesting] = useState(false)
  const [level, setLevel] = useState(0)
  const testRef = useRef<{ stream: MediaStream; ctx: AudioContext; timer: number } | null>(null)

  async function refreshDevices() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      setMics(devices.filter((device) => device.kind === 'audioinput'))
      setCameras(devices.filter((device) => device.kind === 'videoinput'))
      setDeviceError('')
    } catch {
      setDeviceError('Não foi possível listar os aparelhos de áudio e vídeo.')
    }
  }

  useEffect(() => {
    void refreshDevices()
    // Os avisos de erro do Windows só existem no app instalado.
    void window.sinal
      ?.getAutoStart?.()
      .then((on) => setAutoStart(Boolean(on)))
      .catch(() => setAutoStart(null))
    // A versão vem do Velopack, que não existe rodando fora do pacote.
    void (window as any).velopackApi
      ?.getVersion?.()
      .then((value: unknown) => setVersion(String(value ?? '')))
      .catch(() => setVersion(''))
    return () => {
      stopMicTest()
      window.clearTimeout(savedTimer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function markSaved() {
    setSaved(true)
    window.clearTimeout(savedTimer.current)
    savedTimer.current = window.setTimeout(() => setSaved(false), 2000)
  }

  function stopMicTest() {
    const running = testRef.current
    if (!running) return
    window.clearInterval(running.timer)
    running.stream.getTracks().forEach((track) => track.stop())
    void running.ctx.close()
    testRef.current = null
    setTesting(false)
    setLevel(0)
  }

  async function toggleMicTest() {
    if (testRef.current) {
      stopMicTest()
      return
    }
    setMicError('')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(micId) })
      const ctx = new AudioContext()
      // Sem resume o contexto pode nascer suspenso e o medidor leria zero, como se o
      // microfone estivesse mudo.
      void ctx.resume()
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 1024
      ctx.createMediaStreamSource(stream).connect(analyser)
      const buffer = new Float32Array(analyser.fftSize)
      const timer = window.setInterval(() => {
        analyser.getFloatTimeDomainData(buffer)
        let peak = 0
        for (const value of buffer) peak = Math.max(peak, Math.abs(value))
        setLevel(peak)
      }, 100)
      testRef.current = { stream, ctx, timer }
      setTesting(true)
      // Com a permissão dada, os nomes dos aparelhos finalmente aparecem.
      await refreshDevices()
    } catch (err) {
      setMicError(err instanceof Error ? `Não foi possível abrir o microfone: ${err.message}` : 'Não foi possível abrir o microfone.')
    }
  }

  function update(patch: Partial<Settings>) {
    const next = { ...settings, ...patch }
    setSettings(next)
    writeSettings(next)
    setMessage('')
    markSaved()
  }

  function updateSounds(patch: Partial<Settings['sounds']>) {
    update({ sounds: { ...settings.sounds, ...patch } })
  }

  function rememberName() {
    const clean = name.trim().slice(0, 24)
    if (!clean) {
      setName(localStorage.getItem('sinal:nome') ?? '')
      return
    }
    localStorage.setItem('sinal:nome', clean)
    markSaved()
  }

  function chooseMic(value: string) {
    setMicId(value)
    localStorage.setItem(MIC_KEY, value)
    markSaved()
    // Um teste em andamento está preso ao aparelho antigo.
    if (testRef.current) {
      stopMicTest()
      setMicError('O teste parou porque você trocou de microfone. Abra de novo para ouvir este.')
    }
  }

  function chooseCamera(value: string) {
    setCameraId(value)
    localStorage.setItem(CAMERA_KEY, value)
    markSaved()
  }

  function chooseGain(value: number) {
    const gain = Math.min(GAIN_MAX, Math.max(0, value))
    setMicGain(gain)
    localStorage.setItem(MIC_GAIN_KEY, String(gain))
    markSaved()
  }

  async function toggleAutoStart(on: boolean) {
    if (!window.sinal?.setAutoStart) return
    setAutoStartError('')
    try {
      // O valor que volta é o que vale de fato: o Windows pode recusar o pedido.
      const applied = await window.sinal.setAutoStart(on)
      setAutoStart(Boolean(applied))
      if (Boolean(applied) === on) markSaved()
      if (Boolean(applied) !== on) setAutoStartError('O Windows não aceitou a mudança.')
    } catch {
      setAutoStartError('Não foi possível mudar o início com o sistema.')
    }
  }

  async function copyCode() {
    if (!account) return
    try {
      await navigator.clipboard.writeText(account.code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setAuthError('Não foi possível copiar o código.')
    }
  }

  async function signIn() {
    if (!onSignIn) return
    setBusy(true)
    setAuthError('')
    try {
      await onSignIn()
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Não foi possível entrar.')
    } finally {
      setBusy(false)
    }
  }

  async function signOut() {
    if (!onSignOut) return
    setBusy(true)
    setAuthError('')
    try {
      await onSignOut()
    } finally {
      setBusy(false)
    }
  }

  // Restaura só o que esta tela controla: nome, sessão e contas ficam de fora.
  async function restoreDefaults() {
    stopMicTest()
    setSettings({ ...DEFAULT_SETTINGS })
    resetSettings()
    localStorage.removeItem(MIC_KEY)
    localStorage.removeItem(CAMERA_KEY)
    localStorage.removeItem(MIC_GAIN_KEY)
    setMicId('')
    setCameraId('')
    setMicGain(1)
    setMessage('Preferências desta tela voltaram ao padrão.')
    setAutoStartError('')

    if (!window.sinal?.setAutoStart) {
      setMessage('Preferências restauradas. O início com o Windows não foi alterado neste app.')
      return
    }

    try {
      // O Windows pode recusar a mudança; mostrar o valor real e avisar sem desfazer
      // as outras preferências já restauradas.
      const enabled = await window.sinal.setAutoStart(false)
      setAutoStart(Boolean(enabled))
      if (enabled) {
        setAutoStartError('O Windows não aceitou desligar o início com o sistema.')
        setMessage('Preferências restauradas. O início com o Windows pode continuar ligado.')
      }
    } catch {
      setAutoStartError('Não foi possível desligar o início com o sistema.')
      setMessage('Preferências restauradas. O início com o Windows pode continuar ligado.')
    }
  }

  return (
    <div className="home">
      <div className="home-bg" aria-hidden="true" />
      <div className="home-drag" aria-hidden="true" />
      <WindowControls className="home-controls" />

      <div className="home-stage">
        <header className="home-top">
          <Logo />
          <div className="home-top-actions">
            <button
              type="button"
              className="button ghost small"
              onClick={() => {
                location.hash = '#/'
              }}
            >
              Voltar
            </button>
          </div>
        </header>

        <main className="home-main settings-main">
          <nav className="settings-nav" aria-label="Seções das configurações">
            {SECTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                aria-current={section === item.id ? 'page' : undefined}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="home-copy settings">
            <div className="settings-head">
              <h1 className="settings-title">Configurações</h1>
              <span className="settings-saved" role="status">
                {saved ? 'Salvo' : ''}
              </span>
            </div>

            <section className="card settings-section" id="config-conta" hidden={section !== 'conta'}>
              <h2>Conta</h2>
              <label className="field">
                <span>Seu nome</span>
                <input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  onBlur={rememberName}
                  placeholder="como os outros vão te ver"
                  maxLength={24}
                />
              </label>

              {account ? (
                <>
                  <div className="settings-row">
                    <span className="account-name">{account.name}</span>
                    <button type="button" className="button ghost small" onClick={() => void signOut()} disabled={busy}>
                      Sair da conta
                    </button>
                  </div>
                  <div className="friend-code">
                    <span className="friend-code-value">{account.code}</span>
                    <button type="button" className="button ghost small" onClick={() => void copyCode()}>
                      {copied ? 'Copiado' : 'Copiar'}
                    </button>
                  </div>
                  <p className="settings-note">
                    Este é o seu código de amigo. Quem receber pede amizade com ele, e o pedido aparece na tela inicial.
                  </p>
                </>
              ) : (
                <>
                  <p className="settings-note">
                    Sem conta o Sinal continua funcionando: dá para criar e entrar em salas pelo código. A conta é o que
                    sustenta a lista de amigos e os convites.
                  </p>
                  {onSignIn && (
                    <button type="button" className="button primary small" onClick={() => void signIn()} disabled={busy}>
                      {busy ? 'Abrindo o navegador…' : 'Entrar com o Google'}
                    </button>
                  )}
                </>
              )}
              {authError && (
                <p className="field-error" role="alert">
                  {authError}
                </p>
              )}
            </section>

            <section className="card settings-section" id="config-voz" hidden={section !== 'voz'}>
              <h2>Voz e vídeo</h2>
              <label className="audio-pick">
                <span>Microfone</span>
                <select value={micId} onChange={(event) => chooseMic(event.target.value)}>
                  <option value="">Padrão do sistema</option>
                  {mics.map((device, index) => (
                    <option key={device.deviceId || index} value={device.deviceId}>
                      {device.label || `Microfone ${index + 1}`}
                    </option>
                  ))}
                </select>
              </label>

              <div className="settings-row">
                <button type="button" className="button ghost small" onClick={() => void toggleMicTest()}>
                  {testing ? 'Parar teste' : 'Testar microfone'}
                </button>
                <span className="settings-meter" aria-hidden="true">
                  <span style={{ width: `${Math.round(Math.min(1, level * 3) * 100)}%` }} />
                </span>
              </div>
              <p className="settings-note">
                O teste só mede o nível, nada é transmitido. Os nomes dos aparelhos aparecem depois de o app usar o
                microfone ou a câmera uma vez.
              </p>
              {micError && (
                <p className="field-error" role="alert">
                  {micError}
                </p>
              )}

              <label className="audio-pick">
                <span>Ganho do microfone</span>
                <input
                  type="range"
                  min={0}
                  max={GAIN_MAX}
                  step={0.05}
                  value={micGain}
                  onChange={(event) => chooseGain(Number(event.target.value))}
                  aria-label="Ganho do microfone"
                />
                <span className="settings-value">{Math.round(micGain * 100)}%</span>
              </label>

              <label className="audio-pick">
                <span>Câmera</span>
                <select value={cameraId} onChange={(event) => chooseCamera(event.target.value)}>
                  <option value="">Padrão do sistema</option>
                  {cameras.map((device, index) => (
                    <option key={device.deviceId || index} value={device.deviceId}>
                      {device.label || `Câmera ${index + 1}`}
                    </option>
                  ))}
                </select>
              </label>

              {deviceError && (
                <p className="field-error" role="alert">
                  {deviceError}
                </p>
              )}
              <p className="settings-note">
                A sala lembra destes aparelhos e continua com o menu dela para trocar no meio de uma transmissão.
              </p>
            </section>

            <section
              className="card settings-section"
              id="config-transmissao"
              hidden={section !== 'transmissao'}
            >
              <h2>Transmissão</h2>
              <label className="audio-pick">
                <span>Qualidade</span>
                <select
                  value={settings.quality}
                  onChange={(event) => update({ quality: event.target.value as Quality })}
                >
                  {(Object.keys(QUALITY_LABEL) as Quality[]).map((quality) => (
                    <option key={quality} value={quality}>
                      {QUALITY_LABEL[quality]}
                    </option>
                  ))}
                </select>
              </label>
              <p className="settings-note">{QUALITY_HINT[settings.quality]}</p>

              <label className="audio-pick">
                <span>Áudio</span>
                <select
                  value={settings.audioDefault}
                  onChange={(event) => update({ audioDefault: event.target.value as AudioDefault })}
                >
                  {(Object.keys(AUDIO_LABEL) as AudioDefault[]).map((choice) => (
                    <option key={choice} value={choice}>
                      {AUDIO_LABEL[choice]}
                    </option>
                  ))}
                </select>
              </label>
              <p className="settings-note">
                Vale para a próxima transmissão: trocar aqui não mexe na que está no ar. A janela de compartilhar
                continua com o seletor para mudar na hora.
              </p>
            </section>

            <section className="card settings-section" id="config-sistema" hidden={section !== 'sistema'}>
              <h2>Sistema e avisos</h2>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={autoStart === true}
                  disabled={autoStart === null}
                  onChange={(event) => void toggleAutoStart(event.target.checked)}
                />
                <span>Iniciar com o Windows</span>
              </label>
              {autoStart === null && <p className="settings-note">O início com o sistema só existe no app instalado.</p>}
              {autoStartError && (
                <p className="field-error" role="alert">
                  {autoStartError}
                </p>
              )}
              <p className="settings-note">
                Fechar a janela não encerra o Sinal: ele continua na bandeja, com a transmissão no ar. Para sair de
                verdade, use "Sair" no menu do ícone.
              </p>

              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={settings.sounds.join}
                  onChange={(event) => updateSounds({ join: event.target.checked })}
                />
                <span>Som quando alguém entra ou sai da sala</span>
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={settings.sounds.invite}
                  onChange={(event) => updateSounds({ invite: event.target.checked })}
                />
                <span>Som quando chega um convite</span>
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={settings.notify}
                  onChange={(event) => update({ notify: event.target.checked })}
                />
                <span>Aviso do Windows quando chega um convite</span>
              </label>
            </section>

            {/* Restaurar mora longe da versão: é uma ação que apaga escolhas, não uma
                informação do app. */}
            <section className="card settings-section" id="config-padroes" hidden={section !== 'padroes'}>
              <h2>Padrões</h2>
              <p className="settings-note">
                Restaurar volta só as preferências desta tela: nome, conta e sessão ficam como estão.
              </p>
              <div className="settings-row">
                <button type="button" className="button ghost small" onClick={restoreDefaults}>
                  Restaurar padrões
                </button>
              </div>
              {message && (
                <p className="settings-note" role="status">
                  {message}
                </p>
              )}
            </section>

            <p className="settings-version">Sinal {version || 'versão não informada'}</p>
          </div>
        </main>
      </div>
    </div>
  )
}
