export const ACCENT = '#c4b5fd'

export const PEOPLE_COLORS = [
  '#ff9488',
  '#ffb070',
  '#f7d774',
  '#c8e86f',
  '#83e39a',
  '#6fe3cf',
  '#74d6fb',
  '#8fb4ff',
  '#b9a5ff',
  '#dd9ff5',
  '#ff9fd0',
  '#ff86a4',
]

export function personColor(name: string): string {
  const clean = name.trim().toLocaleLowerCase('pt-BR')
  let hash = 2166137002
  for (let index = 0; index < clean.length; index += 1) {
    hash = Math.imul(hash ^ clean.charCodeAt(index), 16777619)
  }
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b)
  hash ^= hash >>> 13
  return PEOPLE_COLORS[(hash >>> 0) % PEOPLE_COLORS.length]
}

export function initial(name: string): string {
  return [...name.trim()][0]?.toLocaleUpperCase('pt-BR') ?? '?'
}

export function sameName(left: string, right: string): boolean {
  return left.trim().toLocaleLowerCase('pt-BR') === right.trim().toLocaleLowerCase('pt-BR')
}
