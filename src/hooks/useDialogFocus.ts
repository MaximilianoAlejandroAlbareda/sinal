import { useEffect, useRef, type RefObject } from 'react'

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

type Options = {
  /** O diálogo está montado na tela. */
  open: boolean
  /** Esc fecha o diálogo, quando existe algo a fazer. */
  onClose?: () => void
}

/**
 * Prende o foco dentro de um diálogo modal enquanto ele está aberto: foca o primeiro
 * controle ao abrir, leva Tab e Shift+Tab para dentro do diálogo e devolve o foco ao
 * elemento que o abriu ao fechar. Sem isto, o Tab saía do painel e ia para a tela
 * atrás dele, que está coberta.
 */
export function useDialogFocus(ref: RefObject<HTMLElement | null>, { open, onClose }: Options) {
  // O callback muda a cada render; guardar numa ref evita repetir o efeito e roubar
  // o foco de novo a cada digitação.
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    if (!open) return
    const node = ref.current
    if (!node) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null

    const focusables = () =>
      Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((element) => element.offsetParent !== null)

    ;(focusables()[0] ?? node).focus()

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && closeRef.current) {
        event.stopPropagation()
        closeRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const items = focusables()
      if (items.length === 0) {
        event.preventDefault()
        node.focus()
        return
      }
      const firstItem = items[0]
      const lastItem = items[items.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === firstItem || active === node)) {
        event.preventDefault()
        lastItem.focus()
      } else if (!event.shiftKey && active === lastItem) {
        event.preventDefault()
        firstItem.focus()
      }
    }

    node.addEventListener('keydown', onKey)
    return () => {
      node.removeEventListener('keydown', onKey)
      previous?.focus()
    }
  }, [open, ref])
}
