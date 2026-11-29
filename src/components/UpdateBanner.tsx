import { useEffect, useState } from 'react'

export default function UpdateBanner() {
  const api = (window as any).velopackApi
  const [update, setUpdate] = useState<any>(null)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!api) return
    let cancelled = false
    ;(async () => {
      try {
        const info = await api.checkForUpdates()
        if (!cancelled && info) setUpdate(info)
      } catch {
        /* rede indisponível ou app não instalado via Velopack — silencioso */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [api])

  if (!api || !update) return null

  const version =
    update?.TargetFullRelease?.Version ??
    update?.availableVersion ??
    update?.version ??
    'nova'

  async function handleUpdate() {
    if (!update || working) return
    setWorking(true)
    setError('')
    try {
      const ok = await api.downloadUpdates(update)
      if (!ok) throw new Error('download failed')
      await api.applyUpdates(update)
    } catch (err: any) {
      setError(err?.message || 'Falha ao atualizar')
      setWorking(false)
    }
  }

  return (
    <div
      role="status"
      style={{
        position: 'fixed',
        top: 12,
        right: 12,
        zIndex: 1000,
        maxWidth: 360,
        padding: '12px 14px',
        borderRadius: 10,
        background: 'rgba(20, 22, 32, 0.96)',
        border: '1px solid rgba(99, 102, 241, 0.5)',
        color: '#e6e8ef',
        boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
        fontSize: 13,
        lineHeight: 1.4,
      }}
    >
      <div style={{ fontWeight: 600, marginBottom: 4 }}>Nova versão disponível ({version})</div>
      <div style={{ opacity: 0.8, marginBottom: 10 }}>
        Uma atualização do Sinal está pronta para ser instalada.
      </div>
      {error ? (
        <div style={{ color: '#f87171', marginBottom: 8 }}>{error}</div>
      ) : null}
      <button
        onClick={handleUpdate}
        disabled={working}
        style={{
          padding: '6px 12px',
          borderRadius: 6,
          border: 'none',
          background: working ? '#4b5563' : '#6366f1',
          color: '#fff',
          cursor: working ? 'default' : 'pointer',
          fontSize: 13,
        }}
      >
        {working ? 'Atualizando…' : 'Baixar e reiniciar'}
      </button>
    </div>
  )
}
