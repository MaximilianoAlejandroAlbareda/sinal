import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import WebSocket from 'ws'
import { startServer } from '../server/signaling.js'
import { rolesFromLive } from '../src/lib/signaling'

// Sobe o servidor de verdade numa porta efêmera: o que se testa aqui é o contrato
// que o Room consome (join, live, peer-left, ping/pong), não a implementação interna.
let server: { close: () => Promise<void> }
let port = 0

function connect() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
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
      server = await startServer({ port, host: '127.0.0.1' })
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

    // O servidor confirma o `live` para a sala inteira, inclusive quem publicou.
    b.send({ type: 'live', live: true, video: true })
    const liveForA = await a.next()
    expect(liveForA).toMatchObject({ type: 'live', live: true, video: true, from: joinedB.self.id, name: 'Beto' })
    expect(await b.next()).toMatchObject({ type: 'live', live: true, video: true })

    b.send({ type: 'ping' })
    expect(await b.next()).toEqual({ type: 'pong' })

    b.close()
    // Quem transmitia sai: primeiro o aviso de que parou, depois a saída da sala.
    expect(await a.next()).toMatchObject({ type: 'live', live: false })
    expect(await a.next()).toMatchObject({ type: 'peer-left', id: joinedB.self.id })

    a.close()
  })

  it('recusa transmissão além do teto de três e avisa com notice', async () => {
    const clients = [connect(), connect(), connect(), connect()]
    await Promise.all(clients.map((client) => client.opened))
    for (const [index, client] of clients.entries()) {
      client.send({ type: 'join', room: 'TST2', name: `P${index}`, clientId: `c${index}`, replace: true })
      await client.next()
    }

    // Quem já estava na sala recebeu um peer-joined por quem entrou depois.
    for (let index = 0; index < clients.length; index += 1) {
      for (let later = index + 1; later < clients.length; later += 1) {
        expect((await clients[index].next()).type).toBe('peer-joined')
      }
    }

    // Cada publicação é replicada para a sala inteira (inclusive o autor).
    for (let index = 0; index < 3; index += 1) {
      clients[index].send({ type: 'live', live: true, video: true })
      for (const client of clients) await client.next()
    }

    clients[3].send({ type: 'live', live: true, video: true })
    expect(await clients[3].next()).toMatchObject({ type: 'notice', code: 'limit' })

    for (const client of clients) client.close()
  })

  it('microfone sozinho não ocupa vaga no teto de vídeo', async () => {
    const clients = [connect(), connect(), connect(), connect(), connect()]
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

    // Três transmissões com vídeo: o teto está cheio.
    for (let index = 0; index < 3; index += 1) {
      clients[index].send({ type: 'live', live: true, video: true })
      for (const client of clients) await client.next()
    }

    // Só o microfone é aceito mesmo com o teto cheio, e chega marcado sem vídeo.
    clients[3].send({ type: 'live', live: true, video: false })
    for (const client of clients) expect(await client.next()).toMatchObject({ type: 'live', live: true, video: false })

    // E não abre vaga: quem tenta vídeo continua recusado.
    clients[4].send({ type: 'live', live: true, video: true })
    expect(await clients[4].next()).toMatchObject({ type: 'notice', code: 'limit' })

    // Um vídeo sai e a vaga abre para quem estava esperando.
    clients[0].send({ type: 'live', live: false })
    for (const client of clients) await client.next()
    clients[4].send({ type: 'live', live: true, video: true })
    for (const client of clients) expect(await client.next()).toMatchObject({ type: 'live', live: true, video: true })

    for (const client of clients) client.close()
  })

  it('quem já está no microfone precisa de vaga ao ligar o vídeo', async () => {
    const clients = [connect(), connect(), connect(), connect()]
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

    for (let index = 0; index < 3; index += 1) {
      clients[index].send({ type: 'live', live: true, video: true })
      for (const client of clients) await client.next()
    }

    // Entra só no microfone, com o teto cheio.
    clients[3].send({ type: 'live', live: true, video: false })
    for (const client of clients) await client.next()

    // Liga o vídeo sem sair do ar: a vaga é checada e a recusa avisa.
    clients[3].send({ type: 'live', live: true, video: true })
    expect(await clients[3].next()).toMatchObject({ type: 'notice', code: 'limit' })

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

    // Tela encerrada, câmera e microfone no ar: `live` e `video` não mudam, então é o
    // `screen` que precisa chegar para o palco trocar para a câmera.
    a.send({ type: 'live', live: true, video: true, screen: false })
    expect(await b.next()).toMatchObject({ type: 'live', live: true, video: true, screen: false })
    expect(await a.next()).toMatchObject({ type: 'live', live: true, video: true, screen: false })

    // Quem entra depois já recebe o estado atual no retrato da sala.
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
