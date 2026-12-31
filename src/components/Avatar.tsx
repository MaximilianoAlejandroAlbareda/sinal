import type { CSSProperties } from 'react'
import { SELF_COLOR, initial, personColor } from '../lib/people'

type Props = { name: string; self?: boolean; size?: 'sm' | 'md' | 'lg'; offline?: boolean }

export default function Avatar({ name, self = false, size = 'md', offline = false }: Props) {
  const color = self ? SELF_COLOR : personColor(name)
  return (
    <span
      className={`avatar is-${size}${offline ? ' is-offline' : ''}`}
      style={{ '--person': color } as CSSProperties}
      aria-hidden="true"
    >
      {initial(name)}
    </span>
  )
}
