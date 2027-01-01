import { useEffect } from 'react'

export const IDLE_CLASS = 'is-idle'

export function useIdleClass() {
  useEffect(() => {
    const sync = () => {
      document.documentElement.classList.toggle(IDLE_CLASS, document.hidden || !document.hasFocus())
    }
    sync()
    window.addEventListener('focus', sync)
    window.addEventListener('blur', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.removeEventListener('focus', sync)
      window.removeEventListener('blur', sync)
      document.removeEventListener('visibilitychange', sync)
      document.documentElement.classList.remove(IDLE_CLASS)
    }
  }, [])
}
