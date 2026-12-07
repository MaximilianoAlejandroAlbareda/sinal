'use strict'

const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { WebSocketServer } = require('ws')
const { Presence, handlePresenceMessage } = require('./presence')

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

/** @type {Map<string, {code: string, ownerId: string | null, locked: boolean, peers: Map<string, {id: string, client: string, name: string, live: boolean, video: boolean, screen: boolean, ws: any}>}>} */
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

// Quantas transmissões com vídeo simultâneas a sala aceita. Cada uma custa um upload
// completo por espectador (malha P2P), então o teto existe para a banda não estourar.
// Quem só está no microfone não ocupa vaga: o áudio é uma track só, sem encoder nem
// frame por espectador.
const MAX_LIVE = 3

function liveCount(room) {
  let count = 0
  for (const peer of room.peers.values()) if (peer.live && peer.video) count += 1
  return count
}

// O client vem de quem entra e é o que sobrevive a reconexão e troca de nome: é por
// ele que o espectador guarda o volume de cada transmissão. Cliente antigo não manda
// nada e cai no id da conexão, que é o que ele já teria de qualquer forma.
const peerView = (peer) => ({
  id: peer.id,
  client: peer.client,
  name: peer.name,
  live: peer.live,
  video: peer.video,
  // A tela pode sair enquanto a câmera continua: sem este campo o espectador só veria
  // a track da tela parada (ela continua "ao vivo") e teria de adivinhar pela imagem.
  screen: peer.screen,
})

function leave(ws) {
  const room = ws.room ? rooms.get(ws.room) : null
  if (!room) return
  ws.room = null

  const peer = room.peers.get(ws.id)
  room.peers.delete(ws.id)

  // Quem transmitia pode sumir sem avisar: os outros precisam soltar o vídeo dele
  // sem que isso derrube as transmissões dos demais.
  if (peer?.live) broadcast(room, { type: 'live', live: false, video: false, screen: false, from: ws.id, name: peer.name }, ws)

  // O bloqueio é do criador; com ele fora, ninguém mais conseguiria desligá-lo. A
  // sala continua aberta e destravada, e ele retoma a posse quando volta.
  if (room.ownerId === ws.id) {
    room.ownerId = null
    if (room.locked) {
      room.locked = false
      broadcast(room, { type: 'lock', locked: false, ownerId: null, reason: 'owner-left' })
    }
  }

  broadcast(room, { type: 'peer-left', id: ws.id }, ws)
  if (room.peers.size === 0) rooms.delete(room.code)
}

function handle(ws, msg) {
  if (!msg || typeof msg.type !== 'string') return

  switch (msg.type) {
    // Pedido de vida do cliente (a cada 20 s): põe tráfego na conexão nos dois
    // sentidos e conta como sinal de vida para o heartbeat, mesmo que o proxy
    // engula os ping/pong do próprio WebSocket e o `pong` nunca chegue aqui.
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

      let room = rooms.get(code)

      // As salas vivem só na memória: um restart apagava todas e o link de quem já
      // estava na sala virava "Sala não encontrada". Qualquer participante reabre a
      // sala com o mesmo código, e é o criador quem retoma a posse.
      if (!room) {
        room = { code, ownerId: null, locked: false, peers: new Map() }
        rooms.set(code, room)
      }

      // "Dono" é quem clicou em "Criar uma sala" — a URL dele leva create=true.
      // Depois de um restart (sala sem dono) ou de uma reconexão (id novo, dono
      // antigo fora), ele reassume a posse.
      if (create && (!room.ownerId || !room.peers.has(room.ownerId))) room.ownerId = ws.id

      const client = clean(msg.clientId, 64) || ws.id
      const peer = { id: ws.id, client, name, live: false, video: false, screen: false, ws }
      room.peers.set(ws.id, peer)
      ws.room = code

      // Reconexão: a mesma pessoa volta com uma conexão nova. A antiga pode
      // continuar de pé do lado do servidor (a rede caiu sem FIN e o heartbeat só
      // a limpa em até um minuto) e a sala ficaria com ela duas vezes — um tile
      // preto e dois "transmitindo". Tira a antiga antes de entrar.
      //
      // Só quem manda `replace` é tratado assim: o cliente antigo não manda, e no
      // dele o client vem do localStorage — duas abas compartilham o mesmo e se
      // expulsariam em laço, cada uma reconectando em cima da outra.
      const replace = msg.replace === true
      const previous = replace
        ? [...room.peers.values()].find((item) => item.id !== ws.id && item.client === client)
        : undefined
      if (previous) {
        // A posse passa para a conexão nova: o `leave` não destrava a sala e quem
        // criou continua dono (e com o cadeado) ao reconectar.
        if (room.ownerId === previous.id) room.ownerId = ws.id
        previous.ws.room = code
        leave(previous.ws)
        try {
          previous.ws.terminate()
        } catch {
          /* já tinha caído */
        }
      }

      send(ws, {
        type: 'joined',
        self: peerView(peer),
        room: { code, ownerId: room.ownerId, locked: room.locked },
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
      // `video` separa uma transmissão de tela/câmera de quem só abriu o microfone:
      // só a primeira ocupa vaga no teto.
      const video = live && Boolean(msg.video)
      // `screen` diz se a imagem no ar é a tela; falso significa câmera (ou só microfone).
      // A track da tela continua "viva" do lado de quem assiste depois que a captura
      // acaba, então só este aviso distingue "tela parada por um instante" de "tela
      // encerrada, câmera no lugar".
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
      // Quem já estava no microfone e liga a tela agora também precisa de vaga: a
      // checagem é pela transição para vídeo, não só pela entrada na sala.
      if (video && !me.video && liveCount(room) >= MAX_LIVE) {
        send(ws, {
          type: 'notice',
          code: 'limit',
          message: `A sala já tem ${MAX_LIVE} transmissões com vídeo ao mesmo tempo. Encerre uma para começar outra.`,
        })
        return
      }

      // A tela pode sair ou voltar com o resto igual (câmera no ar): a comparação
      // inclui `screen` para esse aviso não ser engolido.
      if (me.live === live && me.video === video && me.screen === screen) return
      me.live = live
      me.video = video
      me.screen = screen
      broadcast(room, { type: 'live', live, video, screen, from: ws.id, name: me.name })
      return
    }

    // Bloqueio de transmissão: só o criador da sala liga e desliga. Quem já está
    // transmitindo continua no ar; o cadeado vale para quem for começar.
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

/**
 * Start the HTTP + signaling server.
 * @param {{
 *   port?: number,
 *   host?: string,
 *   store?: any,
 *   verifyIdToken?: ((token: string) => Promise<{sub: string, email: string, name: string}>) | null
 * }} [options]
 * @returns {Promise<{port: number, host: string, presence: Presence, close: () => Promise<void>}>}
 */
function startServer(options = {}) {
  const requested = Number(options.port ?? process.env.PORT)
  const port = Number.isInteger(requested) && requested > 0 && requested < 65536 ? requested : 8787
  const host = options.host || process.env.HOST || '127.0.0.1'

  // Conta e sala são conexões separadas (/presence e /ws): cair de uma não pode
  // derrubar a outra, e a transmissão não depende de estar logado.
  const store = options.store || null
  const verifyIdToken = options.verifyIdToken || null
  const presence = new Presence()

  const server = http.createServer(serveStatic)
  const wss = new WebSocketServer({ noServer: true })
  const presenceWss = new WebSocketServer({ noServer: true })
  // O WebSocketServer repassa o 'error' do servidor: com a porta ocupada, esse evento
  // não tinha handler e derrubava o processo antes de a promessa rejeitar — o app
  // "não abria" e a instância antiga continuava no ar, sem nenhuma das correções.
  wss.on('error', (err) => {
    console.error('Falha no servidor de sinalização:', err.message)
  })

  // O caminho escolhe o canal; o upgrade é separado porque o `ws` com `server` não
  // divide a mesma porta entre dois canais. O cliente novo pede /ws e /presence.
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
      handle(ws, msg)
    })
    ws.on('close', () => leave(ws))
    ws.on('error', () => leave(ws))
  })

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
      handlePresenceMessage(ws, msg, { store, verifyIdToken, presence, rooms }).catch((err) => {
        console.error('Falha no canal da conta:', err.message)
      })
    })
    ws.on('close', () => presence.remove(ws.userId, ws))
    ws.on('error', () => presence.remove(ws.userId, ws))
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
        /* já fechado */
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
