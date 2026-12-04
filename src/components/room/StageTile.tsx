import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'

// Um transmissor no palco. O volume é de cada transmissão mas mora no RoomView, para
// sobreviver ao remount. Tela cheia não mora aqui: quem expande é o dock (a janela
// inteira) e o foco (uma transmissão ocupando o palco).
export default function StageTile({
  stream,
  camera,
  mirror = false,
  name,
  self,
  volume,
  lastVolume,
  onVolumeChange,
  videoRef,
  focused = false,
  focusable = false,
  onToggleFocus,
}: {
  stream: MediaStream
  // Câmera de quem transmite, mostrada como PiP sobre a tela. Quando é a única
  // imagem (transmissão só da câmera), ela chega em `stream` e isto fica indefinido.
  camera?: MediaStream
  // Espelha o vídeo principal: só quando ele é a própria câmera do preview local.
  mirror?: boolean
  name: string
  self: boolean
  // Volume da transmissão, vindo do RoomView (0 = mudo) e o último nível usado.
  volume: number
  lastVolume: number
  onVolumeChange: (volume: number, last: number) => void
  // Só o tile do preview alimenta a checagem de proporção da captura (refit).
  videoRef?: RefObject<HTMLVideoElement>
  // Foco no palco: a transmissão clicada ocupa tudo; as outras nem são montadas.
  focused?: boolean
  // Com uma transmissão só não há o que focar: o tile não vira clicável.
  focusable?: boolean
  onToggleFocus?: () => void
}) {
  const ownRef = useRef<HTMLVideoElement>(null)
  const cameraRef = useRef<HTMLVideoElement>(null)
  const elementRef = videoRef ?? ownRef
  const [hasAudio, setHasAudio] = useState(false)
  // O navegador bloqueou o autoplay porque o som ainda não foi liberado por um clique.
  const [needsTap, setNeedsTap] = useState(false)

  const silent = self || volume === 0 || needsTap

  useEffect(() => {
    if (elementRef.current) elementRef.current.srcObject = stream
  }, [elementRef, stream])

  // O PiP da câmera é um elemento próprio: recebe o stream dele e toca sempre mudo
  // (o áudio é o da captura da tela, no vídeo principal).
  useEffect(() => {
    const element = cameraRef.current
    if (!element || !camera) return
    element.srcObject = camera
    void element.play().catch(() => {})
  }, [camera])

  // Autoplay com som só é liberado depois de um clique na página. Quem abre o link
  // direto não clica em nada — o nome já está salvo, então nem a tela de entrada
  // aparece — e o vídeo da transmissão ficava preto: a track chegava e o <video>
  // simplesmente não começava a tocar. Aqui a imagem começa muda (o que sempre é
  // permitido) e o som vira um botão, em vez de uma tela preta sem explicação.
  useEffect(() => {
    const element = elementRef.current
    if (!element) return
    const started = element.play()
    if (!started) return
    void started.catch((error: DOMException) => {
      if (silent || element.paused === false) return
      // Só o bloqueio de autoplay interessa; trocar de stream aborta o play antigo.
      if (error && error.name !== 'NotAllowedError') return
      element.muted = true
      void element.play().catch(() => {})
      if (hasAudio) setNeedsTap(true)
    })
  }, [elementRef, stream, silent, hasAudio])

  // Chamado de dentro de um clique (o gesto que o navegador exige) para devolver o som.
  function enableSound() {
    if (!needsTap) return
    const element = elementRef.current
    setNeedsTap(false)
    if (!element) return
    element.muted = self || volume === 0
    void element.play().catch(() => {})
  }

  // O volume vive no elemento de vídeo e não sobrevive à troca de stream: sem
  // reaplicar, um <video> recém-criado voltaria a tocar a 100%.
  useEffect(() => {
    if (elementRef.current) elementRef.current.volume = volume
  }, [elementRef, volume, stream])

  // A track de áudio chega em um evento separado do vídeo e pode nem existir: sem
  // isso o botão de som ficava ativo sem nada para silenciar.
  useEffect(() => {
    const sync = () => setHasAudio(stream.getAudioTracks().length > 0)
    sync()
    stream.addEventListener('addtrack', sync)
    stream.addEventListener('removetrack', sync)
    return () => {
      stream.removeEventListener('addtrack', sync)
      stream.removeEventListener('removetrack', sync)
    }
  }, [stream])

  // Clicar no quadro foca a transmissão; clicar de novo na principal volta à grade.
  function activate() {
    if (!focusable) return
    onToggleFocus?.()
  }

  // Clicar no ícone alterna mudo e o último volume usado, como no player do YouTube.
  function toggleMute() {
    if (volume > 0) {
      onVolumeChange(0, volume)
      return
    }
    const restore = lastVolume > 0 ? lastVolume : 1
    // Tirar do mudo também libera o som que o autoplay tinha bloqueado.
    enableSound()
    onVolumeChange(restore, restore)
  }

  return (
    <div
      className={`video-frame is-live${focused ? ' is-focused' : ''}`}
      role={focusable ? 'button' : undefined}
      tabIndex={focusable ? 0 : undefined}
      aria-label={focusable ? (focused ? 'Voltar à grade' : `Focar a transmissão de ${name}`) : undefined}
      onClick={focusable ? activate : undefined}
      onKeyDown={
        focusable
          ? (event) => {
              // Só o próprio quadro: Enter/Espaço num controle interno é do controle.
              if (event.target !== event.currentTarget) return
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              activate()
            }
          : undefined
      }
    >
      {/* Quem transmite já ouve o próprio áudio direto no sistema: tocar o preview
          aqui fazia o loopback recapturar esse som em laço (o retorno). */}
      <video ref={elementRef} className={mirror ? 'is-mirrored' : undefined} autoPlay playsInline muted={silent} />

      {/* Câmera do mesmo transmissor: um PiP sobre a tela, sem som. Para os demais a
          imagem é a normal; só o preview local aparece espelhado, como num espelho. */}
      {camera && (
        <video
          ref={cameraRef}
          className={`tile-pip${self ? ' is-mirrored' : ''}`}
          autoPlay
          playsInline
          muted
        />
      )}

      {/* Sair do foco: mesmo estilo dos controles, no hover, no topo-esquerdo. */}
      {focused && (
        <button
          type="button"
          className="tile-back"
          onClick={(event) => {
            event.stopPropagation()
            onToggleFocus?.()
          }}
          title="Voltar à grade"
          aria-label="Voltar à grade"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <path
              d="M15 6l-6 6 6 6"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}

      <span className={`tile-name${self ? '' : ' live'}`}>{name}</span>

      <div className="stage-tools" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
        {/* A imagem está no ar, mas o navegador só libera o som depois de um clique. */}
        {!self && needsTap && hasAudio && (
          <button type="button" className="button ghost small" onClick={enableSound}>
            Ativar som
          </button>
        )}
        {/* Sem track de áudio não há o que silenciar: um botão ativo aqui só confundia. */}
        {!self && hasAudio && (
          <div className={`volume${volume === 0 ? ' is-muted' : ''}`}>
            <button
              type="button"
              className="volume-icon"
              onClick={toggleMute}
              title={volume === 0 ? 'Ativar som' : 'Silenciar'}
              aria-label={volume === 0 ? 'Ativar som' : 'Silenciar'}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                <path d="M4 9.6h3.3L12 5.6v12.8L7.3 14.4H4z" fill="currentColor" />
                {volume === 0 ? (
                  <path
                    d="M16 9.5l4.5 5M20.5 9.5L16 14.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                  />
                ) : (
                  <>
                    <path
                      d="M15.6 9.1a4.3 4.3 0 0 1 0 5.8"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                    />
                    {volume > 0.5 && (
                      <path
                        d="M18.4 6.4a8.4 8.4 0 0 1 0 11.2"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                      />
                    )}
                  </>
                )}
              </svg>
            </button>
            <input
              type="range"
              className="volume-slider"
              min={0}
              max={1}
              step={0.01}
              value={volume}
              aria-label="Volume da transmissão"
              onChange={(event) => {
                const next = Number(event.target.value)
                if (next > 0) enableSound()
                // Arrastar para um nível também vira o "último volume" do unmute.
                onVolumeChange(next, next > 0 ? next : lastVolume)
              }}
              style={{ ['--fill' as string]: `${volume * 100}%` } as CSSProperties}
            />
          </div>
        )}
        {!self && !hasAudio && (
          <span className="stage-hint" title="Quem transmite está sem áudio">
            Sem áudio
          </span>
        )}
      </div>
    </div>
  )
}
