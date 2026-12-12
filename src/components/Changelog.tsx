import { useEffect, useRef, useState } from 'react'
import { KIND_LABEL, RELEASES, formatDate, hasUnseen, markSeen } from '../lib/changelog'
import { useDialogFocus } from '../hooks/useDialogFocus'

/**
 * Botão "Novidades" da tela inicial e o painel que lista o que mudou.
 * O ponto ao lado do botão aparece só até a pessoa abrir o painel uma vez por versão.
 */
export default function Changelog() {
  const [open, setOpen] = useState(false)
  const [unseen, setUnseen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setUnseen(hasUnseen())
  }, [])

  // Esc fecha e o foco fica preso no painel enquanto ele está aberto: o mouse pode não
  // estar perto, e o Tab não pode ir para a tela coberta atrás dele.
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
        className="changelog-button"
        onClick={show}
        aria-label={unseen ? 'Novidades, há novidades não vistas' : undefined}
      >
        Novidades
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
