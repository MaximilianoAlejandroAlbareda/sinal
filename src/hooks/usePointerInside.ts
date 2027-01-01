import { useEffect, useState } from 'react'

const LEAVE_MS = 600

export function usePointerInside() {
  const [inside, setInside] = useState(true)

  useEffect(() => {
    if (!window.matchMedia('(hover: hover)').matches) return
    const root = document.documentElement
    let timer = 0
    const enter = () => {
      window.clearTimeout(timer)
      setInside(true)
    }
    const leave = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setInside(false), LEAVE_MS)
    }
    root.addEventListener('mouseenter', enter)
    root.addEventListener('mousemove', enter)
    root.addEventListener('mouseleave', leave)
    return () => {
      window.clearTimeout(timer)
      root.removeEventListener('mouseenter', enter)
      root.removeEventListener('mousemove', enter)
      root.removeEventListener('mouseleave', leave)
    }
  }, [])

  return inside
}
