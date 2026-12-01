import { useEffect, useState } from 'react'

/**
 * Minimizar / maximizar / fechar das telas sem topbar (hoje, a tela inicial).
 * A janela do desktop não tem moldura, então esses botões precisam existir no HTML.
 * O ícone de maximizar não vem do retorno do clique: no Windows a transição é
 * assíncrona, e quem informa o estado real é o evento `window:state` do main.
 * Fora do desktop a ponte não existe e nada é desenhado.
 */
export default function WindowControls({ className = '' }: { className?: string }) {
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    if (!window.sinal?.onWindowState) return
    return window.sinal.onWindowState((next) => setMaximized(next.maximized))
  }, [])

  if (!window.sinal?.isDesktop) return null

  async function toggleMaximize() {
    if (!window.sinal) return
    try {
      setMaximized(Boolean(await window.sinal.toggleMaximizeWindow()))
    } catch {
      // sem a ponte com a janela, só o ícone deixa de mudar
    }
  }

  return (
    <div className={`window-controls ${className}`.trim()}>
      <button type="button" onClick={() => void window.sinal?.minimizeWindow()} aria-label="Minimizar">
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 6h6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      </button>
      <button
        type="button"
        onClick={() => void toggleMaximize()}
        aria-label={maximized ? 'Restaurar' : 'Maximizar'}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          {maximized ? (
            <path d="M3.4 4.6h4v4h-4zM4.6 3.4h4v4" fill="none" stroke="currentColor" strokeWidth="1.1" />
          ) : (
            <rect x="3" y="3" width="6" height="6" fill="none" stroke="currentColor" strokeWidth="1.1" />
          )}
        </svg>
      </button>
      <button
        type="button"
        className="window-close"
        onClick={() => void window.sinal?.closeWindow()}
        aria-label="Fechar"
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path
            d="M3.4 3.4l5.2 5.2M8.6 3.4L3.4 8.6"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  )
}
