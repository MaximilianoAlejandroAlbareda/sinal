'use strict'

const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { WebSocketServer } = require('ws')
const { sessionHash } = require('./auth')
const { Presence, handlePresenceMessage, notifyFriends } = require('./presence')
const { refreshRoomPresence } = require('./groups')
const { freshTelemetry } = require('./telemetry')

const DIST = path.join(__dirname, '..', 'dist')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
}

const rooms = new Map()
let counter = 0

const nextId = () => `p${++counter}${Math.random().toString(36).slice(2, 7)}`
const clean = (value, max) => String(value ?? '').trim().slice(0, max)

function send(ws, payload) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload))
}

function broadcast(room, payload, exceptWs) {
  for (const peer of room.peers.values()) {
    if (peer.ws !== exceptWs) send(peer.ws, payload)
  }
}

const MAX_LIVE = 6

function liveCount(room) {
  let count = 0
  for (const peer of room.peers.values()) if (peer.live && peer.video) count += 1
  return count
}

const peerView = (peer) => ({
  id: peer.id,
  client: peer.client,
  name: peer.name,
  live: peer.live,
  video: peer.video,
  screen: peer.screen,
})

function leave(ws) {
  const room = ws.room ? rooms.get(ws.room) : null
  if (!room) return
  ws.room = null

  const peer = room.peers.get(ws.id)
  room.peers.delete(ws.id)

  if (peer?.live) broadcast(room, { type: 'live', live: false, video: false, screen: false, from: ws.id, name: peer.name }, ws)

  if (room.ownerId === ws.id) {
    room.ownerId = null
    if (room.locked) {
      room.locked = false
      broadcast(room, { type: 'lock', locked: false, ownerId: null, reason: 'owner-left' })
    }
  }

  broadcast(room, { type: 'peer-left', id: ws.id }, ws)
  if (room.peers.size === 0 && !room.fixed) rooms.delete(room.code)
}

async function handle(ws, msg) {
  if (!msg || typeof msg.type !== 'string') return

  switch (msg.type) {
    case 'ping': {
      ws.isAlive = true
      send(ws, { type: 'pong' })
      return
    }

    case 'join': {
      if (ws.room) leave(ws)

      const code = clean(msg.room, 12).toUpperCase()
      const name = clean(msg.name, 24) || 'Convidado'
      const create = msg.create === true
      if (!/^[A-Z0-9]{4,8}$/.test(code)) {
        send(ws, { type: 'error', message: 'Código de sala inválido.' })
        return
      }

      const groupRoom = ws.store ? await ws.store.groupRoomByCode(code) : null
      if (groupRoom) {
        const account =
          typeof msg.session === 'string' && msg.session ? await ws.store.sessionUser(sessionHash(msg.session)) : null
        if (!account || !(await ws.store.isGroupMember(groupRoom.groupId, account.id))) {
          send(ws, { type: 'error', message: 'Esta sala é de um grupo. Entre no grupo para entrar nela.' })
          return
        }
      }

      let room = rooms.get(code)

      if (!room) {
        room = {
          code,
          ownerId: null,
          locked: false,
          fixed: Boolean(groupRoom) || Boolean(ws.fixedRooms?.has(code)),
          peers: new Map(),
        }
        rooms.set(code, room)
      }

      if (create && (!room.ownerId || !room.peers.has(room.ownerId))) room.ownerId = ws.id

      if (ws.telemetry && room.peers.size === 0) room.telemetry = freshTelemetry()

      const client = clean(msg.clientId, 64) || ws.id
      const peer = { id: ws.id, client, name, live: false, video: false, screen: false, ws }
      room.peers.set(ws.id, peer)
      ws.room = code

      const replace = msg.replace === true
      const previous = replace
        ? [...room.peers.values()].find((item) => item.id !== ws.id && item.client === client)
        : undefined
      if (previous) {
        if (room.ownerId === previous.id) room.ownerId = ws.id
        previous.ws.room = code
        leave(previous.ws)
        try {
          previous.ws.terminate()
        } catch {
        }
      }

      send(ws, {
        type: 'joined',
        self: peerView(peer),
        room: { code, ownerId: room.ownerId, locked: room.locked },
        ...(ws.telemetry ? { telemetry: true } : {}),
        peers: [...room.peers.values()].filter((p) => p.id !== peer.id).map(peerView),
      })

      broadcast(room, { type: 'peer-joined', peer: peerView(peer) }, ws)
      return
    }

    case 'signal': {
      const room = ws.room ? rooms.get(ws.room) : null
      if (!room) return
      const target = room.peers.get(String(msg.to))
      if (!target) return
      send(target.ws, { type: 'signal', from: ws.id, data: msg.data })
      return
    }

    case 'chat': {
      const room = ws.room ? rooms.get(ws.room) : null
      const me = room ? room.peers.get(ws.id) : null
      if (!room || !me) return
      const text = clean(msg.text, 800)
      if (!text) return
      broadcast(room, { type: 'chat', from: ws.id, name: me.name, text, ts: Date.now() })
      return
    }

    case 'live': {
      const room = ws.room ? rooms.get(ws.room) : null
      const me = room ? room.peers.get(ws.id) : null
      if (!room || !me) return

      const live = Boolean(msg.live)
      const video = live && Boolean(msg.video)
      const screen = video && Boolean(msg.screen)
      if (live && !me.live) {
        if (room.locked && room.ownerId !== ws.id) {
          send(ws, {
            type: 'notice',
            code: 'publish-denied',
            message: 'Só quem criou a sala pode transmitir agora.',
          })
          return
        }
      }
      if (video && !me.video && liveCount(room) >= MAX_LIVE) {
        send(ws, {
          type: 'notice',
          code: 'limit',
          message: `A sala já tem ${MAX_LIVE} transmissões com vídeo ao mesmo tempo. Encerre uma para começar outra.`,
        })
        return
      }

      if (me.live === live && me.video === video && me.screen === screen) return
      me.live = live
      me.video = video
      me.screen = screen
      broadcast(room, { type: 'live', live, video, screen, from: ws.id, name: me.name })
      return
    }

    case 'lock': {
      const room = ws.room ? rooms.get(ws.room) : null
      if (!room) return
      if (room.ownerId !== ws.id) {
        send(ws, { type: 'notice', message: 'Só quem criou a sala pode mudar essa opção.' })
        return
      }
      const locked = Boolean(msg.locked)
      if (room.locked === locked) return
      room.locked = locked
      broadcast(room, { type: 'lock', locked, ownerId: room.ownerId })
      return
    }

    case 'telemetry-consent': {
      const room = ws.room ? rooms.get(ws.room) : null
      if (!room?.telemetry) return
      if (msg.on === true) room.telemetry.peers.add(ws.id)
      else room.telemetry.peers.delete(ws.id)
      return
    }

    case 'telemetry': {
      const room = ws.room ? rooms.get(ws.room) : null
      if (room && ws.telemetry) ws.telemetry.accept(ws, room, msg)
      return
    }

    case 'leave': {
      leave(ws)
      return
    }
  }
}

function serveStatic(req, res) {
  let pathname
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname)
  } catch {
    pathname = '/'
  }
  if (pathname === '/') pathname = '/index.html'

  const filePath = path.join(DIST, pathname)
  if (!filePath.startsWith(DIST + path.sep)) {
    res.writeHead(403).end('forbidden')
    return
  }

  fs.readFile(filePath, (err, data) => {
    if (!err) {
      res.writeHead(200, {
        'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-cache',
      })
      res.end(data)
      return
    }
    fs.readFile(path.join(DIST, 'index.html'), (err2, html) => {
      if (err2) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('Interface não compilada. Rode "bun run build" antes de abrir o app.')
        return
      }
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' })
      res.end(html)
    })
  })
}

function startServer(options = {}) {
  const requested = Number(options.port ?? process.env.PORT)
  const port = Number.isInteger(requested) && requested > 0 && requested < 65536 ? requested : 8787
  const host = options.host || process.env.HOST || '127.0.0.1'

  const store = options.store || null
  const verifyIdToken = options.verifyIdToken || null
  const presence = new Presence()
  const fixedRooms = options.fixedRooms || new Set()
  const telemetry = options.telemetry || null
  presence.onRoomChange = (from, to) => {
    for (const code of [from, to]) {
      if (!code) continue
      refreshRoomPresence(store, presence, code).catch((err) =>
        console.error('Falha ao atualizar a ocupação da sala:', err.message),
      )
    }
  }
  presence.onLiveChange = (userId) => {
    notifyFriends(store, presence, userId)
    const code = presence.currentRoom(userId)?.code
    if (!code) return
    refreshRoomPresence(store, presence, code).catch((err) =>
      console.error('Falha ao atualizar quem transmite na sala:', err.message),
    )
  }

  const server = http.createServer(serveStatic)
  const wss = new WebSocketServer({ noServer: true })
  const presenceWss = new WebSocketServer({ noServer: true })
  wss.on('error', (err) => {
    console.error('Falha no servidor de sinalização:', err.message)
  })

  server.on('upgrade', (request, socket, head) => {
    let pathname
    try {
      pathname = new URL(request.url, 'http://localhost').pathname
    } catch {
      pathname = ''
    }
    if (pathname === '/ws') {
      wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request))
      return
    }
    if (pathname === '/presence') {
      presenceWss.handleUpgrade(request, socket, head, (ws) => presenceWss.emit('connection', ws, request))
      return
    }
    socket.destroy()
  })

  wss.on('connection', (ws) => {
    ws.id = nextId()
    ws.isAlive = true
    ws.room = null
    ws.store = store
    ws.fixedRooms = fixedRooms
    ws.telemetry = telemetry
    ws.queue = Promise.resolve()
    ws.on('pong', () => {
      ws.isAlive = true
    })
    ws.on('message', (raw) => {
      let msg
      try {
        msg = JSON.parse(String(raw))
      } catch {
        return
      }
      ws.queue = ws.queue
        .then(() => handle(ws, msg))
        .catch((err) => console.error('Falha no servidor de sinalização:', err.message))
    })
    ws.on('close', () => leave(ws))
    ws.on('error', () => leave(ws))
  })

  function dropPresence(ws) {
    if (!ws.userId) return
    const wentOffline = presence.remove(ws.userId, ws)
    if (wentOffline) notifyFriends(store, presence, ws.userId)
  }

  presenceWss.on('connection', (ws) => {
    ws.id = nextId()
    ws.isAlive = true
    ws.userId = null
    ws.on('pong', () => {
      ws.isAlive = true
    })
    ws.on('message', (raw) => {
      let msg
      try {
        msg = JSON.parse(String(raw))
      } catch {
        return
      }
      handlePresenceMessage(ws, msg, { store, verifyIdToken, presence, rooms, fixedRooms }).catch((err) => {
        console.error('Falha no canal da conta:', err.message)
      })
    })
    ws.on('close', () => dropPresence(ws))
    ws.on('error', () => dropPresence(ws))
  })

  const heartbeat = setInterval(() => {
    for (const ws of [...wss.clients, ...presenceWss.clients]) {
      if (ws.isAlive === false) {
        ws.terminate()
        continue
      }
      ws.isAlive = false
      ws.ping()
    }
  }, 30000)

  return new Promise((resolve, reject) => {
    const onError = (err) => {
      try {
        wss.close()
        presenceWss.close()
      } catch {
      }
      reject(err)
    }
    server.once('error', onError)
    server.listen(port, host, () => {
      server.off('error', onError)
      resolve({
        port,
        host,
        presence,
        close: () =>
          new Promise((done) => {
            clearInterval(heartbeat)
            for (const ws of wss.clients) ws.terminate()
            for (const ws of presenceWss.clients) ws.terminate()
            wss.close()
            presenceWss.close()
            server.close(() => done())
          }),
      })
    })
  })
}

module.exports = { startServer, rooms }
