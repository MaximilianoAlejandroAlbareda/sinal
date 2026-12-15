import { useState } from 'react'

type Props = {
  onSignOut?: () => Promise<void>
  label?: string
  className?: string
}

export default function SignOutButton({ onSignOut, label = 'Sair', className = 'button ghost small' }: Props) {
  const [busy, setBusy] = useState(false)

  async function run() {
    if (!onSignOut) return
    setBusy(true)
    try {
      await onSignOut()
    } finally {
      setBusy(false)
    }
  }

  return (
    <button type="button" className={className} onClick={() => void run()} disabled={busy}>
      {label}
    </button>
  )
}
