/**
 * Gera o ícone do app a partir da própria marca de dentro do app (as barras de
 * "onda de sinal" de src/pages/Home.tsx), para que o ícone do sistema, o atalho,
 * o instalador e a janela usem o mesmo desenho em vez do ícone padrão do Electron.
 *
 * Roda sem dependência externa: desenha em RGBA e escreve o PNG/ICO na mão.
 *   bun scripts/make-icon.mjs
 */
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'build')

// Mesma marca do app: pares [x, altura] em uma caixa de 28x28, barras de largura 2
// e cantos totalmente arredondados (rx = 1), centralizadas na vertical.
const LOGO_SIZE = 28
const BARS = [
  [1, 12],
  [5, 17],
  [9, 12],
  [13, 5],
  [17, 7],
  [21, 14],
  [25, 20],
]
const BAR_WIDTH = 2
const CENTER_Y = LOGO_SIZE / 2

const BG = [10, 12, 14] // --surface, quase preto como o app
const FG = [245, 245, 247] // --text

// A marca ocupa 22/28 do quadrado do ícone, deixando ar para o Windows desenhar
// a moldura do atalho sem cortar as barras.
const LOGO_SPAN = 22 / 28
const CORNER_RADIUS = 0.22 // raio do quadrado de fundo, proporcional ao tamanho

const SAMPLES = 4 // 4x4 amostras por pixel: antisserrilhado sem biblioteca

function insideRoundRect(x, y, rx0, ry0, rx1, ry1, r) {
  if (x < rx0 || x > rx1 || y < ry0 || y > ry1) return false
  const cx = Math.min(Math.max(x, rx0 + r), rx1 - r)
  const cy = Math.min(Math.max(y, ry0 + r), ry1 - r)
  const dx = x - cx
  const dy = y - cy
  return dx * dx + dy * dy <= r * r
}

/** Fração coberta pela marca na amostra (x, y) em unidades do quadrado 0..1. */
function logoHit(x, y) {
  const scale = LOGO_SPAN
  const origin = (1 - scale) / 2
  const ux = (x - origin) / scale
  const uy = (y - origin) / scale
  if (ux < 0 || ux > 1 || uy < 0 || uy > 1) return false
  const lx = ux * LOGO_SIZE
  const ly = uy * LOGO_SIZE
  for (const [bx, height] of BARS) {
    const top = CENTER_Y - height / 2
    if (insideRoundRect(lx, ly, bx, top, bx + BAR_WIDTH, top + height, BAR_WIDTH / 2)) return true
  }
  return false
}

function render(size) {
  const px = new Uint8Array(size * size * 4)
  const step = 1 / (size * SAMPLES)
  const total = SAMPLES * SAMPLES
  for (let py = 0; py < size; py += 1) {
    for (let pxi = 0; pxi < size; pxi += 1) {
      let bgHits = 0
      let fgHits = 0
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const x = (pxi * SAMPLES + sx + 0.5) * step
          const y = (py * SAMPLES + sy + 0.5) * step
          if (!insideRoundRect(x, y, 0, 0, 1, 1, CORNER_RADIUS)) continue
          bgHits += 1
          if (logoHit(x, y)) fgHits += 1
        }
      }
      const offset = (py * size + pxi) * 4
      if (bgHits === 0) continue
      // Cor final: barras por cima do fundo, cada camada com sua própria cobertura.
      const fg = fgHits / total
      const bg = bgHits / total
      for (let c = 0; c < 3; c += 1) {
        const mixed = BG[c] + (FG[c] - BG[c]) * (fgHits / bgHits)
        px[offset + c] = Math.round(mixed)
      }
      px[offset + 3] = Math.round(255 * bg)
      // fg é usado só para deixar claro que a cobertura das barras já entrou na cor.
      void fg
    }
  }
  return px
}

// ---------- PNG ----------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let c = 0xffffffff
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([length, body, crc])
}

function encodePng(size, rgba) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // bits por canal
  header[9] = 6 // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1))
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0 // filtro "none"
    Buffer.from(rgba.buffer, rgba.byteOffset + y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// ---------- ICO ----------

const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

function encodeIco(frames) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2) // 1 = ícone
  header.writeUInt16LE(frames.length, 4)
  const entries = []
  let offset = 6 + frames.length * 16
  for (const { size, png } of frames) {
    const entry = Buffer.alloc(16)
    entry[0] = size >= 256 ? 0 : size
    entry[1] = size >= 256 ? 0 : size
    entry[2] = 0 // paleta
    entry[3] = 0
    entry.writeUInt16LE(1, 4) // planos
    entry.writeUInt16LE(32, 6) // bits por pixel
    entry.writeUInt32LE(png.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += png.length
    entries.push(entry)
  }
  return Buffer.concat([header, ...entries, ...frames.map((frame) => frame.png)])
}

mkdirSync(outDir, { recursive: true })

const png1024 = encodePng(1024, render(1024))
writeFileSync(join(outDir, 'icon.png'), png1024)

const frames = ICO_SIZES.map((size) => ({ size, png: encodePng(size, render(size)) }))
writeFileSync(join(outDir, 'icon.ico'), encodeIco(frames))

console.log(`build/icon.png (1024x1024, ${png1024.length} bytes)`)
console.log(`build/icon.ico (${ICO_SIZES.join(', ')}, ${frames.reduce((sum, f) => sum + f.png.length, 0)} bytes)`)
