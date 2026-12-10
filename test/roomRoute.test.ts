import { describe, expect, it } from 'bun:test'
import { extractCode, parseHash, randomCode } from '../src/lib/roomRoute'

describe('parseHash', () => {
  it('abre a sala com o código em maiúsculas', () => {
    expect(parseHash('#/sala/abcd')).toEqual({ name: 'room', code: 'ABCD', host: false })
  })

  it('abre as configurações em #/config', () => {
    expect(parseHash('#/config')).toEqual({ name: 'settings' })
    expect(parseHash('#/config/')).toEqual({ name: 'settings' })
    expect(parseHash('#/configuracao')).toEqual({ name: 'home' })
  })

  it('reconhece o criador apenas com host=1', () => {
    expect(parseHash('#/sala/ABCD?host=1')).toEqual({ name: 'room', code: 'ABCD', host: true })
    expect(parseHash('#/sala/ABCD?host=0')).toEqual({ name: 'room', code: 'ABCD', host: false })
    expect(parseHash('#/sala/ABCD?foo=1&host=1')).toEqual({ name: 'room', code: 'ABCD', host: true })
  })

  it('cai na tela inicial para hash vazio, inválido ou código curto', () => {
    expect(parseHash('')).toEqual({ name: 'home' })
    expect(parseHash('#/')).toEqual({ name: 'home' })
    expect(parseHash('#/sala/AB')).toEqual({ name: 'home' })
    expect(parseHash('#/sala/ABCDEFGHI')).toEqual({ name: 'home' })
  })
})

describe('extractCode', () => {
  it('normaliza o código digitado', () => {
    expect(extractCode(' ab-cd ')).toBe('ABCD')
  })

  it('aceita o link colado', () => {
    expect(extractCode('http://192.168.1.4:8787/#/sala/WXYZ')).toBe('WXYZ')
  })

  it('corta em 8 caracteres', () => {
    expect(extractCode('abcdefghij')).toBe('ABCDEFGH')
  })
})

describe('randomCode', () => {
  it('usa só caracteres não ambíguos', () => {
    for (let index = 0; index < 50; index += 1) {
      expect(randomCode()).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/)
    }
  })

  it('é determinístico com o gerador injetado', () => {
    expect(randomCode(() => 0)).toBe('AAAA')
    expect(randomCode(() => 0.999999)).toBe('9999')
  })
})
