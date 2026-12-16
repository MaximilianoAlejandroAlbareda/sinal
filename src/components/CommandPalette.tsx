import { useEffect, useRef, useState } from 'react'
import { useDialogFocus } from '../hooks/useDialogFocus'
import { ScreenIcon } from './room/icons'

export type PaletteItem = {
  id: string
  group: string
  label: string
  meta?: string
  icon?: 'plus' | 'screen' | 'gear'
  avatar?: string
  run: () => void
}

type Props = {
  open: boolean
  onClose: () => void
  items: PaletteItem[]
}

const GROUP_ORDER = ['Ações', 'Salas recentes', 'Amigos']

function normalize(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

export function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
      <circle cx="11" cy="11" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M15.8 15.8 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
      <path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

function GearIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
      <circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  )
}

function ItemIcon({ item }: { item: PaletteItem }) {
  if (item.avatar !== undefined) return <span className="pal-av">{item.avatar}</span>
  return (
    <span className="pal-ico">
      {item.icon === 'plus' ? <PlusIcon /> : item.icon === 'gear' ? <GearIcon /> : <ScreenIcon />}
    </span>
  )
}

export default function CommandPalette({ open, onClose, items }: Props) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const panelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useDialogFocus(panelRef, { open, onClose })

  useEffect(() => {
    if (!open) return
    setQuery('')
    setSelected(0)
    inputRef.current?.focus()
  }, [open])

  const needle = normalize(query.trim())
  const visible = needle
    ? items.filter((item) => normalize(`${item.label} ${item.meta ?? ''}`).includes(needle))
    : items
  const groups = GROUP_ORDER.map((group) => ({
    group,
    entries: visible.filter((item) => item.group === group),
  })).filter((entry) => entry.entries.length > 0)
  const flat = groups.flatMap((entry) => entry.entries)
  const activeIndex = flat.length ? Math.min(selected, flat.length - 1) : -1
  const active = activeIndex >= 0 ? flat[activeIndex] : null

  useEffect(() => {
    if (!open || activeIndex < 0) return
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
    node?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex])

  if (!open) return null

  function choose(item: PaletteItem) {
    onClose()
    item.run()
  }

  let index = -1

  return (
    <div className="pal-layer" onMouseDown={onClose}>
      <div
        ref={panelRef}
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Buscar"
        onMouseDown={(event) => event.stopPropagation()}
        tabIndex={-1}
      >
        <div className="pal-input">
          <SearchIcon />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setSelected(0)
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                if (flat.length) setSelected((activeIndex + 1) % flat.length)
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                if (flat.length) setSelected((activeIndex - 1 + flat.length) % flat.length)
              } else if (event.key === 'Enter') {
                event.preventDefault()
                if (active) choose(active)
              }
            }}
            placeholder="Buscar salas, amigos ou ações…"
            aria-label="Buscar"
          />
          <kbd>Esc</kbd>
        </div>
        <div className="pal-list" ref={listRef} role="listbox" aria-label="Resultados">
          {groups.map((entry) => (
            <div key={entry.group} className="pal-group-wrap">
              <div className="pal-group">{entry.group}</div>
              {entry.entries.map((item) => {
                index += 1
                const itemIndex = index
                const current = itemIndex === activeIndex
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={current}
                    data-index={itemIndex}
                    className={current ? 'pal-item is-sel' : 'pal-item'}
                    onMouseMove={() => setSelected(itemIndex)}
                    onClick={() => choose(item)}
                  >
                    <ItemIcon item={item} />
                    <span className="pal-label">{item.label}</span>
                    {item.meta && <span className="pal-meta">{item.meta}</span>}
                  </button>
                )
              })}
            </div>
          ))}
          {flat.length === 0 && <p className="pal-empty">Nada encontrado.</p>}
        </div>
        <div className="pal-foot">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> navegar
          </span>
          <span>
            <kbd>Enter</kbd> abrir
          </span>
          <span>
            <kbd>Esc</kbd> fechar
          </span>
        </div>
      </div>
    </div>
  )
}
