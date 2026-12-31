export const SELF_COLOR = '#c4b5fd'

export const PEOPLE_COLORS = [
  '#ffb27a',
  '#7ce7dc',
  '#f7a8c4',
  '#9cc8ff',
  '#bfe58a',
  '#f5d77a',
  '#ff9c94',
  '#8fe3a8',
  '#e7aef2',
  '#86d5f5',
]

export function personColor(name: string): string {
  const clean = name.trim().toLocaleLowerCase('pt-BR')
  let hash = 2166136261
  for (let index = 0; index < clean.length; index += 1) {
    hash = Math.imul(hash ^ clean.charCodeAt(index), 16777619)
  }
  hash ^= hash >>> 15
  return PEOPLE_COLORS[(hash >>> 0) % PEOPLE_COLORS.length]
}

export function initial(name: string): string {
  return [...name.trim()][0]?.toLocaleUpperCase('pt-BR') ?? '?'
}

export function sameName(left: string, right: string): boolean {
  return left.trim().toLocaleLowerCase('pt-BR') === right.trim().toLocaleLowerCase('pt-BR')
}
