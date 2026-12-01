import { useEffect, useState } from 'react'

// Rechecagem: o app pode ficar horas aberto, então uma versão publicada depois do
// lançamento não pode esperar a próxima abertura para aparecer.
const CHECK_EVERY = 30 * 60 * 1000
// Depois de uma falha (rede fora, app rodando fora do instalador): 1 min, 5 min,
// 15 min. Passando disso volta ao ritmo normal, para não martelar o servidor.
const RETRY_DELAYS = [60_000, 5 * 60_000, 15 * 60_000]
// Evita uma checagem por alt-tab: foco dentro desse intervalo é ignorado.
const FOCUS_THROTTLE = 60_000

export default function UpdateBanner() {
  const api = (window as any).velopackApi
  const [update, setUpdate] = useState<any>(null)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!api) return
    let cancelled = false
    let timer: number | undefined
    let busy = false
    let failures = 0
    let lastCheck = 0

    const schedule = (delay: number) => {
      if (timer !== undefined) window.clearTimeout(timer)
      timer = window.setTimeout(() => void check(), delay)
    }

    async function check() {
      if (cancelled || busy) return
      busy = true
      lastCheck = Date.now()
      if (timer !== undefined) {
        window.clearTimeout(timer)
        timer = undefined
      }

      try {
        // O handler devolve { ok, update } para separar falha de "não há versão
        // nova" (neste caso `update` é null). O formato antigo, que devolvia o info
        // direto, continua aceito.
        const raw = await api.checkForUpdates()
        if (cancelled) return
        const wrapped = raw && typeof raw === 'object' && 'ok' in raw
        if (wrapped && !raw.ok) throw new Error(raw.error || 'falha na checagem')
        const info = wrapped ? raw.update : raw

        failures = 0
        if (info) {
          // Já há uma versão pronta para instalar: não adianta continuar checando.
          setUpdate(info)
          return
        }
        schedule(CHECK_EVERY)
      } catch {
        if (cancelled) return
        const delay = failures < RETRY_DELAYS.length ? RETRY_DELAYS[failures] : CHECK_EVERY
        failures += 1
        schedule(delay)
      } finally {
        busy = false
      }
    }

    // Voltar ao app é o momento em que a pessoa olha para ele: vale conferir na hora.
    const wake = () => {
      if (document.hidden) return
      if (Date.now() - lastCheck < FOCUS_THROTTLE) return
      void check()
    }

    void check()
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', wake)
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
      window.removeEventListener('focus', wake)
      document.removeEventListener('visibilitychange', wake)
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
