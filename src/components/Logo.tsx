export default function Logo() {
  const bars: [number, number][] = [
    [1, 12],
    [5, 17],
    [9, 12],
    [13, 5],
    [17, 7],
    [21, 14],
    [25, 20],
  ]

  return (
    <span className="logo">
      <svg className="logo-mark" viewBox="0 0 28 28" aria-hidden="true">
        {bars.map(([x, height]) => (
          <rect key={x} x={x} y={14 - height / 2} width={2} height={height} rx={1} fill="currentColor" />
        ))}
      </svg>
      <span className="logo-text">SINAL</span>
    </span>
  )
}
