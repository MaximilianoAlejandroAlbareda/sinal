import { memo, type CSSProperties } from 'react'

function height(index: number, count: number, factor: number) {
  const x = (index / (count - 1) - 0.5) * 2
  return 12 + 88 * Math.exp(-x * x * 1.7) * (0.32 + 0.68 * Math.abs(Math.sin(index * factor + factor * 9)))
}

function factorOf(seed: string) {
  let sum = 0
  for (const char of seed) sum = (sum * 31 + char.charCodeAt(0)) % 997
  return 0.8 + (sum / 997) * 1.4
}

function Wave({ seed, bars = 33, className = '' }: { seed: string; bars?: number; className?: string }) {
  const factor = factorOf(seed)
  return (
    <span className={`wave ${className}`.trim()} aria-hidden="true">
      {Array.from({ length: bars }, (_, index) => (
        <i
          key={index}
          style={
            {
              height: `${height(index, bars, factor).toFixed(0)}%`,
              '--beat': `${(1.5 + ((index * 7) % 9) / 8).toFixed(2)}s`,
              '--delay': `${(-((index * 5) % 11) / 6).toFixed(2)}s`,
            } as CSSProperties
          }
        />
      ))}
    </span>
  )
}

export default memo(Wave)

export function Beat() {
  return (
    <span className="beat" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  )
}
