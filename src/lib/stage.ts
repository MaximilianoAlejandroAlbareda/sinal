import type { Peer } from './signaling'

type VideoTrackLike = { readyState: string }

type VideoStreamLike = { getVideoTracks(): VideoTrackLike[] }

export type DeliveredRoles = { screen: boolean; camera: boolean }

export type StageTile<S> = {
  id: string
  stream: S
  camera?: S
  name: string
  client: string
  self: boolean
  cameraOnly: boolean
}

export function hasLiveVideo(stream: VideoStreamLike | null | undefined): boolean {
  return Boolean(stream?.getVideoTracks().some((track) => track.readyState === 'live'))
}

export function planStageTiles<S extends VideoStreamLike>(input: {
  self: { screen: S | null; camera: S | null; name: string; client: string } | null
  peers: Peer[]
  remoteStreams: Map<string, { screen: S; camera: S }>
  delivered: Map<string, DeliveredRoles>
}): StageTile<S>[] {
  const tiles: StageTile<S>[] = []
  const { self } = input

  if (self && (self.screen || self.camera)) {
    const screenLive = hasLiveVideo(self.screen)
    const cameraLive = hasLiveVideo(self.camera)
    const stream = screenLive ? self.screen : cameraLive ? self.camera : null
    if (stream) {
      tiles.push({
        id: 'self',
        stream,
        camera: screenLive && cameraLive ? (self.camera as S) : undefined,
        name: self.name,
        client: self.client,
        self: true,
        cameraOnly: !screenLive,
      })
    }
  }

  for (const peer of input.peers) {
    if (!peer.live) continue
    if (peer.video === false) continue
    const remote = input.remoteStreams.get(peer.id)
    if (!remote) continue
    const roles = input.delivered.get(peer.id)
    const screenLive = peer.screen !== false && Boolean(roles?.screen) && hasLiveVideo(remote.screen)
    const cameraLive = Boolean(roles?.camera) && hasLiveVideo(remote.camera)
    if (!screenLive && !cameraLive) continue
    tiles.push({
      id: peer.id,
      stream: screenLive ? remote.screen : remote.camera,
      camera: screenLive && cameraLive ? remote.camera : undefined,
      name: peer.name,
      client: peer.client ?? peer.name,
      self: false,
      cameraOnly: !screenLive,
    })
  }

  return tiles
}

export function hasAudibleAudio(
  stream: { getAudioTracks(): { readyState: string; muted?: boolean }[] } | null | undefined,
): boolean {
  return Boolean(
    stream?.getAudioTracks().some((track) => track.readyState === 'live' && track.muted !== true),
  )
}
