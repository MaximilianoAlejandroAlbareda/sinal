import type { Friend } from './presence'
import type { StorageLike } from './settings'

export const LIVE_ALERTS_KEY = 'sinal:avisos-ao-vivo'
export const LIVE_GAP_MS = 2 * 60 * 1000

export function readLiveAlerts(storage: StorageLike = localStorage): string[] {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(LIVE_ALERTS_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

export function writeLiveAlerts(ids: string[], storage: StorageLike = localStorage) {
  try {
    storage.setItem(LIVE_ALERTS_KEY, JSON.stringify(ids))
  } catch {
  }
}

export type LiveWatch = Map<string, { live: boolean; at: number }>

export function watchLive(
  watch: LiveWatch,
  friends: Friend[],
  options: { alerts: string[]; room: string | null; now: number },
): Friend[] {
  const started: Friend[] = []
  for (const friend of friends) {
    const live = Boolean(friend.streaming)
    const before = watch.get(friend.id)
    if (live && before && !before.live && options.now - before.at > LIVE_GAP_MS) {
      if (options.alerts.includes(friend.id) && friend.streaming !== options.room) started.push(friend)
    }
    if (!before) watch.set(friend.id, { live, at: live ? options.now : Number.NEGATIVE_INFINITY })
    else if (live || before.live) watch.set(friend.id, { live, at: options.now })
  }
  return started
}
