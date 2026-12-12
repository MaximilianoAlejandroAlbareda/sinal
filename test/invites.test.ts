import { describe, expect, it } from 'bun:test'
import { createMemoryStore } from '../server/store-memory.js'
import { Presence } from '../server/presence.js'
import { INVITE_TTL_MS, ROOM_INVITES_PER_HOUR, handleInviteMessage } from '../server/invites.js'
import { handleFriendMessage } from '../server/friends.js'

// Convite de sala: mesma abordagem dos testes de amigos — entra a mensagem e sai o
// resultado, o retrato e o aviso ao vivo. O mapa de salas é o de verdade (o mesmo que
// server/signaling.js exporta), com um participante dentro.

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

async function world() {
  const store = createMemoryStore()
  const presence = new Presence()
  const rooms = new Map<string, any>()
  const room = { code: 'ABCD', ownerId: 'p1', locked: false, peers: new Map<string, any>() }
  room.peers.set('p1', {
    id: 'p1',
    client: 'cli-ana',
    name: 'Ana na sala',
    live: false,
    video: false,
    screen: false,
    ws: {},
  })
  rooms.set('ABCD', room)

  const ana = await store.upsertUser({ googleSub: 'g-ana', email: 'ana@exemplo.com', name: 'Ana' })
  const beto = await store.upsertUser({ googleSub: 'g-beto', email: 'beto@exemplo.com', name: 'Beto' })
  await store.addFriendship(ana.id, beto.id)
  presence.setRoom(ana.id, 'ABCD', 'cli-ana')
  return { store, presence, rooms, room, ana, beto }
}

const context = (w: { store: any; presence: any; rooms: any }) => ({
  store: w.store,
  presence: w.presence,
  rooms: w.rooms,
})

async function invite(sock: { ws: any }, msg: Message, w: { store: any; presence: any; rooms: any }) {
  await handleInviteMessage(sock.ws, msg, context(w))
}

describe('convite de sala', () => {
  it('chega ao amigo com o nome que está na sala e vale 24 horas', async () => {
    const w = await world()
    const a = socket(w.ana.id)
    const b = socket(w.beto.id)
    w.presence.add(w.ana.id, a.ws)
    w.presence.add(w.beto.id, b.ws)

    await invite(a, { type: 'invite-send', id: 'p1', to: w.beto.id, room: 'ABCD' }, w)

    expect(last(a.sent, 'invite-result')).toMatchObject({ ok: true, room: 'ABCD' })
    // O nome vem da sala, não da conta: é o que o Beto já vê na transmissão.
    expect(last(b.sent, 'invite')?.invite).toMatchObject({ room: 'ABCD', fromName: 'Ana na sala' })

    const queued = last(b.sent, 'friends')?.invites[0]
    expect(queued).toMatchObject({ room: 'ABCD', fromName: 'Ana na sala' })
    expect(queued.expiresAt - Date.now()).toBeLessThanOrEqual(INVITE_TTL_MS)
    expect(queued.expiresAt - Date.now()).toBeGreaterThan(INVITE_TTL_MS - 60_000)
  })

  it('não sai de quem não está numa sala nem para quem não é amigo', async () => {
    const w = await world()
    const a = socket(w.ana.id)
    const outsider = await w.store.upsertUser({ googleSub: 'g-caio', email: 'caio@exemplo.com', name: 'Caio' })

    w.presence.setRoom(w.ana.id, '', '')
    await invite(a, { type: 'invite-send', id: 'p1', to: w.beto.id, room: 'ABCD' }, w)
    expect(last(a.sent, 'invite-result')?.message).toContain('Entre na sala')

    w.presence.setRoom(w.ana.id, 'ABCD', 'cli-ana')
    await invite(a, { type: 'invite-send', id: 'p2', to: outsider.id, room: 'ABCD' }, w)
    expect(last(a.sent, 'invite-result')?.message).toContain('lista de amigos')
  })

  it('não convida amigo que já está nesta sala', async () => {
    const w = await world()
    const a = socket(w.ana.id)
    w.presence.add(w.ana.id, a.ws)
    // Beto está na mesma sala por outra conexão: o convite não tem o que avisar.
    w.presence.setRoom(w.beto.id, 'ABCD', 'cli-beto')

    await invite(a, { type: 'invite-send', id: 'p1', to: w.beto.id, room: 'ABCD' }, w)

    expect(last(a.sent, 'invite-result')).toMatchObject({ ok: false })
    expect(last(a.sent, 'invite-result')?.message).toContain('já está nesta sala')
  })

  it('sala que não existe mais vira "já foi encerrada" e sai da fila', async () => {
    const w = await world()
    const a = socket(w.ana.id)
    const b = socket(w.beto.id)
    w.presence.add(w.ana.id, a.ws)
    w.presence.add(w.beto.id, b.ws)

    await invite(a, { type: 'invite-send', id: 'p1', to: w.beto.id, room: 'ABCD' }, w)
    const queuedId = last(b.sent, 'friends')?.invites[0].id
    // O último participante saiu: o servidor apaga a sala na hora.
    w.rooms.delete('ABCD')

    await invite(b, { type: 'invite-accept', id: queuedId }, w)

    expect(last(b.sent, 'invite-result')).toMatchObject({ ok: false, expired: true })
    expect(last(b.sent, 'invite-result')?.message).toContain('já foi encerrada')
    expect(last(b.sent, 'friends')?.invites).toHaveLength(0)
  })

  it('aceitar devolve a sala, fecha o cartão nas outras janelas e tira da fila', async () => {
    const w = await world()
    const a = socket(w.ana.id)
    const b = socket(w.beto.id)
    const bOutraJanela = socket(w.beto.id)
    w.presence.add(w.ana.id, a.ws)
    w.presence.add(w.beto.id, b.ws)
    w.presence.add(w.beto.id, bOutraJanela.ws)

    await invite(a, { type: 'invite-send', id: 'p1', to: w.beto.id, room: 'ABCD' }, w)
    const queuedId = last(b.sent, 'friends')?.invites[0].id

    await invite(b, { type: 'invite-accept', id: queuedId, room: 'ABCD' }, w)

    expect(last(b.sent, 'invite-result')).toMatchObject({ ok: true, room: 'ABCD' })
    expect(last(bOutraJanela.sent, 'invite-gone')).toMatchObject({ id: queuedId })
    expect(last(b.sent, 'friends')?.invites).toHaveLength(0)
    expect(await w.store.roomInviteById(queuedId)).toBeNull()
  })

  it('recusar apaga o convite sem entrar na sala', async () => {
    const w = await world()
    const a = socket(w.ana.id)
    const b = socket(w.beto.id)
    w.presence.add(w.ana.id, a.ws)
    w.presence.add(w.beto.id, b.ws)

    await invite(a, { type: 'invite-send', id: 'p1', to: w.beto.id, room: 'ABCD' }, w)
    const queuedId = last(b.sent, 'friends')?.invites[0].id

    await invite(b, { type: 'invite-decline', id: queuedId }, w)

    expect(last(b.sent, 'invite-result')).toMatchObject({ ok: true })
    expect(last(b.sent, 'invite-result')?.message).toContain('recusado')
    expect(await w.store.roomInviteById(queuedId)).toBeNull()
  })

  it('convite vencido não pode ser aceito nem aparece na fila', async () => {
    const w = await world()
    const b = socket(w.beto.id)
    w.presence.add(w.beto.id, b.ws)
    const expired = await w.store.createRoomInvite({
      fromId: w.ana.id,
      toId: w.beto.id,
      fromName: 'Ana na sala',
      roomCode: 'ABCD',
      createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
      expiresAt: new Date(Date.now() - 1000),
    })

    await invite(b, { type: 'invite-accept', id: expired.id }, w)
    expect(last(b.sent, 'invite-result')).toMatchObject({ ok: false })
    expect(last(b.sent, 'invite-result')?.message).toContain('venceu')

    // O retrato que o app desenha também não traz o que já venceu.
    await handleFriendMessage(b.ws, { type: 'friends' }, context(w))
    expect(last(b.sent, 'friends')?.invites).toHaveLength(0)
  })

  it('convidar de novo para a mesma sala renova o prazo em vez de duplicar', async () => {
    const w = await world()
    const a = socket(w.ana.id)
    const b = socket(w.beto.id)
    w.presence.add(w.ana.id, a.ws)
    w.presence.add(w.beto.id, b.ws)

    await invite(a, { type: 'invite-send', id: 'p1', to: w.beto.id, room: 'ABCD' }, w)
    await invite(a, { type: 'invite-send', id: 'p2', to: w.beto.id, room: 'ABCD' }, w)

    expect(last(b.sent, 'friends')?.invites).toHaveLength(1)
  })

  it('bloquear cancela o convite de sala pendente dos dois lados', async () => {
    const w = await world()
    const a = socket(w.ana.id)
    const b = socket(w.beto.id)
    w.presence.add(w.ana.id, a.ws)
    w.presence.add(w.beto.id, b.ws)

    await invite(a, { type: 'invite-send', id: 'p1', to: w.beto.id, room: 'ABCD' }, w)
    expect(last(b.sent, 'friends')?.invites).toHaveLength(1)

    await handleFriendMessage(a.ws, { type: 'friend-block', id: w.beto.id }, context(w))

    expect(last(b.sent, 'friends')?.invites).toHaveLength(0)
  })

  it('para no teto de convites de sala por hora', async () => {
    const w = await world()
    const a = socket(w.ana.id)
    w.presence.add(w.ana.id, a.ws)
    for (let index = 0; index < ROOM_INVITES_PER_HOUR; index += 1) await w.store.recordRoomInvite(w.ana.id, new Date())

    await invite(a, { type: 'invite-send', id: 'p1', to: w.beto.id, room: 'ABCD' }, w)

    expect(last(a.sent, 'invite-result')).toMatchObject({ ok: false })
    expect(last(a.sent, 'invite-result')?.message).toContain(`Limite de ${ROOM_INVITES_PER_HOUR} convites por hora`)
  })

  it('convites de sala de mais de uma hora atrás não contam', async () => {
    const w = await world()
    const a = socket(w.ana.id)
    w.presence.add(w.ana.id, a.ws)
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000)
    for (let index = 0; index < ROOM_INVITES_PER_HOUR; index += 1) await w.store.recordRoomInvite(w.ana.id, twoHoursAgo)

    await invite(a, { type: 'invite-send', id: 'p1', to: w.beto.id, room: 'ABCD' }, w)

    expect(last(a.sent, 'invite-result')).toMatchObject({ ok: true })
  })

  it('sem conta não convida', async () => {
    const w = await world()
    const anon = socket(null)

    await invite(anon, { type: 'invite-send', id: 'p1', to: w.beto.id, room: 'ABCD' }, w)

    expect(last(anon.sent, 'invite-result')).toMatchObject({ ok: false })
  })
})
