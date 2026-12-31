type IconProps = { size?: number }

function stroke(paths: string, width = 1.8) {
  return function Icon({ size = 21 }: IconProps) {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <path
          d={paths}
          fill="none"
          stroke="currentColor"
          strokeWidth={width}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
}

export const SearchIcon = stroke('M17.3 11a6.3 6.3 0 1 1-12.6 0 6.3 6.3 0 0 1 12.6 0ZM15.8 15.8 20 20')
export const HomeIcon = stroke('m4 11 8-7 8 7v7.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5zM10 20v-5.5h4V20')
export const PeopleIcon = stroke(
  'M12.3 8.5a3.3 3.3 0 1 1-6.6 0 3.3 3.3 0 0 1 6.6 0ZM3 19.5c.5-3.6 2.8-5.5 6-5.5s5.5 1.9 6 5.5M15.5 5.6a3.2 3.2 0 0 1 0 5.9M17.5 14.5c2 .7 3.2 2.3 3.5 5',
)
export const PlusIcon = stroke('M12 5v14M5 12h14', 2)
export const ArrowIcon = stroke('M5 12h14M13 6l6 6-6 6', 2)
export const CloseIcon = stroke('M6 6l12 12M18 6 6 18')
export const CheckIcon = stroke('M5 12.5l4.5 4.5L19 7.5', 2)
export const MenuIcon = stroke('M4 7h16M4 12h16M4 17h16')
export const MoreIcon = stroke('M6 12h.01M12 12h.01M18 12h.01', 3)
export const TuneIcon = stroke(
  'M4 7.5h8.9M17.5 7.5H20M4 16.5h2.5M11.1 16.5H20M17.5 7.5a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 0 1 4.6 0ZM11.1 16.5a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 0 1 4.6 0Z',
)
export const PanelIcon = stroke(
  'M7 4.5h10A3.5 3.5 0 0 1 20.5 8v8a3.5 3.5 0 0 1-3.5 3.5H7A3.5 3.5 0 0 1 3.5 16V8A3.5 3.5 0 0 1 7 4.5ZM9.5 4.5v15',
)
export const CopyIcon = stroke(
  'M11 9h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM15 6.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h.5',
)
export const LeaveIcon = stroke('M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 8l-4 4 4 4M6 12h9')

export function BellIcon({ on, size = 22 }: { on: boolean; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <path
        d={`M6.5 10a5.5 5.5 0 0 1 11 0c0 5 2 6 2 6h-15s2-1 2-6M10.2 19.5a2 2 0 0 0 3.6 0${on ? '' : 'M4 3.5l16 17'}`}
        fill={on ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
