import type { CSSProperties, ReactNode, Ref } from 'react'
import Avatar from './Avatar'
import Logo from './Logo'
import { Beat } from './Wave'
import { HomeIcon, PanelIcon, PeopleIcon, PlusIcon, SearchIcon, TuneIcon } from './icons'
import { initial, personColor } from '../lib/people'
import type { Friend, Group } from '../lib/presence'

export type SidebarView = 'home' | 'friends' | 'group' | 'new-group' | 'settings' | 'room'

type Props = {
  view: SidebarView
  collapsed: boolean
  open: boolean
  name: string
  signedIn: boolean
  requests: number
  news: boolean
  inRoom: boolean
  live: Friend[]
  online: Friend[]
  groups: Group[]
  selectedGroup: string | null
  peopleRef: Ref<HTMLDivElement>
  onToggle: () => void
  onSearch: () => void
  onHome: () => void
  onFriends: () => void
  onGroup: (id: string) => void
  onNewGroup: () => void
  onSettings: () => void
  onJoin: (code: string) => void
  onInvite?: (friend: Friend) => void
}

function Line({
  icon,
  label,
  current = false,
  onClick,
  children,
}: {
  icon: ReactNode
  label: string
  current?: boolean
  onClick: () => void
  children?: ReactNode
}) {
  return (
    <button
      type="button"
      className="side-line"
      title={label}
      aria-label={label}
      aria-current={current ? 'page' : undefined}
      onClick={onClick}
    >
      <span className="side-icon">{icon}</span>
      <span className="side-text">{label}</span>
      {children}
    </button>
  )
}

export default function Sidebar(props: Props) {
  const { view, collapsed, open, name, requests, inRoom, live, online, groups } = props
  return (
    <aside
      id="p-side"
      className={`p-side${collapsed ? ' is-collapsed' : ''}${open ? ' is-open' : ''}`}
      aria-label="Navegação"
    >
      <div className="side-head">
        <Logo />
        <button
          type="button"
          className="icon-button side-toggle"
          title={collapsed ? 'Abrir a barra' : 'Recolher a barra'}
          aria-label={collapsed ? 'Abrir a barra' : 'Recolher a barra'}
          aria-expanded={!collapsed}
          aria-controls="p-side"
          onClick={props.onToggle}
        >
          <PanelIcon size={20} />
        </button>
      </div>

      <nav className="side-main" aria-label="Principal">
        <Line icon={<SearchIcon />} label="Buscar" onClick={props.onSearch}>
          <kbd className="side-text">Ctrl K</kbd>
        </Line>
        <Line icon={<HomeIcon />} label="Início" current={view === 'home'} onClick={props.onHome} />
        {props.signedIn && (
          <Line icon={<PeopleIcon />} label="Amigos" current={view === 'friends'} onClick={props.onFriends}>
            {requests > 0 && (
              <span className="side-badge" aria-label={`${requests} ${requests === 1 ? 'pedido' : 'pedidos'}`}>
                {requests}
              </span>
            )}
          </Line>
        )}
      </nav>

      <div className="side-people">
        <div ref={props.peopleRef} className="side-room" hidden={!inRoom} />

        {!inRoom && live.length > 0 && (
          <section aria-label="Ao vivo">
            <h2 className="side-label">
              <span>Ao vivo</span>
            </h2>
            {live.map((friend) => (
              <button
                key={friend.id}
                type="button"
                className="side-line"
                style={{ '--person': personColor(friend.name) } as CSSProperties}
                title={friend.name}
                aria-label={`Entrar na sala de ${friend.name}`}
                onClick={() => friend.streaming && props.onJoin(friend.streaming)}
              >
                <Avatar name={friend.name} size="sm" />
                <span className="side-text">{friend.name}</span>
                <Beat />
              </button>
            ))}
          </section>
        )}

        {online.length > 0 && (
          <section aria-label="Online">
            <h2 className="side-label">
              <span>Online</span>
            </h2>
            {online.map((friend) => (
              <div key={friend.id} className="side-line is-static" title={friend.name}>
                <Avatar name={friend.name} size="sm" />
                <span className="side-text">{friend.name}</span>
                {props.onInvite && (
                  <button
                    type="button"
                    className="side-invite"
                    aria-label={`Convidar ${friend.name}`}
                    onClick={() => props.onInvite?.(friend)}
                  >
                    Convidar
                  </button>
                )}
              </div>
            ))}
          </section>
        )}
      </div>

      <section className="side-groups" aria-label="Grupos">
        <h2 className="side-label">
          <span>Grupos</span>
        </h2>
        <div className="side-group-list">
          {groups.map((group) => (
            <button
              key={group.id}
              type="button"
              className="side-line"
              title={group.name}
              aria-label={group.name}
              aria-current={view === 'group' && props.selectedGroup === group.id ? 'page' : undefined}
              onClick={() => props.onGroup(group.id)}
            >
              <span className="group-mark" style={{ '--person': group.color } as CSSProperties} aria-hidden="true">
                {initial(group.name)}
              </span>
              <span className="side-text">{group.name}</span>
            </button>
          ))}
        </div>
        <Line icon={<PlusIcon />} label="Criar grupo" current={view === 'new-group'} onClick={props.onNewGroup} />
      </section>

      <div className="side-foot">
        <span className="side-me">
          <Avatar name={name} size="sm" />
          <span className="side-text">{name}</span>
        </span>
        <button
          type="button"
          className="icon-button"
          title="Configurações"
          aria-label={props.news ? 'Configurações, há novidades' : 'Configurações'}
          aria-current={view === 'settings' ? 'page' : undefined}
          onClick={props.onSettings}
        >
          <TuneIcon size={20} />
          {props.news && <span className="news-dot" aria-hidden="true" />}
        </button>
      </div>
    </aside>
  )
}
