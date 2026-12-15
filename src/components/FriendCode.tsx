import { useState } from 'react'
import type { CSSProperties } from 'react'

type Props = {
  code: string
  variant?: 'card' | 'panel'
  style?: CSSProperties
  onError?: (message: string) => void
}

export default function FriendCode({ code, variant = 'card', style, onError }: Props) {
  const [copied, setCopied] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      onError?.('Não foi possível copiar o código.')
    }
  }

  const button = (
    <button type="button" className="button ghost small" onClick={() => void copy()}>
      {copied ? 'Copiado' : 'Copiar'}
    </button>
  )

  if (variant === 'panel') {
    return (
      <div className="p-code" style={style}>
        <code>{code}</code>
        {button}
      </div>
    )
  }

  return (
    <div className="friend-code">
      <span className="friend-code-value">{code}</span>
      {button}
    </div>
  )
}
