import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { useDialogFocus } from '../hooks/useDialogFocus'
import { personColor } from '../lib/people'
import Avatar from './Avatar'
import { ArrowIcon, PeopleIcon, PlusIcon, SearchIcon, TuneIcon } from './icons'
import { ScreenIcon } from './room/icons'

export type PaletteItem = {
  id: string
  group: string
  label: string
  meta?: string
  icon?: 'plus' | 'screen' | 'gear' | 'arrow' | 'people'
  person?: string
  live?: boolean
  run: () => unknown
}

type Props = {
  open: boolean
  onClose: () => void
  items: PaletteItem[]
}

const GROUP_ORDER = ['Ao vivo', 'Recentes', 'Amigos', 'Grupos', 'Ações']

function normalize(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

const ICONS = { plus: PlusIcon, gear: TuneIcon, arrow: ArrowIcon, people: PeopleIcon }

function ItemIcon({ item }: { item: PaletteItem }) {
  if (item.person !== undefined) return <Avatar name={item.person} size="sm" />
  const Icon = item.icon && item.icon !== 'screen' ? ICONS[item.icon] : null
  return <span className="pal-ico">{Icon ? <Icon size={18} /> : <ScreenIcon />}</span>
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
            placeholder="Salas, amigos ou ações"
            aria-label="Buscar"
          />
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
                    className={`pal-item${current ? ' is-sel' : ''}${item.live ? ' is-live' : ''}`}
                    style={item.person ? ({ '--person': personColor(item.person) } as CSSProperties) : undefined}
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
      </div>
    </div>
  )
}
