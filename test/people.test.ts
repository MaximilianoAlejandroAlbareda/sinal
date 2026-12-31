import { describe, expect, test } from 'bun:test'
import { PEOPLE_COLORS, SELF_COLOR, initial, personColor, sameName } from '../src/lib/people'
import { averageColor, isFar, toCss } from '../src/lib/ambient'

describe('cor das pessoas', () => {
  test('é a mesma para o mesmo nome, sem depender de maiúsculas ou espaços', () => {
    expect(personColor('Beto')).toBe(personColor(' beto '))
    expect(PEOPLE_COLORS).toContain(personColor('Beto'))
    expect(PEOPLE_COLORS).toContain(personColor(''))
  })

  test('não usa a cor reservada para você e distribui nomes diferentes', () => {
    expect(PEOPLE_COLORS).not.toContain(SELF_COLOR)
    const names = ['Ana', 'Beto', 'Caio', 'Duda', 'Nina', 'Rafa', 'Lia', 'Max', 'Carla', 'Léo', 'Bia', 'Igor']
    expect(new Set(names.map(personColor)).size).toBeGreaterThan(5)
  })

  test('usa a primeira letra e tolera nome vazio', () => {
    expect(initial(' élia')).toBe('É')
    expect(initial('')).toBe('?')
    expect(sameName('Nina ', 'nina')).toBe(true)
  })
})

describe('luz da tela', () => {
  test('dá mais peso às cores vivas do que ao cinza', () => {
    const [red, green] = averageColor([255, 0, 0, 255, 90, 90, 90, 255])
    expect(red).toBeGreaterThan(240)
    expect(green).toBeLessThan(10)
    expect(averageColor([])).toEqual([0, 0, 0])
  })

  test('só muda quando a cor muda de verdade', () => {
    expect(isFar(null, [1, 1, 1])).toBe(true)
    expect(isFar([10, 10, 10], [15, 12, 10])).toBe(false)
    expect(isFar([10, 10, 10], [60, 12, 10])).toBe(true)
    expect(toCss([1, 2, 3])).toBe('rgb(1 2 3)')
  })
})
