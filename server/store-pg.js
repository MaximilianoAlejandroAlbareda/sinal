'use strict'

const { Pool } = require('pg')
const { FRIEND_CODE_LENGTH, randomCode } = require('./store')

// Só o que a fase 1 usa: contas e sessões. As tabelas de amigos entram na fase 2
// com o mesmo CREATE TABLE IF NOT EXISTS no boot, sem migração manual.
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
    const found = await pool.query('SELECT id, code, name, email FROM users WHERE id = $1', [rows[0].user_id])
    return found.rows[0] ?? null
  }

  async function deleteSession(tokenHash) {
    await pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash])
  }

  return {
    init,
    upsertUser,
    createSession,
    sessionUser,
    deleteSession,
    close: () => pool.end(),
  }
}

module.exports = { createPgStore, sslFor }
