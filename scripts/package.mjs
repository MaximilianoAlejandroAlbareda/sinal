import { execSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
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
