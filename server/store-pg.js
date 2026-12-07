'use strict'

const { Pool } = require('pg')
const { FRIEND_CODE_LENGTH, randomCode } = require('./store')

// Contas, sessões e amizades no mesmo CREATE TABLE IF NOT EXISTS do boot, sem
// migração manual. `friends` guarda a amizade como duas linhas (uma por lado), o que
// deixa a lista de cada conta ser um SELECT simples; `friend_requests` é a fila de 24
// horas e `friend_invites` só registra envios, para o teto por hora não depender de
// pedidos que já foram aceitos ou apagados.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id bigserial PRIMARY KEY,
  google_sub text NOT NULL UNIQUE,
  email text NOT NULL,
  name text NOT NULL,
  code text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS friends (
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, friend_id),
  CONSTRAINT friends_nao_e_voce CHECK (user_id <> friend_id)
);
CREATE TABLE IF NOT EXISTS friend_requests (
  id bigserial PRIMARY KEY,
  from_user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  UNIQUE (from_user_id, to_user_id),
  CONSTRAINT friend_requests_nao_e_voce CHECK (from_user_id <> to_user_id)
);
CREATE TABLE IF NOT EXISTS friend_blocks (
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, blocked_id),
  CONSTRAINT friend_blocks_nao_e_voce CHECK (user_id <> blocked_id)
);
CREATE TABLE IF NOT EXISTS friend_invites (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS friend_invites_por_hora ON friend_invites (user_id, created_at);
CREATE TABLE IF NOT EXISTS room_invites (
  id bigserial PRIMARY KEY,
  from_user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_name text NOT NULL,
  room_code text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  UNIQUE (from_user_id, to_user_id, room_code),
  CONSTRAINT room_invites_nao_e_voce CHECK (from_user_id <> to_user_id)
);
CREATE INDEX IF NOT EXISTS room_invites_por_destino ON room_invites (to_user_id, expires_at);
CREATE TABLE IF NOT EXISTS room_invite_sends (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS room_invite_sends_por_hora ON room_invite_sends (user_id, created_at);
CREATE INDEX IF NOT EXISTS friend_requests_por_destino ON friend_requests (to_user_id, expires_at);
`

/**
 * A string do Supabase já traz sslmode, e passar `ssl` junto disso faz o pg recusar
 * a conexão. Sem sslmode na URL (outro Postgres) o TLS é explícito e a validação
 * fica desligada: o certificado do pooler não está nas raízes da máquina em todo
 * Windows.
 */
function sslFor(connectionString) {
  return /sslmode=/i.test(connectionString) ? undefined : { rejectUnauthorized: false }
}

function createPool(connectionString) {
  const url = String(connectionString || '')
  if (!url) throw new Error('createPgStore precisa da connection string.')
  return new Pool({ connectionString: url, ssl: sslFor(url) })
}

const USER_COLUMNS = 'id, code, name, email'

/** Pedido de amigo no formato comum aos dois stores (datas em milissegundos). */
function toRequest(row) {
  return {
    id: String(row.id),
    fromId: String(row.from_user_id),
    toId: String(row.to_user_id),
    createdAt: row.created_at.getTime(),
    expiresAt: row.expires_at.getTime(),
  }
}

/** Convite de sala no formato comum aos dois stores (datas em milissegundos). */
function toRoomInvite(row) {
  return {
    id: String(row.id),
    fromId: String(row.from_user_id),
    toId: String(row.to_user_id),
    fromName: row.from_name,
    roomCode: row.room_code,
    createdAt: row.created_at.getTime(),
    expiresAt: row.expires_at.getTime(),
  }
}

const INVITE_COLUMNS = 'id, from_user_id, to_user_id, from_name, room_code, created_at, expires_at'

/**
 * Postgres (o Supabase é o escolhido, mas serve qualquer Postgres free).
 * `pool` existe para o teste rodar o store contra um pool de mentira, sem banco.
 * @param {{connectionString?: string, pool?: {query: Function, end: Function}}} [options]
 */
function createPgStore(options = {}) {
  const pool = options.pool || createPool(options.connectionString)

  async function init() {
    await pool.query(SCHEMA)
    return pool
  }

  async function upsertUser({ googleSub, email, name }) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const { rows } = await pool.query(
          `INSERT INTO users (google_sub, email, name, code)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (google_sub) DO UPDATE
             SET email = EXCLUDED.email, name = EXCLUDED.name, last_seen_at = now()
           RETURNING id, code, name, email`,
          [googleSub, email, name, randomCode(FRIEND_CODE_LENGTH)],
        )
        return rows[0]
      } catch (err) {
        // 23505 em users_code_key: o código sorteado já é de outra conta; sorteia
        // de novo. Qualquer outra violação é problema de verdade.
        if (err.code === '23505' && /code/.test(String(err.constraint || err.detail || ''))) continue
        throw err
      }
    }
    throw new Error('Não foi possível gerar um código de amigo único.')
  }

  async function userByCode(code) {
    const { rows } = await pool.query(`SELECT ${USER_COLUMNS} FROM users WHERE code = $1`, [String(code)])
    return rows[0] ?? null
  }

  async function userById(id) {
    const { rows } = await pool.query(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [id])
    return rows[0] ?? null
  }

  async function createSession(userId, tokenHash, expiresAt) {
    await pool.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [
      tokenHash,
      userId,
      expiresAt,
    ])
  }

  async function sessionUser(tokenHash) {
    const { rows } = await pool.query(
      `UPDATE sessions SET last_used_at = now()
       WHERE token_hash = $1 AND expires_at > now()
       RETURNING user_id`,
      [tokenHash],
    )
    if (!rows[0]) {
      // Vencida: apaga na leitura para a tabela não crescer com sessões mortas.
      await pool.query('DELETE FROM sessions WHERE token_hash = $1 AND expires_at <= now()', [tokenHash])
      return null
    }
    const found = await pool.query(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [rows[0].user_id])
    return found.rows[0] ?? null
  }

  async function deleteSession(tokenHash) {
    await pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash])
  }

  async function areFriends(a, b) {
    const { rows } = await pool.query('SELECT 1 FROM friends WHERE user_id = $1 AND friend_id = $2', [a, b])
    return rows.length > 0
  }

  async function addFriendship(a, b) {
    // As duas linhas numa ida só: amizade pela metade apareceria em uma lista e não
    // na outra.
    await pool.query(
      `INSERT INTO friends (user_id, friend_id) VALUES ($1, $2), ($2, $1)
       ON CONFLICT (user_id, friend_id) DO NOTHING`,
      [a, b],
    )
  }

  async function removeFriendship(a, b) {
    await pool.query(
      'DELETE FROM friends WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)',
      [a, b],
    )
  }

  async function listFriendIds(userId) {
    const { rows } = await pool.query(
      'SELECT friend_id FROM friends WHERE user_id = $1 ORDER BY created_at, friend_id',
      [userId],
    )
    return rows.map((row) => String(row.friend_id))
  }

  async function createFriendRequest(fromId, toId, expiresAt, createdAt = new Date()) {
    const { rows } = await pool.query(
      `INSERT INTO friend_requests (from_user_id, to_user_id, expires_at, created_at)
       VALUES ($1, $2, $3, $4)
       RETURNING id, from_user_id, to_user_id, created_at, expires_at`,
      [fromId, toId, expiresAt, createdAt],
    )
    return toRequest(rows[0])
  }

  async function friendRequestBetween(fromId, toId, now = new Date()) {
    const { rows } = await pool.query(
      `SELECT id, from_user_id, to_user_id, created_at, expires_at FROM friend_requests
       WHERE from_user_id = $1 AND to_user_id = $2 AND expires_at > $3`,
      [fromId, toId, new Date(now)],
    )
    return rows[0] ? toRequest(rows[0]) : null
  }

  async function friendRequestById(id) {
    const { rows } = await pool.query(
      `SELECT id, from_user_id, to_user_id, created_at, expires_at FROM friend_requests WHERE id = $1`,
      [id],
    )
    return rows[0] ? toRequest(rows[0]) : null
  }

  async function deleteFriendRequest(id) {
    await pool.query('DELETE FROM friend_requests WHERE id = $1', [id])
  }

  async function deleteFriendRequestsBetween(a, b) {
    await pool.query(
      `DELETE FROM friend_requests
       WHERE (from_user_id = $1 AND to_user_id = $2) OR (from_user_id = $2 AND to_user_id = $1)`,
      [a, b],
    )
  }

  async function incomingFriendRequests(userId, now = Date.now()) {
    const { rows } = await pool.query(
      `SELECT r.id, r.expires_at, u.id AS user_id, u.code, u.name, u.email
       FROM friend_requests r JOIN users u ON u.id = r.from_user_id
       WHERE r.to_user_id = $1 AND r.expires_at > $2
       ORDER BY r.created_at, r.id`,
      [userId, new Date(now)],
    )
    return rows.map((row) => ({
      id: String(row.id),
      expiresAt: row.expires_at.getTime(),
      from: { id: String(row.user_id), code: row.code, name: row.name, email: row.email },
    }))
  }

  async function outgoingFriendRequests(userId, now = Date.now()) {
    const { rows } = await pool.query(
      `SELECT r.id, r.expires_at, u.id AS user_id, u.code, u.name, u.email
       FROM friend_requests r JOIN users u ON u.id = r.to_user_id
       WHERE r.from_user_id = $1 AND r.expires_at > $2
       ORDER BY r.created_at, r.id`,
      [userId, new Date(now)],
    )
    return rows.map((row) => ({
      id: String(row.id),
      expiresAt: row.expires_at.getTime(),
      to: { id: String(row.user_id), code: row.code, name: row.name, email: row.email },
    }))
  }

  async function pruneFriendRequests(now = Date.now()) {
    await pool.query('DELETE FROM friend_requests WHERE expires_at <= $1', [new Date(now)])
  }

  async function countFriendInvites(userId, since) {
    const { rows } = await pool.query(
      'SELECT count(*)::int AS n FROM friend_invites WHERE user_id = $1 AND created_at > $2',
      [userId, new Date(since)],
    )
    return Number(rows[0]?.n ?? 0)
  }

  async function recordFriendInvite(userId, at = new Date()) {
    await pool.query('INSERT INTO friend_invites (user_id, created_at) VALUES ($1, $2)', [userId, at])
  }

  async function countRoomInvites(userId, since) {
    const { rows } = await pool.query(
      'SELECT count(*)::int AS n FROM room_invite_sends WHERE user_id = $1 AND created_at > $2',
      [userId, new Date(since)],
    )
    return Number(rows[0]?.n ?? 0)
  }

  async function recordRoomInvite(userId, at = new Date()) {
    await pool.query('INSERT INTO room_invite_sends (user_id, created_at) VALUES ($1, $2)', [userId, at])
  }

  async function createRoomInvite({ fromId, toId, fromName, roomCode, createdAt, expiresAt }) {
    // A UNIQUE (from, to, room) é o que impede dois cartões iguais: convidar de novo
    // renova o prazo do convite que já está na fila.
    const { rows } = await pool.query(
      `INSERT INTO room_invites (from_user_id, to_user_id, from_name, room_code, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (from_user_id, to_user_id, room_code) DO UPDATE
         SET from_name = EXCLUDED.from_name, created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at
       RETURNING ${INVITE_COLUMNS}`,
      [fromId, toId, fromName, roomCode, createdAt ?? new Date(), expiresAt],
    )
    return toRoomInvite(rows[0])
  }

  async function roomInviteById(id) {
    const { rows } = await pool.query(`SELECT ${INVITE_COLUMNS} FROM room_invites WHERE id = $1`, [id])
    return rows[0] ? toRoomInvite(rows[0]) : null
  }

  async function deleteRoomInvite(id) {
    await pool.query('DELETE FROM room_invites WHERE id = $1', [id])
  }

  async function deleteRoomInvitesBetween(a, b) {
    await pool.query(
      `DELETE FROM room_invites
       WHERE (from_user_id = $1 AND to_user_id = $2) OR (from_user_id = $2 AND to_user_id = $1)`,
      [a, b],
    )
  }

  async function incomingRoomInvites(userId, now = Date.now()) {
    const { rows } = await pool.query(
      `SELECT i.id, i.from_name, i.room_code, i.expires_at, u.id AS user_id, u.code, u.name, u.email
       FROM room_invites i JOIN users u ON u.id = i.from_user_id
       WHERE i.to_user_id = $1 AND i.expires_at > $2
       ORDER BY i.created_at, i.id`,
      [userId, new Date(now)],
    )
    return rows.map((row) => ({
      id: String(row.id),
      roomCode: row.room_code,
      fromName: row.from_name,
      expiresAt: row.expires_at.getTime(),
      from: { id: String(row.user_id), code: row.code, name: row.name, email: row.email },
    }))
  }

  async function pruneRoomInvites(now = Date.now()) {
    await pool.query('DELETE FROM room_invites WHERE expires_at <= $1', [new Date(now)])
  }

  async function isFriendBlocked(a, b) {
    const { rows } = await pool.query(
      `SELECT 1 FROM friend_blocks
       WHERE (user_id = $1 AND blocked_id = $2) OR (user_id = $2 AND blocked_id = $1) LIMIT 1`,
      [a, b],
    )
    return rows.length > 0
  }

  async function addFriendBlock(userId, blockedId) {
    await pool.query('INSERT INTO friend_blocks (user_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
      userId,
      blockedId,
    ])
  }

  async function removeFriendBlock(userId, blockedId) {
    await pool.query('DELETE FROM friend_blocks WHERE user_id = $1 AND blocked_id = $2', [userId, blockedId])
  }

  async function listBlockedIds(userId) {
    const { rows } = await pool.query('SELECT blocked_id FROM friend_blocks WHERE user_id = $1', [userId])
    return rows.map((row) => String(row.blocked_id))
  }

  return {
    init,
    upsertUser,
    userByCode,
    userById,
    createSession,
    sessionUser,
    deleteSession,
    areFriends,
    addFriendship,
    removeFriendship,
    listFriendIds,
    createFriendRequest,
    friendRequestBetween,
    friendRequestById,
    deleteFriendRequest,
    deleteFriendRequestsBetween,
    incomingFriendRequests,
    outgoingFriendRequests,
    pruneFriendRequests,
    countFriendInvites,
    recordFriendInvite,
    countRoomInvites,
    recordRoomInvite,
    isFriendBlocked,
    addFriendBlock,
    removeFriendBlock,
    listBlockedIds,
    createRoomInvite,
    roomInviteById,
    deleteRoomInvite,
    deleteRoomInvitesBetween,
    incomingRoomInvites,
    pruneRoomInvites,
    close: () => pool.end(),
  }
}

module.exports = { SCHEMA, createPgStore, sslFor }
