import { useEffect, useRef, useState } from 'react'
import WindowControls from '../components/WindowControls'
import { useDialogFocus } from '../hooks/useDialogFocus'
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

const MIC_KEY = 'sinal:mic'
const CAMERA_KEY = 'sinal:camera'
const MIC_GAIN_KEY = 'sinal:mic-gain'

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
  name?: string
  onNameChange?: (name: string) => void
  onSignIn?: () => Promise<Account>
  onSignOut?: () => Promise<void>
  embedded?: boolean
  onClose?: () => void
}

export default function Settings({
  account = null,
  name = '',
  onNameChange,
  onSignIn,
  onSignOut,
  embedded,
  onClose,
}: Props) {
  const [settings, setSettings] = useState<Settings>(() => readSettings())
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
  const [saved, setSaved] = useState(false)
  const savedTimer = useRef(0)
  const panelRef = useRef<HTMLDivElement>(null)
  const [section, setSection] = useState<SectionId>(() => (account ? 'conta' : 'voz'))
  const [draftName, setDraftName] = useState(name)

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

  useDialogFocus(panelRef, { open: Boolean(embedded), onClose })

  useEffect(() => {
    void refreshDevices()
    void window.sinal
      ?.getAutoStart?.()
      .then((on) => setAutoStart(Boolean(on)))
      .catch(() => setAutoStart(null))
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

  function goToSection(next: SectionId) {
    setSection(next)
    setMicError('')
    setAutoStartError('')
    setAuthError('')
    setMessage('')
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
      await refreshDevices()
    } catch (err) {
      setMicError(err instanceof Error ? `Não foi possível abrir o microfone: ${err.message}` : 'Não foi possível abrir o microfone.')
    }
  }

  function commitName() {
    const clean = draftName.trim().slice(0, 24)
    if (!clean) {
      setDraftName(name)
      return
    }
    setDraftName(clean)
    if (clean === name) return
    onNameChange?.(clean)
    markSaved()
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

  function chooseMic(value: string) {
    setMicId(value)
    localStorage.setItem(MIC_KEY, value)
    markSaved()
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

  const sections = SECTIONS

  const content = (
    <>
                <nav className="settings-nav" aria-label="Seções das configurações">
            {sections.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => goToSection(item.id)}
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
              <label className="field">
                <span>Seu nome</span>
                <input
                  value={draftName}
                  onChange={(event) => setDraftName(event.target.value)}
                  onBlur={commitName}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur()
                  }}
                  maxLength={24}
                />
              </label>
              {!account && onSignIn && (
                <button type="button" className="button primary small" onClick={() => void signIn()} disabled={busy}>
                  {busy ? 'Abrindo o navegador…' : 'Entrar com Google'}
                </button>
              )}
              {account && (
                <>
                  <div className="settings-row">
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
              )}
              {authError && (
                <p className="field-error" role="alert">
                  {authError}
                </p>
              )}
            </section>

            <section className="card settings-section" id="config-voz" hidden={section !== 'voz'}>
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
                  aria-valuetext={`${Math.round(micGain * 100)}%`}
                  onChange={(event) => chooseGain(Number(event.target.value))}
                />
                <span className="settings-value" aria-hidden="true">
                  {Math.round(micGain * 100)}%
                </span>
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
            </section>

            <section
              className="card settings-section"
              id="config-transmissao"
              hidden={section !== 'transmissao'}
            >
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
            </section>

            <section className="card settings-section" id="config-sistema" hidden={section !== 'sistema'}>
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


            <section className="card settings-section" id="config-padroes" hidden={section !== 'padroes'}>
              <p className="settings-note">
                Restaurar volta ao padrão o microfone, a câmera, o ganho do microfone, a qualidade da transmissão
                e os sons e avisos. Seu nome, sua conta e a sessão ficam como estão.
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
    </>
  )

  if (embedded) {
    return (
      <div
        ref={panelRef}
        className="settings-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Configurações"
        tabIndex={-1}
      >
        <div className="settings-panel-head">
          <button type="button" className="button ghost small" onClick={onClose}>
            Fechar
          </button>
        </div>
        <div className="settings-panel-body">{content}</div>
      </div>
    )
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

        <main className="home-main settings-main">{content}</main>
      </div>
    </div>
  )
}
