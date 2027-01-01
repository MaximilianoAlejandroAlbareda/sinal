import type { CSSProperties } from 'react'
import { initial, personColor } from '../lib/people'

type Props = { name: string; size?: 'sm' | 'md' | 'lg'; offline?: boolean }

export default function Avatar({ name, size = 'md', offline = false }: Props) {
  return (
    <span
      className={`avatar is-${size}${offline ? ' is-offline' : ''}`}
      style={{ '--person': personColor(name) } as CSSProperties}
      aria-hidden="true"
    >
      {initial(name)}
    </span>
  )
}
