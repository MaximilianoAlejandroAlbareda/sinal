// Decisão de o que aparece no palco, fora do React: quais transmissões viram tile,
// qual vídeo é o principal e quando a câmera entra como PiP.
//
// O ponto que já voltou a dar problema mais de uma vez: a track remota continua
// "live" muito depois de a mídia parar de chegar (o sender faz replaceTrack(null) e a
// m-line fica de pé). Track viva não é imagem, e `muted` também não resolve: medido no
// app, a track recebida continuou sem `muted` mais de 9 s depois de a tela ser
// encerrada. A última palavra aqui é `delivered`, dos bytes que chegam por papel; a
// sinalização (`screen`) só antecipa o que ela já sabe, e só quando o servidor manda.

import type { Peer } from './signaling'

type VideoTrackLike = { readyState: string }

type VideoStreamLike = { getVideoTracks(): VideoTrackLike[] }

// Quais vídeos de um peer entregaram mídia ao espectador, por papel.
export type DeliveredRoles = { screen: boolean; camera: boolean }

export type StageTile<S> = {
  id: string
  stream: S
  // Câmera do mesmo transmissor, quando há tela e câmera no ar ao mesmo tempo: ela
  // entra como PiP do mesmo tile em vez de ocupar uma vaga na grade.
  camera?: S
  name: string
  client: string
  self: boolean
  // O vídeo principal é a própria câmera (não há tela). É o único caso em que o
  // preview local aparece espelhado: uma tela compartilhada nunca é espelhada.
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

  // O preview local segue as tracks: quem acabou de ligar a câmera vê a imagem na
  // hora, sem esperar amostra de estatística.
  if (self && (self.screen || self.camera)) {
    const screenLive = hasLiveVideo(self.screen)
    const cameraLive = hasLiveVideo(self.camera)
    tiles.push({
      id: 'self',
      stream: (screenLive ? self.screen : self.camera) as S,
      camera: screenLive && cameraLive ? (self.camera as S) : undefined,
      name: `${self.name} (você)`,
      client: self.client,
      self: true,
      cameraOnly: !screenLive,
    })
  }

  for (const peer of input.peers) {
    if (!peer.live) continue
    // `video` é a palavra final de quem transmite: quem só abriu o microfone não tem
    // imagem nenhuma. Sem esta checagem, a track da tela de uma transmissão anterior
    // (parada por replaceTrack, que continua "ao vivo" no espectador) deixava um tile
    // preto — e o dock anunciava a pessoa como "transmitindo".
    if (peer.video === false) continue
    const remote = input.remoteStreams.get(peer.id)
    if (!remote) continue
    const roles = input.delivered.get(peer.id)
    // Tela: a sinalização pode dizer que ela saiu (`screen: false`), a track pode ter
    // morrido e é a mídia que chegou que fecha a conta. Sem `delivered` o espectador
    // punha no palco a m-line da tela (sem frames, preta) e a câmera no PiP quando a
    // pessoa transmitia só a câmera.
    const screenLive = peer.screen !== false && Boolean(roles?.screen) && hasLiveVideo(remote.screen)
    const cameraLive = Boolean(roles?.camera) && hasLiveVideo(remote.camera)
    // Sem mídia em nenhum dos dois não há imagem: a conexão já morreu e o servidor
    // ainda não tirou a pessoa da lista.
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

// Track de áudio remota nasce `muted` e só deixa de estar quando chegam pacotes: é o
// que separa "esta transmissão tem som" de uma m-line de áudio negociada sem mídia
// (o caso de quem transmite só a câmera, em que o controle de volume aparecia sem
// haver som nenhum para ajustar).
export function hasAudibleAudio(
  stream: { getAudioTracks(): { readyState: string; muted?: boolean }[] } | null | undefined,
): boolean {
  return Boolean(
    stream?.getAudioTracks().some((track) => track.readyState === 'live' && track.muted !== true),
  )
}
