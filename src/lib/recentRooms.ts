const RECENT_KEY = 'sinal:salas-recentes'
const RECENT_MAX = 4

export function readRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    const list: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(list)) return []
    return list.filter((item): item is string => typeof item === 'string').slice(0, RECENT_MAX)
  } catch {
    return []
  }
}

export function writeRecent(list: string[]): string[] {
  const next = list.slice(0, RECENT_MAX)
  localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  return next
}
