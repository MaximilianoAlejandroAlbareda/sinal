import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import WebSocket from 'ws'
import { rooms, startServer } from '../server/signaling.js'
import { createMemoryStore } from '../server/store-memory.js'
import { rolesFromLive } from '../src/lib/signaling'

let server: { close: () => Promise<void> }
let port = 0

function connect(path = '/ws') {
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
    ws,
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

beforeAll(async () => {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    port = 19000 + Math.floor(Math.random() * 800)
    try {
      server = await startServer({
        port,
        host: '127.0.0.1',
        store: createMemoryStore(),
        fixedRooms: new Set(['FIXA1']),
        verifyIdToken: async (token: string) => {
          if (token === 'token-bom') return { sub: 'google-teste', email: 'ana@exemplo.com', name: 'Ana' }
          const many = /^conta-([a-z0-9]+)$/.exec(token)
          if (!many) throw new Error('token inválido no teste')
          return { sub: `google-${many[1]}`, email: `${many[1]}@exemplo.com`, name: many[1].toUpperCase() }
        },
      })
      return
    } catch (error: any) {
      if (error?.code !== 'EADDRINUSE') throw error
    }
  }
  throw new Error('nenhuma porta livre para o teste')
})

afterAll(async () => {
  await server?.close()
})

describe('servidor de sinalização', () => {
  it('entra, replica o estado ao vivo e anuncia a saída', async () => {
    const a = connect()
    const b = connect()
    await Promise.all([a.opened, b.opened])

    a.send({ type: 'join', room: 'TST1', name: 'Ana', create: true, clientId: 'ca', replace: true })
    const joinedA = await a.next()
    expect(joinedA.type).toBe('joined')
    expect(joinedA.room.ownerId).toBe(joinedA.self.id)
    expect(joinedA.peers).toEqual([])

    b.send({ type: 'join', room: 'TST1', name: 'Beto', clientId: 'cb', replace: true })
    const joinedB = await b.next()
    expect(joinedB.peers).toHaveLength(1)
    expect(joinedB.peers[0]).toMatchObject({ name: 'Ana', client: 'ca' })
    expect(await a.next()).toMatchObject({ type: 'peer-joined', peer: { name: 'Beto' } })

    b.send({ type: 'live', live: true, video: true })
    const liveForA = await a.next()
    expect(liveForA).toMatchObject({ type: 'live', live: true, video: true, from: joinedB.self.id, name: 'Beto' })
    expect(await b.next()).toMatchObject({ type: 'live', live: true, video: true })

    b.send({ type: 'ping' })
    expect(await b.next()).toEqual({ type: 'pong' })

    b.close()
    expect(await a.next()).toMatchObject({ type: 'live', live: false })
    expect(await a.next()).toMatchObject({ type: 'peer-left', id: joinedB.self.id })

    a.close()
  })

  it('recusa transmissão além do teto de seis e avisa com notice', async () => {
    const clients = Array.from({ length: 7 }, () => connect())
    await Promise.all(clients.map((client) => client.opened))
    for (const [index, client] of clients.entries()) {
      client.send({ type: 'join', room: 'TST2', name: `P${index}`, clientId: `c${index}`, replace: true })
      await client.next()
    }

    for (let index = 0; index < clients.length; index += 1) {
      for (let later = index + 1; later < clients.length; later += 1) {
        expect((await clients[index].next()).type).toBe('peer-joined')
      }
    }

    for (let index = 0; index < 6; index += 1) {
      clients[index].send({ type: 'live', live: true, video: true })
      for (const client of clients) await client.next()
    }

    clients[6].send({ type: 'live', live: true, video: true })
    expect(await clients[6].next()).toMatchObject({
      type: 'notice',
      code: 'limit',
      message: expect.stringContaining('6'),
    })

    for (const client of clients) client.close()
  })

  it('microfone sozinho não ocupa vaga no teto de vídeo', async () => {
    const clients = Array.from({ length: 8 }, () => connect())
    await Promise.all(clients.map((client) => client.opened))
    for (const [index, client] of clients.entries()) {
      client.send({ type: 'join', room: 'TST4', name: `P${index}`, clientId: `m${index}`, replace: true })
      await client.next()
    }
    for (let index = 0; index < clients.length; index += 1) {
      for (let later = index + 1; later < clients.length; later += 1) {
        expect((await clients[index].next()).type).toBe('peer-joined')
      }
    }

    for (let index = 0; index < 6; index += 1) {
      clients[index].send({ type: 'live', live: true, video: true })
      for (const client of clients) await client.next()
    }

    clients[6].send({ type: 'live', live: true, video: false })
    for (const client of clients) expect(await client.next()).toMatchObject({ type: 'live', live: true, video: false })

    clients[7].send({ type: 'live', live: true, video: true })
    expect(await clients[7].next()).toMatchObject({ type: 'notice', code: 'limit' })

    clients[0].send({ type: 'live', live: false })
    for (const client of clients) await client.next()
    clients[7].send({ type: 'live', live: true, video: true })
    for (const client of clients) expect(await client.next()).toMatchObject({ type: 'live', live: true, video: true })

    for (const client of clients) client.close()
  })

  it('quem já está no microfone precisa de vaga ao ligar o vídeo', async () => {
    const clients = Array.from({ length: 7 }, () => connect())
    await Promise.all(clients.map((client) => client.opened))
    for (const [index, client] of clients.entries()) {
      client.send({ type: 'join', room: 'TST5', name: `Q${index}`, clientId: `v${index}`, replace: true })
      await client.next()
    }
    for (let index = 0; index < clients.length; index += 1) {
      for (let later = index + 1; later < clients.length; later += 1) {
        expect((await clients[index].next()).type).toBe('peer-joined')
      }
    }

    for (let index = 0; index < 6; index += 1) {
      clients[index].send({ type: 'live', live: true, video: true })
      for (const client of clients) await client.next()
    }

    clients[6].send({ type: 'live', live: true, video: false })
    for (const client of clients) await client.next()

    clients[6].send({ type: 'live', live: true, video: true })
    expect(await clients[6].next()).toMatchObject({ type: 'notice', code: 'limit' })

    for (const client of clients) client.close()
  })

  it('avisa quando a tela sai e a câmera continua no ar', async () => {
    const a = connect()
    const b = connect()
    await Promise.all([a.opened, b.opened])

    a.send({ type: 'join', room: 'TST6', name: 'Ana', create: true, clientId: 'sca', replace: true })
    const joinedA = await a.next()
    b.send({ type: 'join', room: 'TST6', name: 'Beto', clientId: 'scb', replace: true })
    await b.next()
    await a.next()

    a.send({ type: 'live', live: true, video: true, screen: true })
    expect(await b.next()).toMatchObject({ type: 'live', live: true, video: true, screen: true })
    expect(await a.next()).toMatchObject({ type: 'live', live: true, video: true, screen: true })

    a.send({ type: 'live', live: true, video: true, screen: false })
    expect(await b.next()).toMatchObject({ type: 'live', live: true, video: true, screen: false })
    expect(await a.next()).toMatchObject({ type: 'live', live: true, video: true, screen: false })

    const c = connect()
    await c.opened
    c.send({ type: 'join', room: 'TST6', name: 'Caio', clientId: 'scc', replace: true })
    const joinedC = await c.next()
    expect(joinedC.peers.find((peer: any) => peer.id === joinedA.self.id)).toMatchObject({
      live: true,
      video: true,
      screen: false,
    })

    for (const client of [a, b, c]) client.close()
  })

  it('a volta com o mesmo client tira a conexão antiga da sala', async () => {
    const a = connect()
    const b = connect()
    const again = connect()
    await Promise.all([a.opened, b.opened, again.opened])

    a.send({ type: 'join', room: 'TST7', name: 'Ana', create: true, clientId: 'ca', replace: true })
    const joinedA = await a.next()
    b.send({ type: 'join', room: 'TST7', name: 'Beto', clientId: 'cb', replace: true })
    await b.next()
    await a.next()

    again.send({ type: 'join', room: 'TST7', name: 'Ana', clientId: 'ca', replace: true })
    expect(await again.next()).toMatchObject({ type: 'peer-left', id: joinedA.self.id })
    const joinedAgain = await again.next()
    expect(joinedAgain.type).toBe('joined')
    expect(joinedAgain.peers.map((peer: any) => peer.client)).toEqual(['cb'])

    expect(await b.next()).toMatchObject({ type: 'peer-left', id: joinedA.self.id })
    expect(await b.next()).toMatchObject({ type: 'peer-joined', peer: { id: joinedAgain.self.id, client: 'ca' } })

    again.close()
    b.close()
  })

  it('só o criador tranca a sala', async () => {
    const owner = connect()
    const guest = connect()
    await Promise.all([owner.opened, guest.opened])
    owner.send({ type: 'join', room: 'TST3', name: 'Dono', create: true, clientId: 'co', replace: true })
    await owner.next()
    guest.send({ type: 'join', room: 'TST3', name: 'Convidado', clientId: 'cg', replace: true })
    await guest.next()
    await owner.next()

    guest.send({ type: 'lock', locked: true })
    expect(await guest.next()).toMatchObject({ type: 'notice' })

    owner.send({ type: 'lock', locked: true })
    expect(await owner.next()).toMatchObject({ type: 'lock', locked: true })
    expect(await guest.next()).toMatchObject({ type: 'lock', locked: true })

    owner.close()
    guest.close()
  })
})

describe('rolesFromLive', () => {
  it('servidor antigo não manda os campos: vídeo ao vivo e tela desconhecida', () => {
    expect(rolesFromLive({ live: true })).toStrictEqual({ video: true, screen: undefined })
  })

  it('câmera sozinha diz explicitamente que não há tela', () => {
    expect(rolesFromLive({ live: true, video: true, screen: false })).toStrictEqual({
      video: true,
      screen: false,
    })
  })

  it('tela no ar', () => {
    expect(rolesFromLive({ live: true, video: true, screen: true })).toStrictEqual({
      video: true,
      screen: true,
    })
  })

  it('fora do ar não tem vídeo nem tela', () => {
    expect(rolesFromLive({ live: false })).toStrictEqual({ video: false, screen: false })
  })
})

describe('canal da conta', () => {
  it('entra com o ID token, devolve a sessão e reconecta com ela', async () => {
    const a = connect('/presence')
    await a.opened
    a.send({ type: 'auth', idToken: 'token-bom' })
    const answer = await a.next()
    expect(answer.type).toBe('auth')
    expect(answer.user).toMatchObject({ name: 'Ana' })
    expect(answer.user.code).toHaveLength(8)
    expect(typeof answer.session).toBe('string')

    const b = connect('/presence')
    await b.opened
    b.send({ type: 'auth', session: answer.session })
    const again = await b.next()
    expect(again).toMatchObject({ type: 'auth', user: { id: answer.user.id } })
    expect(again.session).toBeUndefined()

    a.close()
    b.close()
  })

  it('o convite de amigo passa pelo canal da conta', async () => {
    const first = connect('/presence')
    const second = connect('/presence')
    await Promise.all([first.opened, second.opened])

    first.send({ type: 'auth', idToken: 'conta-f1' })
    const ana = await first.next()
    expect(await first.next()).toMatchObject({ type: 'friends', friends: [], incoming: [] })
    expect(await first.next()).toMatchObject({ type: 'groups', groups: [], incoming: [] })

    second.send({ type: 'auth', idToken: 'conta-f2' })
    const bia = await second.next()
    await second.next()
    await second.next()

    first.send({ type: 'friend-add', id: 'a1', code: bia.user.code })
    expect(await first.next()).toMatchObject({ type: 'friend-result', id: 'a1', ok: true })

    const pushed = await second.next()
    expect(pushed.type).toBe('friends')
    expect(pushed.incoming[0].user.id).toBe(ana.user.id)

    first.close()
    second.close()
  })

  it('duas contas do Google não viram a mesma conta', async () => {
    const first = connect('/presence')
    const second = connect('/presence')
    await Promise.all([first.opened, second.opened])

    first.send({ type: 'auth', idToken: 'conta-g1' })
    const ana = await first.next()
    second.send({ type: 'auth', idToken: 'conta-g2' })
    const bia = await second.next()

    expect(ana).toMatchObject({ type: 'auth', user: { name: 'G1' } })
    expect(bia).toMatchObject({ type: 'auth', user: { name: 'G2' } })
    expect(bia.user.id).not.toBe(ana.user.id)
    expect(bia.user.code).not.toBe(ana.user.code)

    const again = connect('/presence')
    await again.opened
    again.send({ type: 'auth', session: ana.session })
    expect((await again.next()).user.id).toBe(ana.user.id)

    for (const client of [first, second, again]) client.close()
  })

  it('recusa token inválido, sessão desconhecida e sessão encerrada', async () => {
    const a = connect('/presence')
    await a.opened
    a.send({ type: 'auth', idToken: 'invalido' })
    expect(await a.next()).toMatchObject({ type: 'auth-denied' })

    a.send({ type: 'auth', session: 'nao-existe' })
    expect(await a.next()).toMatchObject({ type: 'auth-denied' })

    a.send({ type: 'auth', idToken: 'token-bom' })
    const ok = await a.next()
    a.send({ type: 'logout', session: ok.session })
    a.close()

    const b = connect('/presence')
    await b.opened
    b.send({ type: 'auth', session: ok.session })
    expect(await b.next()).toMatchObject({ type: 'auth-denied' })
    b.close()
  })

  it('sala fixa do grupo continua de pé quando todos saem', async () => {
    const a = connect()
    await a.opened
    a.send({ type: 'join', room: 'FIXA1', name: 'Ana', clientId: 'f1', replace: true })
    expect((await a.next()).type).toBe('joined')
    expect(rooms.get('FIXA1')?.fixed).toBe(true)

    a.close()
    await Bun.sleep(150)

    expect(rooms.has('FIXA1')).toBe(true)
    expect(rooms.get('FIXA1')?.peers.size).toBe(0)
  })

  it('sala comum some quando todos saem', async () => {
    const a = connect()
    await a.opened
    a.send({ type: 'join', room: 'EFEM', name: 'Ana', clientId: 'e1', replace: true })
    expect((await a.next()).type).toBe('joined')

    a.close()
    await Bun.sleep(150)

    expect(rooms.has('EFEM')).toBe(false)
  })

  it('a sala continua sem conta: join, live e chat sem auth', async () => {
    const a = connect()
    await a.opened
    a.send({ type: 'join', room: 'CONT', name: 'Sem conta', create: true, clientId: 'n1', replace: true })
    expect((await a.next()).type).toBe('joined')

    a.send({ type: 'live', live: true, video: true })
    expect((await a.next()).type).toBe('live')

    a.send({ type: 'chat', text: 'oi' })
    expect((await a.next()).type).toBe('chat')

    a.close()
  })
})
