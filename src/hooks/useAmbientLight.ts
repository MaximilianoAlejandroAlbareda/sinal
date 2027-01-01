import { useEffect, useRef, type RefObject } from 'react'
import { averageColor, glowColor, isFar, splitSides, toCss, type Rgb } from '../lib/ambient'
import { IDLE_CLASS } from './useIdleClass'

const EVERY_MS = 1000
const IDLE_MS = 3000
const IDLE_SHARING_MS = 6000
const WIDTH = 16
const HEIGHT = 9

export function useAmbientLight(
  stage: RefObject<HTMLElement | null>,
  key: string,
  sharing: boolean,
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
    canvas.width = WIDTH
    canvas.height = HEIGHT
    const context = canvas.getContext('2d', { willReadFrequently: false })
    if (!context) return
    context.imageSmoothingQuality = 'medium'
    let last: Rgb[] = []
    let timer = 0

    const sample = () => {
      if (document.hidden) return
      const videos = [...(stage.current?.querySelectorAll<HTMLVideoElement>('.tile-screen') ?? [])]
        .filter((video) => video.readyState >= 2 && video.videoWidth > 0 && video.offsetParent !== null)
        .slice(0, 2)
      if (videos.length === 0) return
      try {
        const reads = videos.map((video) => {
          context.drawImage(video, 0, 0, WIDTH, HEIGHT)
          return context.getImageData(0, 0, WIDTH, HEIGHT).data
        })
        const next = (reads.length > 1 ? reads.map(averageColor) : splitSides(reads[0], WIDTH)).map(glowColor)
        if (next.length === last.length && !next.some((color, index) => isFar(last[index], color))) return
        last = next
        notify.current?.(next.map(toCss))
      } catch {
      }
    }

    const wait = () => {
      if (!document.documentElement.classList.contains(IDLE_CLASS)) return EVERY_MS
      return sharing ? IDLE_SHARING_MS : IDLE_MS
    }
    const loop = () => {
      sample()
      timer = window.setTimeout(loop, wait())
    }
    timer = window.setTimeout(loop, 300)
    const wake = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(loop, 100)
    }
    window.addEventListener('focus', wake)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', wake)
    }
  }, [stage, key, sharing])
}
