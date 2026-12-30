import { useState } from 'react'
import { readSettings, writeSettings } from '../../lib/settings'

const SEEN_KEY = 'sinal:medidas-aviso'

function alreadySeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === '1'
  } catch {
    return false
  }
}

export default function TelemetryNotice() {
  const [open, setOpen] = useState(() => !alreadySeen() && readSettings().telemetry)

  if (!open) return null

  function answer(telemetry: boolean) {
    try {
      localStorage.setItem(SEEN_KEY, '1')
    } catch {
    }
    if (!telemetry) writeSettings({ ...readSettings(), telemetry: false })
    setOpen(false)
  }

  return (
    <div role="status" className="update-banner telemetry-notice">
      <div className="update-banner-title">Medidas da transmissão</div>
      <p className="update-banner-text">
        O Sinal envia números como quadros por segundo, travadas e atraso da rede. Imagem, som e nomes não são
        enviados.
      </p>
      <div className="telemetry-notice-actions">
        <button type="button" className="button primary small" onClick={() => answer(true)}>
          Entendi
        </button>
        <button type="button" className="button ghost small" onClick={() => answer(false)}>
          Desligar
        </button>
      </div>
    </div>
  )
}
