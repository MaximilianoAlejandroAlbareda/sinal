import { describe, expect, it } from 'bun:test'
import WebSocket from 'ws'
import { rooms, startServer } from '../server/signaling.js'
import { createMemoryStore } from '../server/store-memory.js'
import { newSessionToken, sessionExpiry, sessionHash } from '../server/auth.js'

async function subir(store: any, fixedRooms: Set<string>) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const port = 20500 + Math.floor(Math.random() * 800)
    try {
      const server = await startServer({ port, host: '127.0.0.1', store, fixedRooms })
      return { port, server }
    } catch (error: any) {
      if (error?.code !== 'EADDRINUSE') throw error
    }
  }
  throw new Error('nenhuma porta livre para o teste')
}

function connect(port: number, path = '/ws') {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`)
  const queue: any[] = []
  const waiters: ((message: any) => void)[] = []
  ws.on('message', (raw) => {
    const message = JSON.parse(String(raw))
    const waiter = waiters.shift()
    if (waiter) waiter(message)
    else queue.push(message)
  })
  const opened = new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
  })
  return {
    opened,
    send: (payload: Record<string, unknown>) => ws.send(JSON.stringify(payload)),
    next: (timeout = 3000): Promise<any> =>
      new Promise((resolve, reject) => {
        if (queue.length) {
          resolve(queue.shift())
          return
        }
        const timer = setTimeout(() => reject(new Error('timeout aguardando mensagem do servidor')), timeout)
        waiters.push((message) => {
          clearTimeout(timer)
          resolve(message)
        })
      }),
    close: () => ws.close(),
  }
}

async function until(conn: ReturnType<typeof connect>, type: string) {
  for (let tries = 0; tries < 20; tries += 1) {
    const message = await conn.next()
    if (message.type === type) return message
  }
  throw new Error(`nenhuma mensagem ${type} chegou`)
}

async function mundo() {
  const store = createMemoryStore()
  const ana = await store.upsertUser({ googleSub: 'g-ana', email: 'ana@exemplo.com', name: 'Ana' })
  const beto = await store.upsertUser({ googleSub: 'g-beto', email: 'beto@exemplo.com', name: 'Beto' })
  await store.addFriendship(ana.id, beto.id)
  const group = await store.createGroup({
    ownerId: ana.id,
    name: 'Jogatina',
    color: '#5865f2',
    roomCode: 'GRP01',
  })
  const pontos = new Map([
    [ana.id, 'ana'],
    [beto.id, 'beto'],
  ])
  const tokens: Record<string, string> = {}
  for (const [id, nome] of pontos) {
    const token = newSessionToken()
    await store.createSession(id, sessionHash(token), sessionExpiry())
    tokens[nome] = token
  }
  return { store, ana, beto, group, tokens }
}

describe('sala de grupo', () => {
  it('só membro entra; sem sessão ou sem grupo volta erro', async () => {
    const w = await mundo()
    const { port, server } = await subir(w.store, new Set(await w.store.listGroupRoomCodes()))

    const anon = connect(port)
    await anon.opened
    anon.send({ type: 'join', room: 'GRP01', name: 'Anônimo', clientId: 'x1', replace: true })
    expect(await anon.next()).toMatchObject({ type: 'error' })
    anon.close()

    const fora = connect(port)
    await fora.opened
    fora.send({ type: 'join', room: 'GRP01', name: 'Beto', clientId: 'x2', replace: true, session: w.tokens.beto })
    const negado = await fora.next()
    expect(negado).toMatchObject({ type: 'error' })
    expect(negado.message).toContain('Entre no grupo')
    fora.close()

    expect(rooms.has('GRP01')).toBe(false)

    const dona = connect(port)
    await dona.opened
    dona.send({ type: 'join', room: 'GRP01', name: 'Ana', clientId: 'x3', replace: true, session: w.tokens.ana })
    expect(await dona.next()).toMatchObject({ type: 'joined' })

    dona.close()
    await Bun.sleep(150)
    await server.close()
  })

  it('mostra a ocupação da sala para os membros do grupo', async () => {
    const w = await mundo()
    await w.store.addGroupMember(w.group.id, w.beto.id)
    const { port, server } = await subir(w.store, new Set(await w.store.listGroupRoomCodes()))

    const ana = connect(port, '/presence')
    await ana.opened
    ana.send({ type: 'auth', session: w.tokens.ana })
    expect(await until(ana, 'auth')).toMatchObject({ user: { name: 'Ana' } })
    expect((await until(ana, 'groups')).groups[0].rooms[0]).toMatchObject({ code: 'GRP01', people: 0 })

    const beto = connect(port)
    await beto.opened
    beto.send({ type: 'join', room: 'GRP01', name: 'Beto', clientId: 'p1', replace: true, session: w.tokens.beto })
    expect(await beto.next()).toMatchObject({ type: 'joined' })

    const presenca = connect(port, '/presence')
    await presenca.opened
    presenca.send({ type: 'auth', session: w.tokens.beto })
    await until(presenca, 'auth')
    presenca.send({ type: 'room', code: 'GRP01', client: 'p1' })

    const entrou = (await until(ana, 'groups')).groups[0].rooms[0]
    expect(entrou).toMatchObject({ people: 1, inside: [{ name: 'Beto', live: false }] })

    presenca.send({ type: 'room', code: 'GRP01', client: 'p1', streaming: true })
    const noAr = (await until(ana, 'groups')).groups[0].rooms[0]
    expect(noAr).toMatchObject({ people: 1, inside: [{ name: 'Beto', live: true }] })

    presenca.send({ type: 'room', code: '', client: 'p1' })
    expect((await until(ana, 'groups')).groups[0].rooms[0]).toMatchObject({ people: 0, inside: [] })

    presenca.close()
    beto.close()
    ana.close()
    await Bun.sleep(150)
    await server.close()
  })

  it('a sala fixa continua de pé depois que todos saem e volta após reiniciar o servidor', async () => {
    const w = await mundo()
    const primeiro = await subir(w.store, new Set(await w.store.listGroupRoomCodes()))

    const dona = connect(primeiro.port)
    await dona.opened
    dona.send({ type: 'join', room: 'GRP01', name: 'Ana', clientId: 'r1', replace: true, session: w.tokens.ana })
    expect(await dona.next()).toMatchObject({ type: 'joined' })
    dona.close()
    await Bun.sleep(150)

    expect(rooms.get('GRP01')?.peers.size).toBe(0)
    expect(rooms.has('GRP01')).toBe(true)
    await primeiro.server.close()

    rooms.delete('GRP01')
    const segundo = await subir(w.store, new Set(await w.store.listGroupRoomCodes()))

    const fora = connect(segundo.port)
    await fora.opened
    fora.send({ type: 'join', room: 'GRP01', name: 'Beto', clientId: 'r2', replace: true, session: w.tokens.beto })
    expect(await fora.next()).toMatchObject({ type: 'error' })
    fora.close()

    const donaDeNovo = connect(segundo.port)
    await donaDeNovo.opened
    donaDeNovo.send({
      type: 'join',
      room: 'GRP01',
      name: 'Ana',
      clientId: 'r3',
      replace: true,
      session: w.tokens.ana,
    })
    expect(await donaDeNovo.next()).toMatchObject({ type: 'joined' })
    donaDeNovo.close()
    await Bun.sleep(150)

    expect(rooms.get('GRP01')?.peers.size).toBe(0)
    expect(rooms.has('GRP01')).toBe(true)
    await segundo.server.close()
  })
})
