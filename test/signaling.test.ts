import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import WebSocket from 'ws'
import { startServer } from '../server/signaling.js'
import { createMemoryStore } from '../server/store-memory.js'
import { rolesFromLive } from '../src/lib/signaling'

// Sobe o servidor de verdade numa porta efêmera: o que se testa aqui é o contrato
// que o Room consome (join, live, peer-left, ping/pong), não a implementação interna.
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
        // Conta em memória e verificador de mentira: o teste não fala com o
        // Google nem com Postgres, e o que se testa é o contrato do canal.
        store: createMemoryStore(),
        verifyIdToken: async (token: string) => {
          if (token === 'token-bom') return { sub: 'google-teste', email: 'ana@exemplo.com', name: 'Ana' }
          // `conta-<id>` dá mais de uma conta ao teste, cada uma com e-mail e nome
          // próprios: é o que mostra se o servidor distingue duas pessoas.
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

    // O PC desligou e o app voltou: mesmo client, conexão nova.
    again.send({ type: 'join', room: 'TST7', name: 'Ana', clientId: 'ca', replace: true })
    // A conexão nova vê a saída da antiga antes do próprio retrato da sala.
    expect(await again.next()).toMatchObject({ type: 'peer-left', id: joinedA.self.id })
    const joinedAgain = await again.next()
    expect(joinedAgain.type).toBe('joined')
    expect(joinedAgain.peers.map((peer: any) => peer.client)).toEqual(['cb'])

    // Quem ficou na sala vê a troca, não uma pessoa a mais.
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

    // A sessão guardada volta sozinha na reconexão, sem um login novo.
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
    // O retrato de amigos vem junto do login: a lista já chega montada.
    expect(await first.next()).toMatchObject({ type: 'friends', friends: [], incoming: [] })

    second.send({ type: 'auth', idToken: 'conta-f2' })
    const bia = await second.next()
    await second.next()

    first.send({ type: 'friend-add', id: 'a1', code: bia.user.code })
    expect(await first.next()).toMatchObject({ type: 'friend-result', id: 'a1', ok: true })

    // O retrato novo chega para quem recebeu: é o que atualiza a lista sozinha.
    const pushed = await second.next()
    expect(pushed.type).toBe('friends')
    expect(pushed.incoming[0].user.id).toBe(ana.user.id)

    first.close()
    second.close()
  })

  it('duas contas do Google não viram a mesma conta', async () => {
    // O verificador devolve `sub` e o store grava por `googleSub`; passar a
    // identidade crua deixava o campo vazio e juntava todo mundo numa conta só.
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

    // A sessão guardada continua apontando para a conta que a pediu.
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

    // A sessão encerrada não serve mais: o app cai no login de novo.
    const b = connect('/presence')
    await b.opened
    b.send({ type: 'auth', session: ok.session })
    expect(await b.next()).toMatchObject({ type: 'auth-denied' })
    b.close()
  })

  it('a sala continua sem conta: join, live e chat sem auth', async () => {
    // Garantia explícita: a conta vive no outro canal e o /ws nunca pediu login.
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
