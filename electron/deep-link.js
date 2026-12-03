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

module.exports = { linkFromArgv, roomCodeFromLink }
