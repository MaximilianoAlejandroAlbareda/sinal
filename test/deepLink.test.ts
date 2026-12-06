import { describe, expect, it } from 'bun:test'
import { appLinkFromArgv, friendCodeFromLink, linkFromArgv, roomCodeFromLink } from '../electron/deep-link'

describe('roomCodeFromLink', () => {
  it('lê o código do link do app', () => {
    expect(roomCodeFromLink('sinal://sala/abcd')).toBe('ABCD')
    expect(roomCodeFromLink('sinal://SALA/WXYZ')).toBe('WXYZ')
  })

  it('tolera a barra final que o Windows acrescenta', () => {
    expect(roomCodeFromLink('sinal://sala/ABCD/')).toBe('ABCD')
    expect(roomCodeFromLink('sinal://sala/ABCD?host=1')).toBe('ABCD')
  })

  it('aceita o link sem "sala"', () => {
    expect(roomCodeFromLink('sinal://AB23')).toBe('AB23')
  })

  it('recusa o que não é convite', () => {
    expect(roomCodeFromLink('')).toBe(null)
    expect(roomCodeFromLink('sinal://')).toBe(null)
    expect(roomCodeFromLink('sinal://sala/AB')).toBe(null)
    expect(roomCodeFromLink('sinal://sala/ABCDEFGHI')).toBe(null)
    expect(roomCodeFromLink('https://sinal-hvsn.onrender.com/#/sala/ABCD')).toBe(null)
    expect(roomCodeFromLink('sinal://sala/AB-CD')).toBe(null)
  })
})

describe('friendCodeFromLink', () => {
  it('lê o convite de amigo', () => {
    expect(friendCodeFromLink('sinal://amigo/ABCD2345')).toBe('ABCD2345')
    expect(friendCodeFromLink('sinal://amigo/abcd2345/')).toBe('ABCD2345')
    expect(friendCodeFromLink('sinal://amigo/ABCD2345?x=1')).toBe('ABCD2345')
  })

  it('não confunde convite de amigo com convite de sala', () => {
    expect(friendCodeFromLink('sinal://sala/ABCD')).toBe(null)
    expect(friendCodeFromLink('sinal://ABCD2345')).toBe(null)
    expect(friendCodeFromLink('sinal://amigo/ABCD')).toBe(null)
    expect(friendCodeFromLink('sinal://amigo/ABCDEFGHI')).toBe(null)
    expect(friendCodeFromLink('')).toBe(null)
  })
})

describe('appLinkFromArgv', () => {
  it('separa os dois tipos de link na linha de comando', () => {
    expect(appLinkFromArgv(['C:\\Sinal\\Sinal.exe', 'sinal://sala/ABCD'])).toEqual({ kind: 'room', code: 'ABCD' })
    expect(appLinkFromArgv(['C:\\Sinal\\Sinal.exe', 'sinal://amigo/ABCD2345'])).toEqual({
      kind: 'friend',
      code: 'ABCD2345',
    })
    expect(appLinkFromArgv(['C:\\Sinal\\Sinal.exe'])).toBe(null)
  })
})

describe('linkFromArgv', () => {
  it('acha o link no meio dos argumentos da linha de comando', () => {
    expect(linkFromArgv(['C:\\Sinal\\Sinal.exe', '--', 'sinal://sala/ABCD'])).toBe('ABCD')
  })

  it('devolve null quando a abertura não veio de um link', () => {
    expect(linkFromArgv(['C:\\Sinal\\Sinal.exe', '--allow-file-access'])).toBe(null)
    expect(linkFromArgv([])).toBe(null)
  })
})
