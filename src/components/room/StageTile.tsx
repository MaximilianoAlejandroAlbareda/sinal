import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { hasAudibleAudio } from '../../lib/stage'
import { SELF_COLOR, personColor } from '../../lib/people'
import Avatar from '../Avatar'
import { EyeOffIcon } from './icons'

export default function StageTile({
  stream,
  camera,
  mirror = false,
  cameraOnly = false,
  name,
  self,
  voice = false,
  volume,
  lastVolume,
  onVolumeChange,
  videoRef,
  focused = false,
  focusable = false,
  lead = false,
  onToggleFocus,
  onHideSelf,
}: {
  stream: MediaStream
  camera?: MediaStream
  mirror?: boolean
  cameraOnly?: boolean
  name: string
  self: boolean
  voice?: boolean
  volume: number
  lastVolume: number
  onVolumeChange: (volume: number, last: number) => void
  videoRef?: RefObject<HTMLVideoElement>
  focused?: boolean
  focusable?: boolean
  lead?: boolean
  onToggleFocus?: () => void
  onHideSelf?: () => void
}) {
  const ownRef = useRef<HTMLVideoElement>(null)
  const cameraRef = useRef<HTMLVideoElement>(null)
  const elementRef = videoRef ?? ownRef
  const [hasAudio, setHasAudio] = useState(false)
  const [cameraFrames, setCameraFrames] = useState(false)
  const [needsTap, setNeedsTap] = useState(false)
  const [aspect, setAspect] = useState(16 / 9)

  const silent = self || volume === 0 || needsTap

  useEffect(() => {
    if (elementRef.current) elementRef.current.srcObject = stream
  }, [elementRef, stream])

  useEffect(() => {
    const element = elementRef.current
    if (!element) return
    const measure = () => {
      if (element.videoWidth && element.videoHeight) setAspect(element.videoWidth / element.videoHeight)
    }
    measure()
    element.addEventListener('loadedmetadata', measure)
    element.addEventListener('resize', measure)
    return () => {
      element.removeEventListener('loadedmetadata', measure)
      element.removeEventListener('resize', measure)
    }
  }, [elementRef, stream])

  useEffect(() => {
    const element = cameraRef.current
    if (!element || !camera) return
    element.srcObject = camera
    void element.play().catch(() => {})
  }, [camera])

  useEffect(() => {
    const element = cameraRef.current
    if (!camera || !element) {
      setCameraFrames(false)
      return
    }
    if (typeof element.requestVideoFrameCallback !== 'function') {
      setCameraFrames(true)
      return
    }
    setCameraFrames(false)
    let alive = true
    let frames = 0
    const onFrame = () => {
      if (!alive) return
      frames += 1
      element.requestVideoFrameCallback(onFrame)
    }
    element.requestVideoFrameCallback(onFrame)
    const timer = window.setInterval(() => {
      if (!alive) return
      setCameraFrames(frames > 0)
      frames = 0
    }, 400)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [camera])

  useEffect(() => {
    const element = elementRef.current
    if (!element) return
    const started = element.play()
    if (!started) return
    void started.catch((error: DOMException) => {
      if (silent || element.paused === false) return
      if (error && error.name !== 'NotAllowedError') return
      element.muted = true
      void element.play().catch(() => {})
      if (hasAudio) setNeedsTap(true)
    })
  }, [elementRef, stream, silent, hasAudio])

  function enableSound() {
    if (!needsTap) return
    const element = elementRef.current
    setNeedsTap(false)
    if (!element) return
    element.muted = self || volume === 0
    void element.play().catch(() => {})
  }

  useEffect(() => {
    if (elementRef.current) elementRef.current.volume = volume
  }, [elementRef, volume, stream])

  useEffect(() => {
    const sync = () => setHasAudio(hasAudibleAudio(stream))
    const bound = new Set<MediaStreamTrack>()
    const bind = () => {
      for (const track of stream.getAudioTracks()) {
        if (bound.has(track)) continue
        bound.add(track)
        track.addEventListener('mute', sync)
        track.addEventListener('unmute', sync)
        track.addEventListener('ended', sync)
      }
      sync()
    }
    bind()
    stream.addEventListener('addtrack', bind)
    stream.addEventListener('removetrack', bind)
    return () => {
      stream.removeEventListener('addtrack', bind)
      stream.removeEventListener('removetrack', bind)
      for (const track of bound) {
        track.removeEventListener('mute', sync)
        track.removeEventListener('unmute', sync)
        track.removeEventListener('ended', sync)
      }
    }
  }, [stream])

  function toggleMute() {
    if (volume > 0) {
      onVolumeChange(0, volume)
      return
    }
    const restore = lastVolume > 0 ? lastVolume : 1
    enableSound()
    onVolumeChange(restore, restore)
  }

  return (
    <div
      className={`stage-cell${lead ? ' is-lead' : ''}`}
      style={{ '--aspect': aspect, '--person': self ? SELF_COLOR : personColor(name) } as CSSProperties}
    >
      <div className={`video-frame${focused ? ' is-focused' : ''}`}>
        {focusable && (
          <button
            type="button"
            className="tile-focus"
            onClick={() => onToggleFocus?.()}
            aria-label={focused ? 'Voltar à grade' : `Focar a transmissão de ${name}`}
          />
        )}

        <video
          ref={elementRef}
          className={`tile-screen${mirror ? ' is-mirrored' : ''}`}
          autoPlay
          playsInline
          muted={silent}
        />


        {camera && (
          <video
            ref={cameraRef}
            className={`tile-pip${self ? ' is-mirrored' : ''}${cameraFrames ? '' : ' is-waiting'}`}
            autoPlay
            playsInline
            muted
          />
        )}


        {focused && (
          <button
            type="button"
            className="tile-back"
            onClick={() => onToggleFocus?.()}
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

        <div className="tile-plate">
          <Avatar name={name} self={self} size="sm" />
          <span className="tile-plate-name">{self ? 'Você' : name}</span>

          {self && onHideSelf && (
            <button
              type="button"
              className="tile-plate-eye"
              onClick={() => onHideSelf()}
              title="Ocultar preview"
              aria-label="Ocultar preview"
            >
              <EyeOffIcon />
            </button>
          )}
        </div>

        <div className="stage-tools">

          {!self && needsTap && hasAudio && (
            <button type="button" className="button" onClick={enableSound}>
              Ativar som
            </button>
          )}

          {!self && hasAudio && !cameraOnly && (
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
                  onVolumeChange(next, next > 0 ? next : lastVolume)
                }}
                style={{ ['--fill' as string]: `${volume * 100}%` } as CSSProperties}
              />
            </div>
          )}
          {!self && !hasAudio && !voice && !cameraOnly && (
            <span className="stage-hint" title="Quem transmite está sem áudio">
              Sem áudio
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
