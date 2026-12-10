// Rotas por hash (#/sala/CODE?host=1) e o código da sala. Ficam aqui, longe da
// renderização, porque são regras puras — e é o que os testes cobrem.

export type Route =
  | { name: 'home' }
  | { name: 'settings' }
  | { name: 'room'; code: string; host: boolean }

// Sem 0/O/1/I: o código vai ser lido em voz alta e digitado à mão.
export const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function parseHash(hash: string): Route {
  if (/^#\/config\/?$/.test(hash)) return { name: 'settings' }
  const match = hash.match(/^#\/sala\/([A-Za-z0-9]{4,8})(?:\?(.*))?$/)
  if (!match) return { name: 'home' }
  return {
    name: 'room',
    code: match[1].toUpperCase(),
    host: /(?:^|&)host=1(?:&|$)/.test(match[2] ?? ''),
  }
}

export function randomCode(random: () => number = Math.random): string {
  let code = ''
  for (let index = 0; index < 4; index += 1) {
    code += ROOM_ALPHABET[Math.floor(random() * ROOM_ALPHABET.length)]
  }
  return code
}

/** Aceita o código digitado ou um link colado ("...sala/ABCD"). */
export function extractCode(value: string): string {
  const fromLink = value.match(/sala\/([A-Za-z0-9]{4,8})/i)
  const raw = (fromLink ? fromLink[1] : value.trim()).toUpperCase().replace(/[^A-Z0-9]/g, '')
  return raw.slice(0, 8)
}
