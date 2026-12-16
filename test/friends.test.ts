import { describe, expect, it } from 'bun:test'
import { createMemoryStore } from '../server/store-memory.js'
import { Presence } from '../server/presence.js'
import { INVITES_PER_HOUR, REQUEST_TTL_MS, friendsSnapshot, handleFriendMessage } from '../server/friends.js'

type Message = Record<string, any>

function socket(userId: string | null = null) {
  const sent: Message[] = []
  const ws = {
    readyState: 1,
    OPEN: 1,
    userId,
    send: (raw: string) => sent.push(JSON.parse(raw)),
  }
  return { ws, sent }
}

function last(sent: Message[], type: string): Message | undefined {
  return [...sent].reverse().find((message) => message.type === type)
}

async function say(sock: { ws: any }, msg: Message, store: any, presence: any) {
  await handleFriendMessage(sock.ws, msg, { store, presence })
}

async function world() {
  const store = createMemoryStore()
  const presence = new Presence()
  const ana = await store.upsertUser({ googleSub: 'g-ana', email: 'ana@exemplo.com', name: 'Ana' })
  const beto = await store.upsertUser({ googleSub: 'g-beto', email: 'beto@exemplo.com', name: 'Beto' })
  return { store, presence, ana, beto }
}

describe('convite por código', () => {
  it('o código do amigo vira convite visível para os dois', async () => {
    const { store, presence, ana, beto } = await world()
    const a = socket(ana.id)
    const b = socket(beto.id)
    presence.add(ana.id, a.ws)
    presence.add(beto.id, b.ws)

    await say(a, { type: 'friend-add', id: 'p1', code: ` ${beto.code.toLowerCase()} ` }, store, presence)

    expect(last(a.sent, 'friend-result')).toMatchObject({ ok: true })
    expect(last(a.sent, 'friends')?.outgoing[0].user.name).toBe('Beto')
    expect(last(b.sent, 'friends')?.incoming[0].user.name).toBe('Ana')
  })

  it('recusa código desconhecido, o próprio código e convite repetido', async () => {
    const { store, presence, ana, beto } = await world()
    const a = socket(ana.id)

    await say(a, { type: 'friend-add', id: 'p1', code: 'ZZZZZZZZ' }, store, presence)
    expect(last(a.sent, 'friend-result')).toMatchObject({ ok: false })

    await say(a, { type: 'friend-add', id: 'p2', code: ana.code }, store, presence)
    expect(last(a.sent, 'friend-result')?.message).toContain('próprio código')

    await say(a, { type: 'friend-add', id: 'p3', code: beto.code }, store, presence)
    await say(a, { type: 'friend-add', id: 'p4', code: beto.code }, store, presence)
    expect(last(a.sent, 'friend-result')?.message).toContain('Convite já enviado')
  })

  it('avisa quando é o outro que já convidou', async () => {
    const { store, presence, ana, beto } = await world()
    const a = socket(ana.id)
    const b = socket(beto.id)

    await say(b, { type: 'friend-add', id: 'p1', code: ana.code }, store, presence)
    await say(a, { type: 'friend-add', id: 'p2', code: beto.code }, store, presence)

    expect(last(a.sent, 'friend-result')?.message).toContain('já mandou um convite')
  })

  it('quem não entrou na conta não usa amigos', async () => {
    const { store, presence } = await world()
    const anon = socket(null)

    await say(anon, { type: 'friends' }, store, presence)

    expect(last(anon.sent, 'friend-result')).toMatchObject({ ok: false })
  })
})

describe('fila de 24 horas', () => {
  it('o convite nasce com 24 horas de validade', async () => {
    const { store, presence, ana, beto } = await world()
    const a = socket(ana.id)
    presence.add(ana.id, a.ws)

    await say(a, { type: 'friend-add', id: 'p1', code: beto.code }, store, presence)

    const sent = last(a.sent, 'friends')?.outgoing[0]
    expect(sent.expiresAt - Date.now()).toBeLessThanOrEqual(REQUEST_TTL_MS)
    expect(sent.expiresAt - Date.now()).toBeGreaterThan(REQUEST_TTL_MS - 60_000)
  })

  it('convite vencido não aparece nem pode ser aceito', async () => {
    const { store, presence, ana, beto } = await world()
    const request = await store.createFriendRequest(ana.id, beto.id, new Date(Date.now() - 1000))
    const b = socket(beto.id)

    await say(b, { type: 'friends' }, store, presence)
    expect(last(b.sent, 'friends')?.incoming).toHaveLength(0)

    await say(b, { type: 'friend-accept', id: request.id }, store, presence)
    expect(last(b.sent, 'friend-result')).toMatchObject({ ok: false })
    expect(await store.areFriends(ana.id, beto.id)).toBe(false)
  })
})

describe('limite de 20 convites por hora', () => {
  it('o 21º convite da mesma hora é recusado', async () => {
    const { store, presence, ana } = await world()
    const a = socket(ana.id)

    for (let index = 0; index < INVITES_PER_HOUR; index += 1) {
      const target = await store.upsertUser({
        googleSub: `g-${index}`,
        email: `p${index}@exemplo.com`,
        name: `Pessoa ${index}`,
      })
      await say(a, { type: 'friend-add', id: `p${index}`, code: target.code }, store, presence)
      expect(last(a.sent, 'friend-result')).toMatchObject({ ok: true })
    }

    const extra = await store.upsertUser({ googleSub: 'g-extra', email: 'extra@exemplo.com', name: 'Extra' })
    await say(a, { type: 'friend-add', id: 'p-extra', code: extra.code }, store, presence)

    expect(last(a.sent, 'friend-result')).toMatchObject({ ok: false })
    expect(last(a.sent, 'friend-result')?.message).toContain('20 convites por hora')
  })

  it('convites de mais de uma hora atrás não contam', async () => {
    const { store, presence, ana, beto } = await world()
    const a = socket(ana.id)
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000)
    for (let index = 0; index < INVITES_PER_HOUR; index += 1) await store.recordFriendInvite(ana.id, twoHoursAgo)

    await say(a, { type: 'friend-add', id: 'p1', code: beto.code }, store, presence)

    expect(last(a.sent, 'friend-result')).toMatchObject({ ok: true })
  })
})

describe('aceite e recusa', () => {
  it('aceitar cria a amizade dos dois lados e tira o convite da fila', async () => {
    const { store, presence, ana, beto } = await world()
    const a = socket(ana.id)
    const b = socket(beto.id)
    presence.add(ana.id, a.ws)
    presence.add(beto.id, b.ws)

    await say(a, { type: 'friend-add', id: 'p1', code: beto.code }, store, presence)
    const requestId = last(b.sent, 'friends')?.incoming[0].id
    await say(b, { type: 'friend-accept', id: requestId }, store, presence)

    expect(last(b.sent, 'friend-result')).toMatchObject({ ok: true })
    expect(await store.areFriends(ana.id, beto.id)).toBe(true)
    expect(await store.areFriends(beto.id, ana.id)).toBe(true)

    const forBeto = last(b.sent, 'friends')
    expect(forBeto?.friends[0]).toMatchObject({ name: 'Ana', online: true })
    expect(forBeto?.incoming).toHaveLength(0)

    const forAna = last(a.sent, 'friends')
    expect(forAna?.friends[0]).toMatchObject({ name: 'Beto', online: true })
    expect(forAna?.outgoing).toHaveLength(0)
  })

  it('recusar apaga o convite e não cria amizade', async () => {
    const { store, presence, ana, beto } = await world()
    const a = socket(ana.id)
    const b = socket(beto.id)
    presence.add(ana.id, a.ws)
    presence.add(beto.id, b.ws)

    await say(a, { type: 'friend-add', id: 'p1', code: beto.code }, store, presence)
    const requestId = last(b.sent, 'friends')?.incoming[0].id
    await say(b, { type: 'friend-decline', id: requestId }, store, presence)

    expect(last(b.sent, 'friend-result')).toMatchObject({ ok: true })
    expect(await store.areFriends(ana.id, beto.id)).toBe(false)
    expect(await store.incomingFriendRequests(beto.id)).toHaveLength(0)
  })
})

describe('presença ao vivo', () => {
  it('mostra a sala em que o amigo está transmitindo e avisa quando muda', async () => {
    const { store, presence, ana, beto } = await world()
    const a = socket(ana.id)
    const b = socket(beto.id)
    presence.add(ana.id, a.ws)
    presence.add(beto.id, b.ws)
    await say(a, { type: 'friend-add', id: 'p1', code: beto.code }, store, presence)
    await say(b, { type: 'friend-accept', id: last(b.sent, 'friends')?.incoming[0].id }, store, presence)

    const live: string[] = []
    presence.onLiveChange = (userId: string) => live.push(userId)

    expect((await friendsSnapshot(store, presence, beto.id)).friends[0]).toMatchObject({ streaming: null })

    presence.setRoom(ana.id, 'ABCD', 'cli-ana', true)
    expect(live).toEqual([ana.id])
    expect((await friendsSnapshot(store, presence, beto.id)).friends[0]).toMatchObject({
      name: 'Ana',
      streaming: 'ABCD',
    })

    presence.setRoom(ana.id, 'ABCD', 'cli-ana', false)
    expect(live).toEqual([ana.id, ana.id])
    expect((await friendsSnapshot(store, presence, beto.id)).friends[0].streaming).toBeNull()

    presence.setRoom(ana.id, '', 'cli-ana', true)
    expect(live).toEqual([ana.id, ana.id])
  })
})

describe('remover amigo', () => {
  async function pair() {
    const world1 = await world()
    const a = socket(world1.ana.id)
    const b = socket(world1.beto.id)
    world1.presence.add(world1.ana.id, a.ws)
    world1.presence.add(world1.beto.id, b.ws)
    await say(a, { type: 'friend-add', id: 'p1', code: world1.beto.code }, world1.store, world1.presence)
    await say(b, { type: 'friend-accept', id: last(b.sent, 'friends')?.incoming[0].id }, world1.store, world1.presence)
    return { ...world1, a, b }
  }

  it('desfaz a amizade dos dois lados sem bloquear', async () => {
    const { store, presence, ana, beto, a, b } = await pair()
    expect(await store.areFriends(ana.id, beto.id)).toBe(true)

    await say(a, { type: 'friend-remove', id: beto.id }, store, presence)

    expect(last(a.sent, 'friend-result')).toMatchObject({ ok: true })
    expect(last(a.sent, 'friend-result')?.message).toContain('saiu da sua lista')
    expect(await store.areFriends(ana.id, beto.id)).toBe(false)
    expect(await store.areFriends(beto.id, ana.id)).toBe(false)
    expect(await store.isFriendBlocked(ana.id, beto.id)).toBe(false)
    expect(last(a.sent, 'friends')?.friends).toHaveLength(0)
    expect(last(a.sent, 'friends')?.blocked).toHaveLength(0)
    expect(last(b.sent, 'friends')?.friends).toHaveLength(0)
  })

  it('quem foi removido pode ser convidado de novo', async () => {
    const { store, presence, beto, a } = await pair()

    await say(a, { type: 'friend-remove', id: beto.id }, store, presence)
    await say(a, { type: 'friend-add', id: 'p2', code: beto.code }, store, presence)

    expect(last(a.sent, 'friend-result')).toMatchObject({ ok: true })
    expect(last(a.sent, 'friends')?.outgoing[0].user.name).toBe('Beto')
  })

  it('remover quem não está mais na lista responde sem criar bloqueio', async () => {
    const { store, presence, ana, beto, a } = await pair()

    await say(a, { type: 'friend-remove', id: beto.id }, store, presence)
    await say(a, { type: 'friend-remove', id: beto.id }, store, presence)

    expect(last(a.sent, 'friend-result')).toMatchObject({ ok: true })
    expect(last(a.sent, 'friend-result')?.message).toContain('não está mais')
    expect(await store.isFriendBlocked(ana.id, beto.id)).toBe(false)
  })
})

describe('bloqueio', () => {
  it('bloquear derruba a amizade e o convite pendente dos dois lados', async () => {
    const { store, presence, ana, beto } = await world()
    const a = socket(ana.id)
    const b = socket(beto.id)
    presence.add(ana.id, a.ws)
    presence.add(beto.id, b.ws)

    await say(a, { type: 'friend-add', id: 'p1', code: beto.code }, store, presence)
    await say(b, { type: 'friend-accept', id: last(b.sent, 'friends')?.incoming[0].id }, store, presence)
    expect(await store.areFriends(ana.id, beto.id)).toBe(true)

    await say(a, { type: 'friend-block', id: beto.id }, store, presence)

    expect(last(a.sent, 'friend-result')).toMatchObject({ ok: true })
    expect(await store.areFriends(ana.id, beto.id)).toBe(false)
    expect(last(a.sent, 'friends')?.friends).toHaveLength(0)
    expect(last(b.sent, 'friends')?.friends).toHaveLength(0)
    expect(last(a.sent, 'friends')?.blocked[0]).toMatchObject({ name: 'Beto' })
  })

  it('o bloqueio vale para os dois sentidos até ser desfeito', async () => {
    const { store, presence, ana, beto } = await world()
    const a = socket(ana.id)
    const b = socket(beto.id)

    await say(a, { type: 'friend-block', id: beto.id }, store, presence)

    await say(b, { type: 'friend-add', id: 'p1', code: ana.code }, store, presence)
    expect(last(b.sent, 'friend-result')).toMatchObject({ ok: false })

    await say(a, { type: 'friend-add', id: 'p2', code: beto.code }, store, presence)
    expect(last(a.sent, 'friend-result')).toMatchObject({ ok: false })

    await say(a, { type: 'friend-unblock', id: beto.id }, store, presence)
    await say(b, { type: 'friend-add', id: 'p3', code: ana.code }, store, presence)
    expect(last(b.sent, 'friend-result')).toMatchObject({ ok: true })
  })

  it('bloquear não apaga a conta bloqueada nem avisa de quem bloqueou', async () => {
    const { store, presence, ana, beto } = await world()
    const a = socket(ana.id)
    const b = socket(beto.id)
    presence.add(beto.id, b.ws)

    await say(a, { type: 'friend-block', id: beto.id }, store, presence)

    expect(await store.userById(beto.id)).not.toBeNull()
    expect(last(b.sent, 'friend-result')).toBeUndefined()
    expect(last(b.sent, 'friends')?.friends).toHaveLength(0)
  })
})
