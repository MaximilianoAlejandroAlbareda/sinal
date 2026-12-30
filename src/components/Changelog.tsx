import { useEffect, useRef, useState } from 'react'
import { KIND_LABEL, RELEASES, formatDate, hasUnseen, markSeen } from '../lib/changelog'
import { useDialogFocus } from '../hooks/useDialogFocus'

export default function Changelog() {
  const [open, setOpen] = useState(false)
  const [unseen, setUnseen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setUnseen(hasUnseen())
  }, [])

  useDialogFocus(boxRef, { open, onClose: () => setOpen(false) })

  function show() {
    setOpen(true)
    setUnseen(false)
    markSeen()
  }

  return (
    <>
      <button
        type="button"
        className="top-link"
        onClick={show}
        aria-label={unseen ? 'Novidades, há novidades não vistas' : 'Novidades'}
      >
        <svg className="top-link-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path
            d="M4 10v4h3l8 4.5v-13L7 10zM18.5 9.5a4 4 0 0 1 0 5M8 14.5V19h2.5v-3.2"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span className="top-link-text">Novidades</span>
        {unseen && <span className="changelog-dot" aria-hidden="true" />}
      </button>

      {open && (
        <div className="overlay" onClick={() => setOpen(false)}>
          <div
            ref={boxRef}
            className="changelog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="changelog-title"
            tabIndex={-1}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="changelog-head">
              <div>
                <h2 id="changelog-title">O que mudou</h2>
                <p>Novidades, melhorias e correções de cada versão.</p>
              </div>
              <button type="button" className="button ghost small" onClick={() => setOpen(false)}>
                Fechar
              </button>
            </div>

            <div className="changelog-list">
              {RELEASES.map((release) => (
                <section className="release" key={release.version}>
                  <div className="release-head">
                    <span className="release-version">{release.version}</span>
                    <span className="release-date">{formatDate(release.date)}</span>
                  </div>
                  {release.groups.map((group) => (
                    <div className="release-group" key={group.kind}>
                      <span className={`release-kind kind-${group.kind}`}>{KIND_LABEL[group.kind]}</span>
                      <ul>
                        {group.items.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </section>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
