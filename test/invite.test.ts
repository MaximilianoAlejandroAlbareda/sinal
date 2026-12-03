import { describe, expect, it } from 'bun:test'
import { appInviteLink } from '../src/lib/invite'
import { roomCodeFromLink } from '../electron/deep-link'
import { ROOM_ALPHABET, randomCode } from '../src/lib/roomRoute'

describe('appInviteLink', () => {
  it('monta o link que o app abre', () => {
    expect(appInviteLink('ABCD')).toBe('sinal://sala/ABCD')
    expect(appInviteLink(' abcd ')).toBe('sinal://sala/ABCD')
  })

  it('o app lê de volta o código do convite', () => {
    for (let index = 0; index < 20; index += 1) {
      const code = randomCode()
      expect(roomCodeFromLink(appInviteLink(code))).toBe(code)
    }
  })

  it('todo o alfabeto de códigos passa pelo parser', () => {
    for (const letter of ROOM_ALPHABET) {
      const code = `${letter}${letter}${letter}${letter}`
      expect(roomCodeFromLink(appInviteLink(code))).toBe(code)
    }
  })
})
