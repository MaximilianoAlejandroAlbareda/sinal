'use strict'

function roomCodeFromLink(value) {
  const text = String(value || '')
  if (!/^sinal:\/\//i.test(text)) return null
  const parts = text.slice('sinal://'.length).split(/[/?#]/)
  const code = parts[0].toLowerCase() === 'sala' ? (parts[1] ?? '') : parts[0]
  return /^[A-Za-z0-9]{4,8}$/.test(code) ? code.toUpperCase() : null
}

function linkFromArgv(argv) {
  for (const arg of argv || []) {
    const code = roomCodeFromLink(arg)
    if (code) return code
  }
  return null
}

function friendCodeFromLink(value) {
  const text = String(value || '')
  const prefix = 'sinal://amigo/'
  if (!text.toLowerCase().startsWith(prefix)) return null
  const code = text.slice(prefix.length).split(/[/?#]/)[0]
  return /^[A-Za-z0-9]{8}$/.test(code) ? code.toUpperCase() : null
}

function appLinkFromArgv(argv) {
  for (const arg of argv || []) {
    const friend = friendCodeFromLink(arg)
    if (friend) return { kind: 'friend', code: friend }
    const room = roomCodeFromLink(arg)
    if (room) return { kind: 'room', code: room }
  }
  return null
}

module.exports = { appLinkFromArgv, friendCodeFromLink, linkFromArgv, roomCodeFromLink }
