import { readSettings } from './settings'

let ctx: AudioContext | null = null

function audio(): AudioContext | null {
  try {
    if (!ctx) ctx = new AudioContext()
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    return ctx
  } catch {
    return null
  }
}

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
  const root = up ? 392 : 294
  tone(ac, root, { dur: up ? 0.9 : 0.8 })
  tone(ac, root * 2.02, { dur: 0.65, gain: 0.045 })
  tone(ac, root * 3.01, { dur: 0.4, gain: 0.018 })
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

export function playInvite() {
  if (!readSettings().sounds.invite) return
  const ac = audio()
  if (!ac) return
  tone(ac, 587.33, { dur: 0.32, gain: 0.07 })
  tone(ac, 880, { at: 0.15, dur: 0.45, gain: 0.06 })
}
