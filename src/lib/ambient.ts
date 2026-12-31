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

export function isFar(left: Rgb | null, right: Rgb, distance = 14): boolean {
  if (!left) return true
  return left.some((value, index) => Math.abs(value - right[index]) > distance)
}

export function toCss([red, green, blue]: Rgb): string {
  return `rgb(${red} ${green} ${blue})`
}
