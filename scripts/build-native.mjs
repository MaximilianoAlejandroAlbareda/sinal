import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const crateDir = join(root, 'native', 'capture')
const outDir = join(root, 'build', 'native')
const built = join(crateDir, 'target', 'release', 'sinal_capture_native.dll')
const target = join(outDir, 'sinal_capture_native.node')

if (process.platform !== 'win32') {
  console.error('A captura nativa só é compilada no Windows (x64).')
  process.exit(1)
}

const cargo = spawnSync('cargo', ['--version'], { stdio: 'ignore' })
if (cargo.error || cargo.status !== 0) {
  console.error('Rust (cargo) não encontrado. Instale o Rust com o toolchain MSVC (https://rustup.rs) e tente de novo.')
  process.exit(1)
}

const build = spawnSync('cargo', ['build', '--release', '--manifest-path', join(crateDir, 'Cargo.toml')], {
  stdio: 'inherit',
  cwd: root,
})
if (build.status !== 0) {
  console.error('Falha ao compilar o módulo nativo da captura.')
  process.exit(build.status ?? 1)
}
if (!existsSync(built)) {
  console.error(`Módulo nativo não encontrado depois do build: ${built}`)
  process.exit(1)
}

mkdirSync(outDir, { recursive: true })
copyFileSync(built, target)
console.log(`Módulo nativo pronto: ${target}`)
