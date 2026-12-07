'use strict'

const { newSessionToken, sessionExpiry, sessionHash } = require('./auth')
const { friendsSnapshot, handleFriendMessage } = require('./friends')
const { handleInviteMessage } = require('./invites')
const { toPublicUser } = require('./store')

/**
 * Quem está online, por conta (não por conexão): a pessoa pode ter o app aberto
 * em mais de uma janela, e presença é "a pessoa está por aqui", não "uma aba".
 * O canal /presence é separado do canal da sala — cair da conta não derruba a
 * transmissão, e cair da sala não apaga quem está online para os amigos.
 */
class Presence {
  constructor() {
    /** @type {Map<string, Set<any>>} */
    this.byUser = new Map()
    /**
     * Sala em que a pessoa está agora, por conta: {code, client}. A conexão da sala não
     * sabe de conta nenhuma (entrar numa sala não exige login), então é o canal da conta
     * que guarda onde a pessoa está — e é por aqui que o convite confere se quem manda
     * está mesmo dentro da sala.
     * @type {Map<string, {code: string, client: string}>}
     */
    this.rooms = new Map()
  }

  setRoom(userId, code, client) {
    const key = String(userId)
    if (!code) {
      this.rooms.delete(key)
      return
    }
    this.rooms.set(key, { code: String(code).toUpperCase(), client: String(client || '') })
  }

  currentRoom(userId) {
    return this.rooms.get(String(userId)) ?? null
  }

  add(userId, ws) {
    const key = String(userId)
    let sockets = this.byUser.get(key)
    if (!sockets) {
      sockets = new Set()
      this.byUser.set(key, sockets)
    }
    sockets.add(ws)
  }

  remove(userId, ws) {
    if (!userId) return
    const key = String(userId)
    const sockets = this.byUser.get(key)
    if (!sockets) return
    sockets.delete(ws)
    if (sockets.size === 0) {
      this.byUser.delete(key)
      // Sem conexão da conta não há a quem entregar convite nem para onde voltar: a
      // sala conhecida não vale mais do que a conexão que a registrou.
      this.rooms.delete(key)
    }
  }

  isOnline(userId) {
    return (this.byUser.get(String(userId))?.size ?? 0) > 0
  }

  /** As conexões abertas da conta: o retrato de amigos vai para todas de uma vez. */
  socketsOf(userId) {
    return [...(this.byUser.get(String(userId)) ?? [])]
  }

  /** Os ids de `userIds` que estão online agora; é o que a lista de amigos usa. */
  onlineAmong(userIds) {
    const online = []
    for (const id of userIds) if (this.isOnline(id)) online.push(String(id))
    return online
  }
}

function send(ws, payload) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload))
}

function deny(ws, message) {
  send(ws, { type: 'auth-denied', message })
}

async function authenticate(ws, user, token, store, presence) {
  if (ws.userId && ws.userId !== String(user.id)) presence.remove(ws.userId, ws)
  ws.userId = String(user.id)
  presence.add(ws.userId, ws)

  send(ws, token ? { type: 'auth', user: toPublicUser(user), session: token } : { type: 'auth', user: toPublicUser(user) })

  // O retrato de amigos vem junto do login: quem entra já vê a lista e os convites
  // que esperaram por ele, sem um pedido a mais do app.
  if (store) send(ws, await friendsSnapshot(store, presence, user.id))
}

/**
 * Mensagens do canal /presence: `ping`, `auth` ({idToken} no login, {session} na
 * reconexão) e `logout`.
 * @param {any} ws
 * @param {{type?: string, idToken?: string, session?: string}} msg
 * @param {{store: any, verifyIdToken: ((token: string) => Promise<any>) | null, presence: Presence}} context
 */
async function handlePresenceMessage(ws, msg, context) {
  if (!msg || typeof msg.type !== 'string') return

  if (msg.type === 'ping') {
    ws.isAlive = true
    send(ws, { type: 'pong' })
    return
  }

  const { store, verifyIdToken, presence } = context

  if (msg.type === 'logout') {
    const token = typeof msg.session === 'string' ? msg.session : ''
    if (token && store) {
      try {
        await store.deleteSession(sessionHash(token))
      } catch (err) {
        console.error('Falha ao encerrar a sessão:', err.message)
      }
    }
    if (ws.userId) presence.remove(ws.userId, ws)
    ws.userId = null
    return
  }

  // Amizade vive no canal da conta: o código de amigo identifica uma pessoa, e sem
  // identidade confirmada não há a quem pedir.
  if (msg.type === 'friends' || msg.type.startsWith('friend-')) {
    await handleFriendMessage(ws, msg, context)
    return
  }

  if (msg.type.startsWith('invite-')) {
    await handleInviteMessage(ws, msg, context)
    return
  }

  // O app avisa em que sala está para o convite saber de onde ele sai; sem conta não
  // há a quem associar, e a mensagem só limpa o que tivesse.
  if (msg.type === 'room') {
    if (!ws.userId) return
    presence.setRoom(ws.userId, typeof msg.code === 'string' ? msg.code : '', msg.client)
    return
  }

  if (msg.type !== 'auth') return
  if (!store) {
    deny(ws, 'Conta não está configurada neste servidor.')
    return
  }

  // A sessão própria vem primeiro: é a reconexão de quem já entrou.
  if (typeof msg.session === 'string' && msg.session) {
    try {
      const user = await store.sessionUser(sessionHash(msg.session))
      if (!user) {
        deny(ws, 'Sessão expirada. Entre de novo.')
        return
      }
      await authenticate(ws, user, null, store, presence)
      return
    } catch (err) {
      console.error('Falha ao ler a sessão:', err.message)
      deny(ws, 'Não foi possível confirmar sua sessão.')
      return
    }
  }

  if (typeof msg.idToken !== 'string' || !msg.idToken) {
    deny(ws, 'Pedido de login incompleto.')
    return
  }
  if (!verifyIdToken) {
    deny(ws, 'Entrar com o Google não está configurado neste servidor.')
    return
  }

  let identity
  try {
    identity = await verifyIdToken(msg.idToken)
  } catch (err) {
    console.warn('ID token recusado:', err.message)
    deny(ws, 'Não foi possível confirmar sua conta do Google.')
    return
  }

  let user
  try {
    // O verificador entrega a identidade na língua do Google (`sub`); o store guarda
    // a conta por `googleSub`. Sem esta tradução o Postgres recusa a conta sem
    // identidade e o store em memória junta todas as contas numa chave só.
    user = await store.upsertUser({ googleSub: identity.sub, email: identity.email, name: identity.name })
  } catch (err) {
    console.error('Falha ao gravar a conta:', err.message)
    deny(ws, 'Não foi possível salvar sua conta.')
    return
  }

  let token = null
  try {
    token = newSessionToken()
    await store.createSession(user.id, sessionHash(token), sessionExpiry())
  } catch (err) {
    // Sem sessão o login ainda vale para esta conexão; só o "continuar
    // conectado" da próxima abertura falha, e o app pede login de novo.
    console.error('Falha ao criar a sessão:', err.message)
    token = null
  }

  await authenticate(ws, user, token, store, presence)
}

module.exports = { Presence, handlePresenceMessage }
