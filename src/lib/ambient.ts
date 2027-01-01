export type Rgb = [number, number, number]

export function averageColor(pixels: ArrayLike<number>): Rgb {
  let red = 0
  let green = 0
  let blue = 0
  let total = 0
  for (let index = 0; index + 3 < pixels.length; index += 4) {
    const high = Math.max(pixels[index], pixels[index + 1], pixels[index + 2])
    const low = Math.min(pixels[index], pixels[index + 1], pixels[index + 2])
    const weight = 1 + (high - low)
    red += pixels[index] * weight
    green += pixels[index + 1] * weight
    blue += pixels[index + 2] * weight
    total += weight
  }
  if (!total) return [0, 0, 0]
  return [Math.round(red / total), Math.round(green / total), Math.round(blue / total)]
}

export function splitSides(pixels: ArrayLike<number>, width: number): [Rgb, Rgb] {
  const left: number[] = []
  const right: number[] = []
  for (let index = 0; index + 3 < pixels.length; index += 4) {
    const side = (index / 4) % width < width / 2 ? left : right
    side.push(pixels[index], pixels[index + 1], pixels[index + 2], pixels[index + 3])
  }
  return [averageColor(left), averageColor(right)]
}

export function glowColor(color: Rgb): Rgb {
  const high = Math.max(...color)
  if (!high) return color
  const scale = (255 * (high / 255) ** 0.6) / high
  return color.map((value) => Math.min(255, Math.round(value * scale))) as Rgb
}

export function isFar(left: Rgb | null, right: Rgb, distance = 8): boolean {
  if (!left) return true
  return left.some((value, index) => Math.abs(value - right[index]) > distance)
}

export function toCss([red, green, blue]: Rgb): string {
  return `rgb(${red} ${green} ${blue})`
}
