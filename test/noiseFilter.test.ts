import { describe, expect, it } from 'bun:test'
import { createNoiseState, markNoise, NOISE_COLUMNS, NOISE_ROWS, stepSlowFrames } from '../src/lib/noiseFilter'

const TILES = NOISE_COLUMNS * NOISE_ROWS

function samples(detail: number, level: number, tiles = TILES) {
  const data = new Uint8Array(TILES * 8)
  for (let tile = 0; tile < tiles; tile += 1) {
    data[tile * 4] = detail
    data.fill(level, (TILES + tile) * 4, (TILES + tile + 1) * 4)
  }
  return data
}

describe('ruído na imagem', () => {
  it('marca blocos detalhados que mudam de um quadro para o outro', () => {
    const state = createNoiseState()
    expect(markNoise(samples(240, 0), state, 0)).toBeNull()
    const mask = markNoise(samples(240, 90), state, 33)
    expect(mask?.every((value) => value === 255)).toBe(true)
  })

  it('não marca texto parado nem cena lisa em movimento', () => {
    const state = createNoiseState()
    markNoise(samples(240, 50), state, 0)
    expect(markNoise(samples(240, 50), state, 33)).toBeNull()
    const smooth = createNoiseState()
    markNoise(samples(60, 0), smooth, 0)
    expect(markNoise(samples(60, 90), smooth, 33)).toBeNull()
  })

  it('ignora ruído que ocupa pouca área', () => {
    const state = createNoiseState()
    markNoise(samples(240, 0, 80), state, 0)
    expect(markNoise(samples(240, 90, 80), state, 33)).toBeNull()
  })

  it('mantém o ruído pausado suave e libera a cena seguinte', () => {
    const state = createNoiseState()
    markNoise(samples(240, 0), state, 0)
    markNoise(samples(240, 90), state, 33)
    expect(markNoise(samples(240, 90), state, 1000)).not.toBeNull()
    expect(markNoise(samples(20, 10), state, 1033)).not.toBeNull()
    expect(markNoise(samples(20, 15), state, 1150)).toBeNull()
  })

  it('deixa de fora um bloco isolado', () => {
    const state = createNoiseState()
    const noisy = (level: number) => {
      const data = samples(240, level, NOISE_COLUMNS * 6)
      const alone = TILES - 1
      data[alone * 4] = 240
      data.fill(level, (TILES + alone) * 4, (TILES + alone + 1) * 4)
      return data
    }
    markNoise(noisy(0), state, 0)
    const mask = markNoise(noisy(90), state, 33)
    expect(mask?.[0]).toBe(255)
    expect(mask?.[TILES - 1]).toBe(0)
  })

  it('desliga quando a placa fica lenta por muitos quadros seguidos', () => {
    let count = 0
    for (let frame = 0; frame < 59; frame += 1) {
      const pace = stepSlowFrames(count, 12)
      expect(pace.stop).toBe(false)
      count = pace.count
    }
    expect(stepSlowFrames(count, 2)).toEqual({ count: 0, stop: false })
    expect(stepSlowFrames(count, 12).stop).toBe(true)
  })
})
