import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  buildDiagnosticReport,
  getLogSnapshot,
  readMetrics,
  subscribeDiagnostics,
  type LogEvent,
} from '../../lib/diagnostics'
import { describeAudioTracks, describeVideoTrack } from '../../lib/captureConfig'
import { qpThresholdsFor } from '../../lib/adaptive'
import type { Peer } from '../../lib/signaling'
import type { RoomState, StreamStats, ViewerStat } from '../../lib/useRoom'

const LEVEL_COLOR: Record<LogEvent['level'], string> = {
  debug: '#8b8b96',
  info: '#a5b4fc',
  warn: '#fbbf24',
  error: '#f87171',
}

const time = (at: number) => new Date(at).toLocaleTimeString('pt-BR', { hour12: false })

/**
 * Painel de depuração (Ctrl+Shift+D, ou abra a sala com ?debug=1). Mostra o que o
 * navegador realmente entregou da captura, o que o encoder está produzindo e o
 * histórico de eventos — sem abrir as ferramentas de desenvolvedor.
 *
 * Só o miolo rola: o cabeçalho e o rodapé (botão de copiar) ficam fixos, então o
 * botão não se desloca conforme os eventos chegam.
 */
export default function DebugPanel({
  code,
  state,
  stats,
  viewerStats,
  peers,
  localStream,
  sharing,
  onClose,
}: {
  code: string
  state: RoomState
  stats: StreamStats
  viewerStats: ViewerStat[]
  peers: Peer[]
  localStream: MediaStream | null
  sharing: boolean
  onClose: () => void
}) {
  const events = useSyncExternalStore(subscribeDiagnostics, getLogSnapshot, getLogSnapshot)
  const [copied, setCopied] = useState('')
  const listRef = useRef<HTMLOListElement>(null)
  const video = describeVideoTrack(localStream)
  const audio = describeAudioTracks(localStream)
  const metrics = Object.entries(readMetrics()).sort(([a], [b]) => a.localeCompare(b))

  // O encoder é escolha do navegador, não do app: só o outbound-rtp diz se a
  // codificação saiu em hardware (Media Foundation/NVENC) ou software (OpenH264).
  // Sem espectador não existe outbound-rtp, então as linhas ficam vazias até alguém
  // entrar na sala.
  const encoders = [...new Set(stats.peers.map((peer) => peer.encoderImplementation).filter(Boolean))]
  const hardware = [...new Set(stats.peers.map((peer) => peer.powerEfficientEncoder))]
  const acceleration =
    hardware.includes(true) && hardware.includes(false)
      ? 'misto'
      : hardware.includes(true)
        ? 'sim'
        : hardware.includes(false)
          ? 'não'
          : 'não informado'
  const screenPeer = stats.peers.find((peer) => peer.role === 'screen') ?? stats.peers[0]
  const qpLimits = screenPeer ? qpThresholdsFor(screenPeer.codec) : null

  // Mais novo embaixo, como um log de terminal: o acompanhamento é para baixo.
  useEffect(() => {
    const list = listRef.current
    if (list) list.scrollTop = list.scrollHeight
  }, [events])

  async function copyReport() {
    const report = buildDiagnosticReport({
      room: { code, state, sharing },
      capture: { video, audio, constraints: 'ver captureConfig.ts' },
      stats,
      viewer: viewerStats,
      peers: peers.map((peer) => ({ id: peer.id, client: peer.client, name: peer.name, live: peer.live })),
    })
    try {
      await navigator.clipboard.writeText(report)
      setCopied('Relatório copiado.')
    } catch {
      setCopied('Não foi possível copiar — veja o console.')
      console.info('[sinal] relatório de diagnóstico\n' + report)
    }
  }

  return (
    <aside className="debug-panel" aria-label="Diagnóstico da transmissão">
      <header>
        <strong>Diagnóstico</strong>
        <span className="debug-room">{code}</span>
        <button type="button" className="debug-close" onClick={onClose} aria-label="Fechar diagnóstico">
          ×
        </button>
      </header>

      <div className="debug-body">
        <section>
          <h4>Captura {sharing ? 'no ar' : 'parada'}</h4>
          {video ? (
            <dl>
              <dt>fonte</dt>
              <dd title={video.label}>{video.label || '(sem rótulo)'}</dd>
              <dt>tamanho</dt>
              <dd>
                {video.width}×{video.height} @ {Math.round(video.frameRate)} fps
              </dd>
              <dt>track</dt>
              <dd>
                {video.readyState}
                {video.muted ? ' (muted)' : ''}
              </dd>
              <dt>áudio</dt>
              <dd>{audio.count ? `${audio.count} track(s), ${audio.readyState.join('/')}` : 'sem áudio'}</dd>
              <dt>câmera</dt>
              <dd>
                {stats.camera
                  ? `${stats.camera.width}×${stats.camera.height} @ ${stats.camera.fps} fps`
                  : 'desligada'}
              </dd>
            </dl>
          ) : (
            <p className="debug-muted">Nada sendo capturado.</p>
          )}
        </section>

        <section>
          <h4>Encoder</h4>
          <dl>
            <dt>saída</dt>
            <dd>{stats.outKbps} kb/s</dd>
            <dt>frames</dt>
            <dd>{stats.sentFrames}</dd>
            <dt>espectadores</dt>
            <dd>{stats.connectedPeers}</dd>
            <dt>codificador</dt>
            <dd title={encoders.join(' · ')}>{encoders.join(' · ') || 'não informado'}</dd>
            <dt>hardware</dt>
            <dd>{acceleration}</dd>
            <dt>codec</dt>
            <dd>{screenPeer?.codec || 'não informado'}</dd>
            <dt>teto</dt>
            <dd>
              {screenPeer
                ? `${screenPeer.maxBitrateKbps} kb/s (fixo) · ${screenPeer.maxFramerate} fps · escala ${screenPeer.scale}`
                : 'não informado'}
            </dd>
            <dt>limite</dt>
            <dd title={screenPeer ? JSON.stringify(screenPeer.limiterDurations) : undefined}>
              {screenPeer?.limiter || 'não informado'}
            </dd>
            <dt>QP alto</dt>
            <dd>{qpLimits ? `${qpLimits.high} (${screenPeer?.codec || 'sem codec'})` : 'não informado'}</dd>
          </dl>
          {stats.peers.length > 0 && (
            <table className="debug-table">
              <thead>
                <tr>
                  <th>peer</th>
                  <th>papel</th>
                  <th>kb/s/alvo</th>
                  <th>fps</th>
                  <th title="fps entregue pela captura, antes do encoder">cap</th>
                  <th>res</th>
                  <th title={qpLimits ? `QP médio; limiar alto ${qpLimits.high} para ${screenPeer?.codec}` : 'QP médio'}>
                    QP
                  </th>
                  <th title="bits por pixel por quadro no alvo do encoder; abaixo de ~0,06 a imagem blocosa">
                    bit/px
                  </th>
                  <th>rtt</th>
                  <th>limite</th>
                </tr>
              </thead>
              <tbody>
                {stats.peers.map((peer) => (
                  <tr
                    key={`${peer.id}:${peer.role}`}
                    title={`rota ${peer.route || '—'} · banda estimada ${peer.availableKbps ?? '—'} kb/s · máx ${peer.maxBitrateKbps} kb/s / ${peer.maxFramerate} fps / escala ${peer.scale} · codec ${peer.codec || '—'} · NACK ${peer.nack}, PLI ${peer.pli}, FIR ${peer.fir} · captura ${peer.captureFps} fps · encode ${peer.encodeMs} ms · fila ${peer.sendDelayMs} ms · ${JSON.stringify(peer.limiterDurations)}`}
                  >
                    <td>{peer.id.slice(0, 6)}</td>
                    <td>{peer.role === 'camera' ? 'câmera' : 'tela'}</td>
                    <td title="atual / alvo interno do encoder">
                      {peer.kbps}/{peer.targetKbps || '—'}
                    </td>
                    <td>{peer.fps}</td>
                    <td>{peer.captureFps || '—'}</td>
                    <td>
                      {peer.width}×{peer.height}
                    </td>
                    <td
                      title={
                        qpLimits
                          ? `compressão média por quadro; limiar alto ${qpThresholdsFor(peer.codec).high} (${peer.codec || 'sem codec'})`
                          : 'compressão média por quadro'
                      }
                    >
                      {peer.qp === null ? '—' : peer.qp}
                    </td>
                    <td>{peer.bpp || '—'}</td>
                    <td>{peer.rtt === null ? '—' : `${peer.rtt} ms`}</td>
                    <td>{peer.limiter || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section>
          <h4>Recebendo</h4>
          {viewerStats.length === 0 ? (
            <p className="debug-muted">Nenhuma transmissão chegando.</p>
          ) : (
            <>
              <table className="debug-table">
                <thead>
                  <tr>
                    <th>peer</th>
                    <th>papel</th>
                    <th>kb/s</th>
                    <th>fps</th>
                    <th>res</th>
                    <th>jitter</th>
                    <th>perda</th>
                    <th>rtt</th>
                  </tr>
                </thead>
                <tbody>
                  {viewerStats.map((row) => (
                    <tr
                      key={`${row.id}:${row.role}`}
                      title={`rota ${row.route || '—'} · áudio ${row.audioKbps} kb/s, jitter ${row.audioJitterMs} ms · ${row.freezes} congelamento(s), ${row.freezeMs} ms no total · decodificador ${row.decoder || '—'} · buffer ${row.jitterBufferMs} ms · NACK ${row.nack}, PLI ${row.pli}`}
                    >
                      <td>{row.id.slice(0, 6)}</td>
                      <td>{row.role === 'camera' ? 'câmera' : 'tela'}</td>
                      <td>{row.kbps}</td>
                      <td>{row.fps}</td>
                      <td>
                        {row.width}×{row.height}
                      </td>
                      <td>{row.jitterMs} ms</td>
                      <td>{row.lossPct}%</td>
                      <td>{row.rtt === null ? '—' : `${row.rtt} ms`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {viewerStats.some((row) => row.droppedFrames > 0) && (
                <p className="debug-muted">
                  quadros descartados na última amostra:{' '}
                  {viewerStats.reduce((sum, row) => sum + row.droppedFrames, 0)}
                </p>
              )}
            </>
          )}
        </section>

        <section>
          <h4>Métricas</h4>
          {metrics.length === 0 && <p className="debug-muted">Nenhuma amostra ainda.</p>}
          <ul className="debug-metrics">
            {metrics.map(([name, sample]) => (
              <li key={name}>
                <span>{name}</span>
                <span>
                  {sample.value} <em>(máx {sample.max})</em>
                </span>
              </li>
            ))}
          </ul>
        </section>

        <section className="debug-events">
          <h4>
            Eventos <span className="debug-muted">({events.length})</span>
          </h4>
          <ol ref={listRef}>
            {events.slice(-40).map((event) => (
              <li key={event.id} style={{ color: LEVEL_COLOR[event.level] }}>
                <time>{time(event.at)}</time> <strong>{event.scope}</strong> {event.message}
                {event.data && <pre>{JSON.stringify(event.data)}</pre>}
              </li>
            ))}
          </ol>
        </section>
      </div>

      <footer>
        <button type="button" className="button ghost small" onClick={() => void copyReport()}>
          Copiar relatório
        </button>
        {copied && <span className="debug-muted">{copied}</span>}
      </footer>
    </aside>
  )
}
