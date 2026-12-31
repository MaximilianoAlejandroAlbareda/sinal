import { useEffect, useRef, useState, type ReactNode } from 'react'
import Changelog from '../components/Changelog'
import FriendCode from '../components/FriendCode'
import { CloseIcon } from '../components/icons'
import { markSeen } from '../lib/changelog'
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
  { id: 'sistema', label: 'Sistema' },
  { id: 'novidades', label: 'Novidades' },
] as const

type SectionId = (typeof SECTIONS)[number]['id']

const AUDIO_LABEL: Record<AudioDefault, string> = {
  auto: 'Do aplicativo escolhido',
  system: 'Todo o som do sistema',
  none: 'Sem som',
}

type Props = {
  account?: Account | null
  name?: string
  news?: boolean
  onNewsSeen?: () => void
  onNameChange?: (name: string) => void
  onSignIn?: () => Promise<Account>
  onSignOut?: () => Promise<void>
  onClose: () => void
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="set-row">
      <span>{label}</span>
      {children}
    </label>
  )
}

function Switch({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <Row label={label}>
      <input
        type="checkbox"
        role="switch"
        className="switch"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </Row>
  )
}

export default function Settings({
  account = null,
  name = '',
  news = false,
  onNewsSeen,
  onNameChange,
  onSignIn,
  onSignOut,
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
  const [busy, setBusy] = useState(false)
  const [authError, setAuthError] = useState('')
  const [message, setMessage] = useState('')
  const [saved, setSaved] = useState(false)
  const savedTimer = useRef(0)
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
    if (next === 'novidades') {
      markSeen()
      onNewsSeen?.()
    }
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
    setSettings({ ...DEFAULT_SETTINGS, telemetry: settings.telemetry })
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

  const problem = (text: string) =>
    text && (
      <p className="field-error" role="alert">
        {text}
      </p>
    )

  return (
    <div className="p-view is-scroll">
      <header className="view-head">
        <h1>Configurações</h1>
        <span className="settings-saved" role="status">
          {saved ? 'Salvo' : ''}
        </span>
        <button type="button" className="icon-button is-filled" onClick={onClose} title="Fechar" aria-label="Fechar">
          <CloseIcon size={18} />
        </button>
      </header>

      <nav className="tabs" aria-label="Seções das configurações">
        {SECTIONS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => goToSection(item.id)}
            aria-current={section === item.id ? 'page' : undefined}
          >
            {item.label}
            {item.id === 'novidades' && news && <span className="news-dot" aria-hidden="true" />}
          </button>
        ))}
      </nav>

      {section === 'conta' && (
        <div className="set-rows">
          <Row label="Seu nome">
            <input
              value={draftName}
              onChange={(event) => setDraftName(event.target.value)}
              onBlur={commitName}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
              maxLength={24}
            />
          </Row>
          {account && (
            <div className="set-row">
              <span>Seu código</span>
              <FriendCode code={account.code} onError={setAuthError} />
            </div>
          )}
          {(account || onSignIn) && (
            <div className="set-row">
              <span>Conta Google</span>
              {account ? (
                <button type="button" className="button" onClick={() => void signOut()} disabled={busy}>
                  Sair da conta
                </button>
              ) : (
                <button type="button" className="button primary" onClick={() => void signIn()} disabled={busy}>
                  {busy ? 'Abrindo o navegador…' : 'Entrar com Google'}
                </button>
              )}
            </div>
          )}
          {problem(authError)}
        </div>
      )}

      {section === 'voz' && (
        <div className="set-rows">
          <Row label="Microfone">
            <select value={micId} onChange={(event) => chooseMic(event.target.value)}>
              <option value="">Padrão do sistema</option>
              {mics.map((device, index) => (
                <option key={device.deviceId || index} value={device.deviceId}>
                  {device.label || `Microfone ${index + 1}`}
                </option>
              ))}
            </select>
          </Row>
          <Row label="Volume do microfone">
            <span className="set-range">
              <input
                type="range"
                min={0}
                max={GAIN_MAX}
                step={0.05}
                value={micGain}
                aria-valuetext={`${Math.round(micGain * 100)}%`}
                onChange={(event) => chooseGain(Number(event.target.value))}
              />
              <span aria-hidden="true">{Math.round(micGain * 100)}%</span>
            </span>
          </Row>
          <div className="set-row">
            <span>Teste</span>
            <span className="set-test">
              <span className="settings-meter" aria-hidden="true">
                <span style={{ width: `${Math.round(Math.min(1, level * 3) * 100)}%` }} />
              </span>
              <button type="button" className="button" onClick={() => void toggleMicTest()}>
                {testing ? 'Parar' : 'Testar'}
              </button>
            </span>
          </div>
          <Row label="Câmera">
            <select value={cameraId} onChange={(event) => chooseCamera(event.target.value)}>
              <option value="">Padrão do sistema</option>
              {cameras.map((device, index) => (
                <option key={device.deviceId || index} value={device.deviceId}>
                  {device.label || `Câmera ${index + 1}`}
                </option>
              ))}
            </select>
          </Row>
          {problem(micError)}
          {problem(deviceError)}
        </div>
      )}

      {section === 'transmissao' && (
        <div className="set-rows">
          <Row label="Qualidade">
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
          </Row>
          <Row label="Som da transmissão">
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
          </Row>
          <Switch
            label="Enviar medidas da transmissão"
            checked={settings.telemetry}
            onChange={(telemetry) => update({ telemetry })}
          />
        </div>
      )}

      {section === 'sistema' && (
        <div className="set-rows">
          {autoStart !== null && (
            <Switch label="Iniciar com o Windows" checked={autoStart} onChange={(on) => void toggleAutoStart(on)} />
          )}
          {problem(autoStartError)}
          <Switch
            label="Som quando alguém entra ou sai da sala"
            checked={settings.sounds.join}
            onChange={(join) => updateSounds({ join })}
          />
          <Switch
            label="Som quando chega um convite"
            checked={settings.sounds.invite}
            onChange={(invite) => updateSounds({ invite })}
          />
          <Switch label="Avisos do Windows" checked={settings.notify} onChange={(notify) => update({ notify })} />
          <div className="set-row">
            <span>Configurações padrão</span>
            <button type="button" className="button" onClick={() => void restoreDefaults()}>
              Restaurar
            </button>
          </div>
          {message && (
            <p className="view-message" role="status">
              {message}
            </p>
          )}
        </div>
      )}

      {section === 'novidades' && <Changelog />}

      <p className="settings-version">Sinal {version || 'versão não informada'}</p>
    </div>
  )
}
