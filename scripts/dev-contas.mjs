// Abre o app com contas de teste, sem Google: um servidor local aceita os tokens
// dev:ana / dev:beto no lugar dos tokens do Google, e cada janela sobe já logada na
// sua conta (perfil próprio, ver DEV_ACCOUNT em electron/main.js).
//
//   bun scripts/dev-contas.mjs            -> janelas de Ana e Beto
//   bun scripts/dev-contas.mjs ana duda   -> as contas pedidas
//
// A interface precisa estar compilada (bun run build). Ctrl+C fecha as janelas e o
// servidor; as contas vivem só na memória deste processo.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const electronPath = require('electron')
const { startServer } = require('../server/signaling.js')
const { createMemoryStore } = require('../server/store-memory.js')

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const CONTAS = { ana: 'Ana', beto: 'Beto', caio: 'Caio', duda: 'Duda' }

const pedidas = process.argv.slice(2).map((name) => name.trim().toLowerCase()).filter(Boolean)
const contas = pedidas.length > 0 ? pedidas : ['ana', 'beto']
for (const conta of contas) {
  if (!CONTAS[conta]) {
    console.error(`Conta desconhecida: ${conta}. Use: ${Object.keys(CONTAS).join(', ')}`)
    process.exit(1)
  }
}

if (!existsSync(path.join(ROOT, 'dist', 'index.html'))) {
  console.error('Interface não compilada: rode "bun run build" antes.')
  process.exit(1)
}

const port = Number(process.env.SINAL_DEV_PORT) || 8790

// No lugar do Google: o token de teste já diz quem é a conta. O id é fixo por nome,
// então amizade e bloqueio continuam valendo enquanto o servidor estiver de pé.
const verifyIdToken = async (token) => {
  const conta = String(token || '').replace(/^dev:/, '')
  const nome = CONTAS[conta]
  if (!nome) throw new Error('Conta de teste desconhecida.')
  return { sub: `dev-${conta}`, email: `${conta}@exemplo.com`, name: nome }
}

const server = await startServer({ port, host: '127.0.0.1', store: createMemoryStore(), verifyIdToken })
const url = `ws://127.0.0.1:${port}/ws`
console.log(`Servidor de contas de teste em ${url}`)
console.log(`Contas: ${Object.entries(CONTAS).map(([chave, nome]) => `${nome} (${chave})`).join(', ')}`)

const janelas = contas.map((conta) => {
  console.log(`Abrindo a janela de ${CONTAS[conta]}...`)
  return spawn(electronPath, ['.'], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, SINAL_DEV_ACCOUNT: conta, SINAL_DEV_SIGNALING_URL: url },
  })
})

let encerrando = false
async function encerrar() {
  if (encerrando) return
  encerrando = true
  for (const janela of janelas) {
    if (!janela.killed) janela.kill()
  }
  await server.close()
  process.exit(0)
}

process.on('SIGINT', encerrar)
process.on('SIGTERM', encerrar)
