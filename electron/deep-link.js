'use strict'

// Link do app: sinal://sala/ABCD. O Windows entrega o link como argumento da linha de
// comando (na primeira abertura e na segunda instância) e o macOS pelo evento
// open-url. Aceita também sinal://ABCD, sem "sala", e ignora o que vier depois de
// uma barra, interrogação ou cerquilha — o Windows às vezes devolve "sinal://sala/ABCD/".
//
// O código tem de 4 a 8 caracteres, como as rotas #/sala/CODE do app: um link com
// outra coisa não é um convite e não deve levar a lugar nenhum.
function roomCodeFromLink(value) {
  const text = String(value || '')
  if (!/^sinal:\/\//i.test(text)) return null
  // O que vem depois do esquema é "sala/CODE" ou, no atalho, só "CODE". Separar o
  // host antes de validar evita que "sinal://sala/AB" passe com o código "SALA".
  const parts = text.slice('sinal://'.length).split(/[/?#]/)
  const code = parts[0].toLowerCase() === 'sala' ? (parts[1] ?? '') : parts[0]
  return /^[A-Za-z0-9]{4,8}$/.test(code) ? code.toUpperCase() : null
}

/** Primeiro link sinal:// de uma lista de argumentos (inclui o caminho do executável). */
function linkFromArgv(argv) {
  for (const arg of argv || []) {
    const code = roomCodeFromLink(arg)
    if (code) return code
  }
  return null
}

/**
 * Convite de amigo: sinal://amigo/CODIGO. O caminho "amigo" é o que separa os dois
 * tipos de link — `roomCodeFromLink` aceitaria "amigo" como código de sala, então
 * quem lê o link precisa testar o de amigo primeiro (`appLinkFromArgv`).
 * O código de amigo tem 8 caracteres (é o código permanente da conta).
 */
function friendCodeFromLink(value) {
  const text = String(value || '')
  const prefix = 'sinal://amigo/'
  if (!text.toLowerCase().startsWith(prefix)) return null
  const code = text.slice(prefix.length).split(/[/?#]/)[0]
  return /^[A-Za-z0-9]{8}$/.test(code) ? code.toUpperCase() : null
}

/** Link do app já classificado: sala ou amigo, com o código de cada um. */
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
