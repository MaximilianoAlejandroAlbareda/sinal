'use strict'

const { createVerifier } = require('./auth')
const { createMemoryStore } = require('./store-memory')
const { createPgStore } = require('./store-pg')

const requested = Number(process.env.PORT)
// Em produção (Render, VPS) o proxy alcança o processo por outra interface, então
// o padrão é escutar em todas elas; HOST permite restringir quando necessário.
const host = process.env.HOST || '0.0.0.0'

async function openStore() {
  const url = process.env.DATABASE_URL
  if (!url) {
    // Sem banco as contas somem no restart, mas a sala continua funcionando.
    console.warn('Sem DATABASE_URL: contas ficam só na memória deste processo.')
    return createMemoryStore()
  }
  const store = createPgStore({ connectionString: url })
  try {
    await store.init()
    console.log('Banco conectado.')
    return store
  } catch (err) {
    // Banco fora do ar não pode derrubar a sala: cai para a memória e avisa.
    console.error('Banco indisponível, seguindo sem contas:', err.message)
    return createMemoryStore()
  }
}

function createAuth() {
  const clientId = process.env.GOOGLE_CLIENT_ID || ''
  if (!clientId) {
    console.warn('Sem GOOGLE_CLIENT_ID: login com Google desligado.')
    return null
  }
  return createVerifier({ clientId })
}

async function main() {
  const { startServer } = require('./signaling')
  const store = await openStore()
  const server = await startServer({
    port: Number.isInteger(requested) && requested > 0 ? requested : 8787,
    host,
    store,
    verifyIdToken: createAuth(),
  })
  console.log(`Sinal rodando em http://${server.host}:${server.port}`)
  return server
}

main().catch((err) => {
  console.error('Não foi possível iniciar o servidor:', err.message)
  process.exit(1)
})
