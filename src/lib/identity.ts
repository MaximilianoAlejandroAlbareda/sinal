/**
 * Conta do Sinal: identidade do Google (id e nome) e o código de amigo, mais a
 * sessão opaca que o processo principal guarda no disco.
 *
 * O navegador não tem conta: sem `window.sinal` não há login, e a sala continua
 * funcionando pelo código. Por isso tudo aqui é do app desktop.
 */

export type Account = { id: string; name: string; code: string }

export type StoredSession = { token: string; user: Account }

function cleanAccount(value: unknown): Account | null {
  if (!value || typeof value !== 'object') return null
  const user = value as Partial<Account>
  if (typeof user.id !== 'string' || typeof user.name !== 'string') return null
  return { id: user.id, name: user.name, code: typeof user.code === 'string' ? user.code : '' }
}

/** Sessão guardada no disco; null quando não há (primeira abertura, logout). */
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
    // Sem storage a sessão vale só até fechar o app, e o login é pedido de novo.
  }
}

export async function clearSession(): Promise<void> {
  if (!window.sinal?.isDesktop) return
  try {
    await window.sinal.clearSession()
  } catch {
    // Já estava limpa.
  }
}

/** ID token do Google pelo navegador do sistema (OAuth no processo principal). */
export async function googleIdToken(): Promise<string> {
  if (!window.sinal?.isDesktop) throw new Error('Entrar com o Google só funciona no app.')
  const answer = await window.sinal.googleIdToken()
  if (!answer.ok || !answer.idToken) throw new Error(answer.error || 'Não foi possível entrar.')
  return answer.idToken
}
