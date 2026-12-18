export type ChartPoint = { label: string; value: number };

/** A small dependency-free SVG line or bar chart. */
export function Chart({ points, kind = 'line', height = 120, title }: {
  points: ChartPoint[];
  kind?: 'line' | 'bar';
  height?: number;
  title?: string;
}) {
  const w = 400;
  const pad = 4;
  if (points.length === 0) return <p className="empty">No data yet.</p>;
  const max = Math.max(...points.map((p) => p.value), 0);
  const min = Math.min(...points.map((p) => p.value), 0);
  const span = max - min || 1;
  const x = (i: number) => (points.length === 1 ? w / 2 : pad + (i * (w - 2 * pad)) / (points.length - 1));
  const y = (v: number) => height - pad - ((v - min) / span) * (height - 2 * pad);
  const barW = Math.max(2, (w - 2 * pad) / points.length - 2);
  return (
    <svg className="chart" viewBox={`0 0 ${w} ${height}`} role="img" aria-label={title ?? 'Chart'} preserveAspectRatio="none">
      {kind === 'bar'
        ? points.map((p, i) => (
            <rect key={i} x={pad + (i * (w - 2 * pad)) / points.length} y={Math.min(y(p.value), y(0))} width={barW} height={Math.abs(y(p.value) - y(0))}>
              <title>{`${p.label}: ${p.value}`}</title>
            </rect>
          ))
        : (
          <>
            <polyline fill="none" strokeWidth="2" vectorEffect="non-scaling-stroke" points={points.map((p, i) => `${x(i)},${y(p.value)}`).join(' ')} />
            {points.map((p, i) => (
              <line key={i} className="dot" x1={x(i)} x2={x(i)} y1={y(p.value)} y2={y(p.value)} strokeWidth="6" strokeLinecap="round" vectorEffect="non-scaling-stroke">
                <title>{`${p.label}: ${p.value}`}</title>
              </line>
            ))}
          </>
        )}
    </svg>
  );
}
