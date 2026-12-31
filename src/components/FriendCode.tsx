import { useState } from 'react'
import { CheckIcon, CopyIcon } from './icons'

type Props = {
  code: string
  onError?: (message: string) => void
}

export default function FriendCode({ code, onError }: Props) {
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

  return (
    <button
      type="button"
      className="code-button"
      onClick={() => void copy()}
      title="Copiar"
      aria-label={copied ? 'Código copiado' : `Copiar o código ${code}`}
    >
      {code}
      {copied ? <CheckIcon size={18} /> : <CopyIcon size={18} />}
    </button>
  )
}
