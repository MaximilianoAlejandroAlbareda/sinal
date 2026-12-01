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

  // O posicionamento e as cores ficam no CSS (`.update-banner`): ancorado abaixo da
  // faixa do topo, para não cobrir minimizar/maximizar/fechar, e com a paleta nova.
  return (
    <div role="status" className="update-banner">
      <div className="update-banner-title">Nova versão disponível ({version})</div>
      <p className="update-banner-text">Uma atualização do Sinal está pronta para ser instalada.</p>
      {error ? <p className="update-banner-error">{error}</p> : null}
      <button className="button primary small" onClick={handleUpdate} disabled={working}>
        {working ? 'Atualizando…' : 'Baixar e reiniciar'}
      </button>
    </div>
  )
}
