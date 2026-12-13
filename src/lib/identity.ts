export type Account = { id: string; name: string; code: string }

export type StoredSession = { token: string; user: Account }

function cleanAccount(value: unknown): Account | null {
  if (!value || typeof value !== 'object') return null
  const user = value as Partial<Account>
  if (typeof user.id !== 'string' || typeof user.name !== 'string') return null
  return { id: user.id, name: user.name, code: typeof user.code === 'string' ? user.code : '' }
}

export async function readSession(): Promise<StoredSession | null> {
  if (!window.sinal?.isDesktop) return null
  try {
    const stored = await window.sinal.readSession()
    if (!stored || typeof stored.token !== 'string' || !stored.token) return null
    const user = cleanAccount(stored.user)
    return user ? { token: stored.token, user } : null
  } catch {
    return null
  }
}

export async function saveSession(token: string, user: Account): Promise<void> {
  if (!window.sinal?.isDesktop) return
  try {
    await window.sinal.saveSession(token, user)
  } catch {
  }
}

export async function clearSession(): Promise<void> {
  if (!window.sinal?.isDesktop) return
  try {
    await window.sinal.clearSession()
  } catch {
  }
}

export async function googleIdToken(): Promise<string> {
  if (!window.sinal?.isDesktop) throw new Error('Entrar com o Google só funciona no app.')
  const answer = await window.sinal.googleIdToken()
  if (!answer.ok || !answer.idToken) throw new Error(answer.error || 'Não foi possível entrar.')
  return answer.idToken
}
