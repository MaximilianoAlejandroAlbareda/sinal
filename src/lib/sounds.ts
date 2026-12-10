/**
 * Aviso sonoro de quem entra e sai da sala: sino grave sintetizado na hora, sem
 * arquivo de áudio no projeto. A entrada sobe (ré com quinta acima) e a saída desce
 * (a mesma fundamental uma oitava abaixo), para dar para distinguir as duas de
 * costas, sem olhar a tela.
 *
 * Cada aviso consulta a preferência salva nas configurações: quem desligou o sino não
 * precisa ouvir nada nem para descobrir que dá para desligar.
 */

import { readSettings } from './settings'

// Um único contexto para o app inteiro: criar um AudioContext por aviso estoura o
// limite do navegador e deixa cliques mudos depois de alguns minutos de sala.
let ctx: AudioContext | null = null

function audio(): AudioContext | null {
  try {
    if (!ctx) ctx = new AudioContext()
    // Navegador que ainda não viu um clique deixa o contexto suspenso; retomar é
    // barato e não pode atrapalhar quem está entrando.
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    return ctx
  } catch {
    // Sem Web Audio (ambiente sem áudio) a sala continua funcionando em silêncio.
    return null
  }
}

/** Nota do sino: ataque de 12 ms e queda exponencial, sem estalo no começo. */
function tone(
  ac: AudioContext,
  freq: number,
  { at = 0, dur = 0.8, gain = 0.1, attack = 0.012 }: { at?: number; dur?: number; gain?: number; attack?: number },
) {
  const start = ac.currentTime + at
  const osc = ac.createOscillator()
  const env = ac.createGain()
  osc.type = 'sine'
  osc.frequency.setValueAtTime(freq, start)
  env.gain.setValueAtTime(0.0001, start)
  env.gain.exponentialRampToValueAtTime(gain, start + attack)
  env.gain.exponentialRampToValueAtTime(0.0001, start + dur)
  osc.connect(env).connect(ac.destination)
  osc.start(start)
  osc.stop(start + dur + 0.05)
}

function bell(up: boolean) {
  const ac = audio()
  if (!ac) return
  // Entrada: ré4 (392 Hz). Saída: ré3 (294 Hz), mais grave e mais curta.
  const root = up ? 392 : 294
  tone(ac, root, { dur: up ? 0.9 : 0.8 })
  // Harmônicos levemente desafinados (2.02 / 3.01) dão o brilho metálico do sino.
  tone(ac, root * 2.02, { dur: 0.65, gain: 0.045 })
  tone(ac, root * 3.01, { dur: 0.4, gain: 0.018 })
  // A quinta é o que faz a entrada "subir" e a saída "descer" aos ouvidos.
  tone(ac, up ? root * 1.5 : root * 0.75, { at: 0.09, dur: 0.8, gain: 0.06 })
}

export function playJoin() {
  if (!readSettings().sounds.join) return
  bell(true)
}

export function playLeave() {
  if (!readSettings().sounds.join) return
  bell(false)
}

/**
 * Convite chegando: duas notas que sobem, mais curtas e agudas que o sino da sala —
 * dá para distinguir "alguém entrou" de "estão me chamando" sem olhar a tela.
 */
export function playInvite() {
  if (!readSettings().sounds.invite) return
  const ac = audio()
  if (!ac) return
  tone(ac, 587.33, { dur: 0.32, gain: 0.07 })
  tone(ac, 880, { at: 0.15, dur: 0.45, gain: 0.06 })
}
