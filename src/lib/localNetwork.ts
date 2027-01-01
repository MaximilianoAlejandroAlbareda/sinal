export type LocalNetworkState = PermissionState | 'unknown'

export type LateVideo = 'permission' | 'failed'

const PERMISSION_NAMES = ['local-network', 'local-network-access']

type PermissionsLike = { query(descriptor: { name: string }): Promise<{ state: PermissionState }> }

export async function localNetworkState(permissions: PermissionsLike | undefined): Promise<LocalNetworkState> {
  if (!permissions) return 'unknown'
  for (const name of PERMISSION_NAMES) {
    try {
      return (await permissions.query({ name })).state
    } catch {
    }
  }
  return 'unknown'
}

export function explainLateVideo(input: {
  state: LocalNetworkState
  secure: boolean
  touch: boolean
  connection?: string
}): LateVideo {
  if (!input.secure || input.connection === 'cellular') return 'failed'
  if (input.state === 'denied' || input.state === 'prompt') return 'permission'
  return input.state === 'unknown' && input.touch ? 'permission' : 'failed'
}
