import { execSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const root = process.cwd()
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const toolsDir = join(homedir(), '.dotnet', 'tools')
process.env.PATH = `${toolsDir}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH || ''}`

function run(cmd) {
  console.log(`\n$ ${cmd}`)
  execSync(cmd, { stdio: 'inherit', cwd: root })
}

// O .env é do Vite, que o lê sozinho no build; aqui ele também é lido à mão
// porque o processo do Node não carrega o arquivo.
function readEnvFile() {
  const out = {}
  let text
  try {
    text = readFileSync(join(root, '.env'), 'utf8')
  } catch {
    return out
  }
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (match) out[match[1]] = match[2].trim().replace(/^['"]|['"]$/g, '')
  }
  return out
}

// A conta Google vai embutida no app: o ID e o secret do app "Desktop" são
// escritos num arquivo dentro do pacote antes do build. O secret do app desktop
// não é tratado como confidencial pela doc do Google (ele viaja no app de
// qualquer forma), mas o arquivo não entra no git.
function writeGoogleConfig() {
  const fileEnv = readEnvFile()
  const clientId = process.env.GOOGLE_CLIENT_ID || fileEnv.GOOGLE_CLIENT_ID || ''
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || fileEnv.GOOGLE_CLIENT_SECRET || ''
  const target = join(root, 'electron', 'google-config.json')
  if (!clientId) {
    rmSync(target, { force: true })
    console.warn('\nSem GOOGLE_CLIENT_ID no .env: o login com Google fica desligado neste build.\n')
    return
  }
  writeFileSync(target, JSON.stringify({ clientId, clientSecret }, null, 2))
  console.log(`\nConta Google configurada para ${clientId}.`)
}

writeGoogleConfig()

run('bun run build')
run('bun run package:dir')

const packId = 'com.sinal.desktop'
const packVersion = pkg.version
const packDir = 'release/win-unpacked'
const mainExe = 'Sinal.exe'
const outputDir = 'release/velopack'

rmSync(outputDir, { recursive: true, force: true })

run(
  `vpk pack --packId ${packId} --packVersion ${packVersion} --packDir ${packDir} --mainExe ${mainExe} --runtime win-x64 --outputDir ${outputDir}`,
)

console.log('\nVelopack concluído. Artefatos em release/velopack/')
console.log('Para publicar no GitHub Releases: vpk upload github --repoUrl https://github.com/MaximilianoAlejandroAlbareda/sinal --tag v' + packVersion)
