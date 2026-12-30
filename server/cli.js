'use strict'

const { createVerifier } = require('./auth')
const { createMemoryStore } = require('./store-memory')
const { createPgStore } = require('./store-pg')
const { telemetryFromEnv } = require('./telemetry')

const requested = Number(process.env.PORT)
const host = process.env.HOST || '0.0.0.0'

async function openStore() {
  const url = process.env.DATABASE_URL
  if (!url) {
    console.warn('Sem DATABASE_URL: contas ficam só na memória deste processo.')
    return createMemoryStore()
  }
  const store = createPgStore({ connectionString: url })
  try {
    await store.init()
    console.log('Banco conectado.')
    return store
  } catch (err) {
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
  const fixedRooms = new Set(await store.listGroupRoomCodes())
  const server = await startServer({
    port: Number.isInteger(requested) && requested > 0 ? requested : 8787,
    host,
    store,
    fixedRooms,
    verifyIdToken: createAuth(),
    telemetry: telemetryFromEnv(),
  })
  console.log(`Sinal rodando em http://${server.host}:${server.port}`)
  return server
}

main().catch((err) => {
  console.error('Não foi possível iniciar o servidor:', err.message)
  process.exit(1)
})
