import { useEffect, useRef, type RefObject } from 'react'
import { averageColor, isFar, toCss, type Rgb } from '../lib/ambient'
import { IDLE_CLASS } from './useIdleClass'

const EVERY_MS = 3000
const SIDE = 4

export function useAmbientLight(
  stage: RefObject<HTMLElement | null>,
  key: string,
  onLight?: (colors: string[]) => void,
) {
  const notify = useRef(onLight)
  notify.current = onLight

  useEffect(() => {
    if (!key) {
      notify.current?.([])
      return
    }
    const canvas = document.createElement('canvas')
    canvas.width = SIDE
    canvas.height = SIDE
    const context = canvas.getContext('2d', { willReadFrequently: false })
    if (!context) return
    let last: Rgb[] = []

    const sample = () => {
      if (document.documentElement.classList.contains(IDLE_CLASS)) return
      const videos = [...(stage.current?.querySelectorAll<HTMLVideoElement>('.tile-screen') ?? [])]
        .filter((video) => video.readyState >= 2 && video.videoWidth > 0 && video.offsetParent !== null)
        .slice(0, 2)
      if (videos.length === 0) return
      try {
        const next = videos.map((video) => {
          context.drawImage(video, 0, 0, SIDE, SIDE)
          return averageColor(context.getImageData(0, 0, SIDE, SIDE).data)
        })
        if (next.length === last.length && !next.some((color, index) => isFar(last[index], color))) return
        last = next
        notify.current?.(next.map(toCss))
      } catch {
      }
    }

    const first = window.setTimeout(sample, 600)
    const timer = window.setInterval(sample, EVERY_MS)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [stage, key])
}
