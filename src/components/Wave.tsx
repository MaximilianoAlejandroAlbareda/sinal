import { memo, type CSSProperties } from 'react'

const CYCLE_S = 4.2

function seedOf(text: string) {
  let sum = 0
  for (const char of text) sum = (sum * 31 + char.charCodeAt(0)) % 997
  return sum / 997
}

function height(index: number, count: number, seed: number) {
  const x = (index / (count - 1) - 0.5) * 2
  const envelope = Math.exp(-x * x * 2.2)
  const shape = 0.5 + 0.3 * Math.sin(index * 1.9 + seed * 6) + 0.2 * Math.sin(index * 0.73 + seed * 11)
  return 10 + 90 * envelope * (0.3 + 0.7 * shape)
}

function Wave({ seed, bars = 56, className = '' }: { seed: string; bars?: number; className?: string }) {
  const base = seedOf(seed)
  return (
    <span
      className={`wave ${className}`.trim()}
      style={{ gap: `${(62 / (bars - 1)).toFixed(3)}%` }}
      aria-hidden="true"
    >
      {Array.from({ length: bars }, (_, index) => (
        <i
          key={index}
          style={
            {
              height: `${height(index, bars, base).toFixed(0)}%`,
              '--delay': `${(-(1 - (index / bars) * 1.6 + base) * CYCLE_S - CYCLE_S).toFixed(2)}s`,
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
