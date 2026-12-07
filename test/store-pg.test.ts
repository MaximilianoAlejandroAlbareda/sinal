import { describe, expect, it } from 'bun:test'
import { createPgStore, sslFor } from '../server/store-pg.js'

type Reply = { rows?: any[]; error?: { code?: string; constraint?: string; message?: string } } | Error

/**
 * Pool de mentira: cada query consome a próxima resposta da fila e fica registrada.
 * É o que permite ver o SQL e os parâmetros que o store monta sem banco de verdade.
 */
function fakePool(replies: Reply[] = []) {
  const calls: { sql: string; params?: any[] }[] = []
  let ended = false
  return {
    calls,
    get ended() {
      return ended
    },
    async query(sql: string, params?: any[]) {
      calls.push({ sql, params })
      const reply = replies.shift()
      if (reply === undefined) throw new Error(`query sem resposta no teste: ${sql}`)
      if (reply instanceof Error) throw reply
      if (reply.error) throw reply.error
      return { rows: reply.rows ?? [] }
    },
    async end() {
      ended = true
    },
  }
}

describe('conexão', () => {
  it('liga o TLS só quando a URL não traz sslmode', () => {
    expect(sslFor('postgresql://postgres:p@db.x.supabase.co:5432/postgres')).toEqual({ rejectUnauthorized: false })
    expect(sslFor('postgresql://postgres:p@host:5432/postgres?sslmode=require')).toBeUndefined()
    expect(sslFor('postgresql://postgres:p@host:5432/postgres?sslmode=disable')).toBeUndefined()
    expect(() => createPgStore({})).toThrow('createPgStore precisa da connection string.')
  })
})

describe('schema no boot', () => {
  it('cria as tabelas e devolve o pool', async () => {
    const pool = fakePool([{ rows: [] }])
    const store = createPgStore({ pool })

    expect(await store.init()).toBe(pool)
    expect(pool.calls[0].sql).toContain('CREATE TABLE IF NOT EXISTS users')
    expect(pool.calls[0].sql).toContain('CREATE TABLE IF NOT EXISTS sessions')
    for (const table of ['friends', 'friend_requests', 'friend_blocks', 'friend_invites', 'room_invite_sends']) {
      expect(pool.calls[0].sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`)
    }
  })

  it('deixa o erro do banco subir, para o cli cair na memória', async () => {
    const pool = fakePool([new Error('conexão recusada')])
    const store = createPgStore({ pool })
    await expect(store.init()).rejects.toThrow('conexão recusada')
  })
})

describe('amizades', () => {
  it('grava a amizade como duas linhas numa ida só', async () => {
    const pool = fakePool([{ rows: [] }])
    const store = createPgStore({ pool })

    await store.addFriendship('1', '2')

    expect(pool.calls[0].sql).toContain('INSERT INTO friends')
    expect(pool.calls[0].sql).toContain('$2, $1')
    expect(pool.calls[0].params).toEqual(['1', '2'])
  })

  it('bloqueio vale nos dois sentidos numa consulta só', async () => {
    const pool = fakePool([{ rows: [{ '?column?': 1 }] }])
    const store = createPgStore({ pool })

    expect(await store.isFriendBlocked('1', '2')).toBe(true)
    expect(pool.calls[0].sql).toContain('friend_blocks')
    expect(pool.calls[0].params).toEqual(['1', '2'])
  })

  it('pedido de amigo volta com datas em milissegundos', async () => {
    const pool = fakePool([
      {
        rows: [
          {
            id: '7',
            from_user_id: '1',
            to_user_id: '2',
            created_at: new Date(1_000),
            expires_at: new Date(2_000),
          },
        ],
      },
    ])
    const store = createPgStore({ pool })

    expect(await store.friendRequestById('7')).toEqual({
      id: '7',
      fromId: '1',
      toId: '2',
      createdAt: 1_000,
      expiresAt: 2_000,
    })
  })

  it('conta os convites da janela e registra cada envio', async () => {
    const pool = fakePool([
      { rows: [{ n: 3 }] },
      { rows: [] },
    ])
    const store = createPgStore({ pool })

    expect(await store.countFriendInvites('1', Date.now() - 60_000)).toBe(3)
    await store.recordFriendInvite('1', new Date(5_000))

    expect(pool.calls[0].sql).toContain('FROM friend_invites')
    expect(pool.calls[1].sql).toContain('INSERT INTO friend_invites')
    expect(pool.calls[1].params?.[1]).toEqual(new Date(5_000))
  })

  it('conta os envios de convite de sala e registra cada envio', async () => {
    const pool = fakePool([
      { rows: [{ n: 2 }] },
      { rows: [] },
    ])
    const store = createPgStore({ pool })

    expect(await store.countRoomInvites('1', Date.now() - 60_000)).toBe(2)
    await store.recordRoomInvite('1', new Date(6_000))

    expect(pool.calls[0].sql).toContain('FROM room_invite_sends')
    expect(pool.calls[1].sql).toContain('INSERT INTO room_invite_sends')
    expect(pool.calls[1].params?.[1]).toEqual(new Date(6_000))
  })
})

describe('contas', () => {
  it('sorteia outro código quando o sorteado já é de outra conta', async () => {
    const pool = fakePool([
      { error: { code: '23505', constraint: 'users_code_key' } },
      { rows: [{ id: '7', code: 'ABCDEFGH', name: 'Ana', email: 'ana@exemplo.com' }] },
    ])
    const store = createPgStore({ pool })

    const user = await store.upsertUser({ googleSub: 'g1', email: 'ana@exemplo.com', name: 'Ana' })

    expect(user).toMatchObject({ id: '7', code: 'ABCDEFGH' })
    expect(pool.calls).toHaveLength(2)
    expect(pool.calls[0].params?.[3]).not.toBe(pool.calls[1].params?.[3])
  })

  it('não repete a conta quando a colisão é de outra coluna', async () => {
    const pool = fakePool([{ error: { code: '23505', constraint: 'users_google_sub_key' } }])
    const store = createPgStore({ pool })

    await expect(store.upsertUser({ googleSub: 'g1', email: 'a@b', name: 'Ana' })).rejects.toThrow()
    expect(pool.calls).toHaveLength(1)
  })

  it('não repete erro que não é de código repetido', async () => {
    const pool = fakePool([{ error: { code: '42P01', message: 'relation "users" does not exist' } }])
    const store = createPgStore({ pool })

    await expect(store.upsertUser({ googleSub: 'g1', email: 'a@b', name: 'Ana' })).rejects.toThrow('does not exist')
    expect(pool.calls).toHaveLength(1)
  })
})

describe('sessões', () => {
  it('grava o hash com a validade, sem o token', async () => {
    const pool = fakePool([{ rows: [] }])
    const store = createPgStore({ pool })
    const expires = new Date('2027-01-01T00:00:00Z')

    await store.createSession('7', 'hash-da-sessao', expires)

    expect(pool.calls[0].sql).toContain('INSERT INTO sessions')
    expect(pool.calls[0].params).toEqual(['hash-da-sessao', '7', expires])
  })

  it('devolve a conta de uma sessão válida', async () => {
    const pool = fakePool([
      { rows: [{ user_id: '7' }] },
      { rows: [{ id: '7', code: 'ABCDEFGH', name: 'Ana', email: 'ana@exemplo.com' }] },
    ])
    const store = createPgStore({ pool })

    expect(await store.sessionUser('hash-da-sessao')).toMatchObject({ id: '7', code: 'ABCDEFGH' })
    expect(pool.calls[0].sql).toContain('UPDATE sessions')
    expect(pool.calls[0].sql).toContain('expires_at > now()')
    expect(pool.calls[1].sql).toContain('SELECT id, code, name, email FROM users')
  })

  it('apaga a sessão vencida na leitura em vez de deixá-la na tabela', async () => {
    const pool = fakePool([{ rows: [] }, { rows: [] }])
    const store = createPgStore({ pool })

    expect(await store.sessionUser('hash-da-sessao')).toBeNull()
    expect(pool.calls).toHaveLength(2)
    expect(pool.calls[1].sql).toContain('DELETE FROM sessions')
    expect(pool.calls[1].sql).toContain('expires_at <= now()')
  })

  it('devolve null quando a conta da sessão não existe mais', async () => {
    const pool = fakePool([{ rows: [{ user_id: '7' }] }, { rows: [] }])
    const store = createPgStore({ pool })

    expect(await store.sessionUser('hash-da-sessao')).toBeNull()
  })

  it('o logout apaga a linha e o close encerra o pool', async () => {
    const pool = fakePool([{ rows: [] }])
    const store = createPgStore({ pool })

    await store.deleteSession('hash-da-sessao')
    expect(pool.calls[0].sql).toContain('DELETE FROM sessions WHERE token_hash = $1')

    await store.close()
    expect(pool.ended).toBe(true)
  })
})
