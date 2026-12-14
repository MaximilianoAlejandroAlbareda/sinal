import { describe, expect, it } from 'bun:test'
import { createMemoryStore } from '../server/store-memory.js'
import { Presence } from '../server/presence.js'
import { GROUP_INVITE_TTL_MS, GROUP_LIMIT, ROOM_LIMIT, handleGroupMessage } from '../server/groups.js'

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
  const fixedRooms = new Set<string>()
  const ana = await store.upsertUser({ googleSub: 'g-ana', email: 'ana@exemplo.com', name: 'Ana' })
  const beto = await store.upsertUser({ googleSub: 'g-beto', email: 'beto@exemplo.com', name: 'Beto' })
  const caio = await store.upsertUser({ googleSub: 'g-caio', email: 'caio@exemplo.com', name: 'Caio' })
  await store.addFriendship(ana.id, beto.id)
  return { store, presence, fixedRooms, ana, beto, caio }
}

const context = (w: { store: any; presence: any; fixedRooms: Set<string> }) => ({
  store: w.store,
  presence: w.presence,
  rooms: new Map<string, any>(),
  fixedRooms: w.fixedRooms,
})

type World = Awaited<ReturnType<typeof world>>

function online(w: World, sock: { ws: any }, userId: string) {
  w.presence.add(userId, sock.ws)
  return sock
}

async function run(sock: { ws: any }, msg: Message, w: World) {
  await handleGroupMessage(sock.ws, msg, context(w))
}

async function createGroup(w: World, sock: { ws: any }, name = 'Jogatina') {
  await run(sock, { type: 'group-create', id: 'c1', name }, w)
  return last(sock.sent, 'group-result')?.group as string
}

describe('grupos', () => {
  it('cria o grupo com uma sala Geral fixa e devolve a cor', async () => {
    const w = await world()
    const a = online(w, socket(w.ana.id), w.ana.id)

    const id = await createGroup(w, a)

    expect(last(a.sent, 'group-result')).toMatchObject({ ok: true })
    const snap = last(a.sent, 'groups')
    expect(snap?.groups).toHaveLength(1)
    expect(snap?.groups[0]).toMatchObject({ id, name: 'Jogatina', owner: true })
    expect(snap?.groups[0].color).toMatch(/^#[0-9a-f]{6}$/i)
    expect(snap?.groups[0].rooms).toHaveLength(1)
    expect(snap?.groups[0].rooms[0].name).toBe('Geral')

    const code = snap?.groups[0].rooms[0].code
    expect(w.fixedRooms.has(code)).toBe(true)
    expect(await w.store.groupRoomByCode(code)).toMatchObject({ code, groupId: id })
  })

  it('pede um nome', async () => {
    const w = await world()
    const a = online(w, socket(w.ana.id), w.ana.id)

    await run(a, { type: 'group-create', id: 'c1', name: '   ' }, w)
    await run(a, { type: 'groups' }, w)

    expect(last(a.sent, 'group-result')).toMatchObject({ ok: false })
    expect(last(a.sent, 'groups')?.groups).toHaveLength(0)
  })

  it(`para no teto de ${GROUP_LIMIT} grupos por pessoa`, async () => {
    const w = await world()
    const a = online(w, socket(w.ana.id), w.ana.id)

    for (let index = 0; index < GROUP_LIMIT; index += 1) await createGroup(w, a, `Grupo ${index}`)
    await run(a, { type: 'group-create', id: 'c9', name: 'Sobrando' }, w)

    expect(last(a.sent, 'group-result')).toMatchObject({ ok: false })
    expect(last(a.sent, 'group-result')?.message).toContain(`${GROUP_LIMIT} grupos`)
    expect(last(a.sent, 'groups')?.groups).toHaveLength(GROUP_LIMIT)
  })

  it('só o dono cria e apaga salas, e a última sala fica', async () => {
    const w = await world()
    const a = online(w, socket(w.ana.id), w.ana.id)
    const id = await createGroup(w, a)
    const geral = last(a.sent, 'groups')?.groups[0].rooms[0].code

    await run(a, { type: 'group-room-create', id: 'r1', group: id, name: 'Jogatina' }, w)
    expect(last(a.sent, 'group-result')).toMatchObject({ ok: true })
    const rooms = last(a.sent, 'groups')?.groups[0].rooms
    expect(rooms).toHaveLength(2)
    const extra = rooms[1].code
    expect(w.fixedRooms.has(extra)).toBe(true)

    const b = online(w, socket(w.beto.id), w.beto.id)
    await w.store.addGroupMember(id, w.beto.id)
    await run(b, { type: 'group-room-create', id: 'r2', group: id, name: 'Outra' }, w)
    expect(last(b.sent, 'group-result')).toMatchObject({ ok: false })

    await run(a, { type: 'group-room-delete', id: 'r3', group: id, room: extra }, w)
    expect(last(a.sent, 'groups')?.groups[0].rooms).toHaveLength(1)
    expect(w.fixedRooms.has(extra)).toBe(false)

    await run(a, { type: 'group-room-delete', id: 'r4', group: id, room: geral }, w)
    expect(last(a.sent, 'group-result')).toMatchObject({ ok: false })
    expect(last(a.sent, 'group-result')?.message).toContain('pelo menos uma sala')
  })

  it('mostra quantas pessoas há em cada sala', async () => {
    const w = await world()
    const a = online(w, socket(w.ana.id), w.ana.id)
    const b = online(w, socket(w.beto.id), w.beto.id)
    const id = await createGroup(w, a)
    await w.store.addGroupMember(id, w.beto.id)
    const geral = last(a.sent, 'groups')?.groups[0].rooms[0].code

    await run(a, { type: 'groups' }, w)
    expect(last(a.sent, 'groups')?.groups[0].rooms[0].people).toBe(0)

    w.presence.setRoom(w.ana.id, geral, 'c1')
    await run(b, { type: 'groups' }, w)
    expect(last(b.sent, 'groups')?.groups[0].rooms[0].people).toBe(1)

    w.presence.setRoom(w.beto.id, geral, 'c2')
    await run(a, { type: 'groups' }, w)
    expect(last(a.sent, 'groups')?.groups[0].rooms[0].people).toBe(2)

    w.presence.setRoom(w.beto.id, '', 'c2')
    await run(a, { type: 'groups' }, w)
    expect(last(a.sent, 'groups')?.groups[0].rooms[0].people).toBe(1)
  })

  it(`para no teto de ${ROOM_LIMIT} salas por grupo`, async () => {
    const w = await world()
    const a = online(w, socket(w.ana.id), w.ana.id)
    const id = await createGroup(w, a)

    for (let index = 1; index < ROOM_LIMIT; index += 1) {
      await run(a, { type: 'group-room-create', id: `r${index}`, group: id, name: `Sala ${index}` }, w)
    }
    await run(a, { type: 'group-room-create', id: 'r99', group: id, name: 'Sobrando' }, w)

    expect(last(a.sent, 'group-result')).toMatchObject({ ok: false })
    expect(last(a.sent, 'groups')?.groups[0].rooms).toHaveLength(ROOM_LIMIT)
  })

  it('convite chega ao amigo, vale 24 horas e entra no grupo ao aceitar', async () => {
    const w = await world()
    const a = online(w, socket(w.ana.id), w.ana.id)
    const b = online(w, socket(w.beto.id), w.beto.id)
    const id = await createGroup(w, a)

    await run(a, { type: 'group-invite', id: 'i1', group: id, to: w.beto.id }, w)

    expect(last(a.sent, 'group-result')).toMatchObject({ ok: true })
    const queue = last(b.sent, 'groups')?.incoming
    expect(queue).toHaveLength(1)
    expect(queue[0]).toMatchObject({ group: id, groupName: 'Jogatina' })
    expect(queue[0].from.name).toBe('Ana')
    expect(queue[0].expiresAt - Date.now()).toBeLessThanOrEqual(GROUP_INVITE_TTL_MS)

    await run(b, { type: 'group-invite-accept', id: 'i2' }, w)
    expect(last(b.sent, 'group-result')).toMatchObject({ ok: false })

    await run(b, { type: 'group-invite-accept', id: queue[0].id }, w)

    expect(last(b.sent, 'group-result')).toMatchObject({ ok: true, group: id })
    expect(last(b.sent, 'groups')?.groups).toHaveLength(1)
    expect(last(b.sent, 'groups')?.groups[0]).toMatchObject({ id, name: 'Jogatina', owner: false })
    expect(last(b.sent, 'groups')?.incoming).toHaveLength(0)
  })

  it('só o dono convida e só amigo do dono', async () => {
    const w = await world()
    const a = online(w, socket(w.ana.id), w.ana.id)
    const b = online(w, socket(w.beto.id), w.beto.id)
    const id = await createGroup(w, a)
    await w.store.addGroupMember(id, w.beto.id)

    await run(b, { type: 'group-invite', id: 'i1', group: id, to: w.caio.id }, w)
    expect(last(b.sent, 'group-result')).toMatchObject({ ok: false })
    expect(last(b.sent, 'group-result')?.message).toContain('dono')

    await run(a, { type: 'group-invite', id: 'i2', group: id, to: w.caio.id }, w)
    expect(last(a.sent, 'group-result')).toMatchObject({ ok: false })
    expect(last(a.sent, 'group-result')?.message).toContain('lista de amigos')

    await run(a, { type: 'group-invite', id: 'i3', group: id, to: w.beto.id }, w)
    expect(last(a.sent, 'group-result')?.message).toContain('já está no grupo')
  })

  it('convite pendente aparece só para o dono e sai quando o convidado aceita', async () => {
    const w = await world()
    const a = online(w, socket(w.ana.id), w.ana.id)
    const b = online(w, socket(w.beto.id), w.beto.id)
    const c = online(w, socket(w.caio.id), w.caio.id)
    await w.store.addFriendship(w.ana.id, w.caio.id)
    const id = await createGroup(w, a)
    await w.store.addGroupMember(id, w.beto.id)

    await run(a, { type: 'group-invite', id: 'i1', group: id, to: w.caio.id }, w)
    expect(last(a.sent, 'group-result')).toMatchObject({ ok: true })

    await run(a, { type: 'groups' }, w)
    const dono = last(a.sent, 'groups')?.groups[0]
    expect(dono.pending).toHaveLength(1)
    expect(dono.pending[0]).toMatchObject({ to: { id: w.caio.id, name: 'Caio' } })

    await run(b, { type: 'groups' }, w)
    const membro = last(b.sent, 'groups')?.groups[0]
    expect(membro.pending).toEqual([])
    expect(membro.members).toContain(w.beto.id)

    await run(c, { type: 'group-invite-accept', id: last(c.sent, 'groups')?.incoming[0].id }, w)
    expect(last(c.sent, 'group-result')).toMatchObject({ ok: true, group: id })

    await run(a, { type: 'groups' }, w)
    expect(last(a.sent, 'groups')?.groups[0].pending).toEqual([])
  })

  it('convite vencido não entra e sai da fila', async () => {
    const w = await world()
    const a = online(w, socket(w.ana.id), w.ana.id)
    const b = online(w, socket(w.beto.id), w.beto.id)
    const id = await createGroup(w, a)
    const old = await w.store.createGroupInvite({
      groupId: id,
      fromId: w.ana.id,
      toId: w.beto.id,
      createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
      expiresAt: new Date(Date.now() - 1000),
    })

    await run(b, { type: 'group-invite-accept', id: old.id }, w)

    expect(last(b.sent, 'group-result')).toMatchObject({ ok: false })
    expect(last(b.sent, 'group-result')?.message).toContain('venceu')
    expect(last(b.sent, 'groups')?.incoming).toHaveLength(0)
    expect(await w.store.isGroupMember(id, w.beto.id)).toBe(false)
  })

  it('recusar apaga o convite sem entrar', async () => {
    const w = await world()
    const a = online(w, socket(w.ana.id), w.ana.id)
    const b = online(w, socket(w.beto.id), w.beto.id)
    const id = await createGroup(w, a)
    await run(a, { type: 'group-invite', id: 'i1', group: id, to: w.beto.id }, w)
    const queued = last(b.sent, 'groups')?.incoming[0].id

    await run(b, { type: 'group-invite-decline', id: queued }, w)

    expect(last(b.sent, 'group-result')).toMatchObject({ ok: true })
    expect(last(b.sent, 'groups')?.incoming).toHaveLength(0)
    expect(await w.store.isGroupMember(id, w.beto.id)).toBe(false)
  })

  it('sem conta não cria grupo', async () => {
    const w = await world()
    const anon = socket(null)

    await run(anon, { type: 'group-create', id: 'c1', name: 'Sem conta' }, w)

    expect(last(anon.sent, 'group-result')).toMatchObject({ ok: false })
  })
})
