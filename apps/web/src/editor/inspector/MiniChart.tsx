import { formatNumber, SERIES_COLORS } from '@/lib/utils';

/** Small dependency-free line chart for the inspector. */
export function MiniChart({ time, series, height = 110 }: { time: Float64Array; series: { name: string; data: Float64Array }[]; height?: number }) {
  const W = 300;
  const H = height;
  const pad = { l: 38, r: 6, t: 6, b: 16 };
  let min = Infinity;
  let max = -Infinity;
  for (const s of series)
    for (const v of s.data) {
      if (!Number.isFinite(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  if (!Number.isFinite(min)) return null;
  if (min === max) {
    min -= Math.abs(min) * 0.1 || 1;
    max += Math.abs(max) * 0.1 || 1;
  }
  const t0 = time[0];
  const t1 = time[time.length - 1] || t0 + 1;
  const sx = (t: number) => pad.l + ((t - t0) / (t1 - t0 || 1)) * (W - pad.l - pad.r);
  const sy = (v: number) => pad.t + (1 - (v - min) / (max - min)) * (H - pad.t - pad.b);
  const step = Math.max(1, Math.floor(time.length / 300));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full rounded-lg border border-border bg-surface-2/50">
      {[min, (min + max) / 2, max].map((v, i) => (
        <g key={i}>
          <line x1={pad.l} x2={W - pad.r} y1={sy(v)} y2={sy(v)} stroke="var(--border)" strokeWidth={0.6} />
          <text x={pad.l - 4} y={sy(v) + 3} textAnchor="end" fontSize={8.5} fill="var(--fg-subtle)">
            {formatNumber(v, 3)}
          </text>
        </g>
      ))}
      <text x={pad.l} y={H - 3} fontSize={8.5} fill="var(--fg-subtle)">
        {formatNumber(t0)}
      </text>
      <text x={W - pad.r} y={H - 3} fontSize={8.5} textAnchor="end" fill="var(--fg-subtle)">
        {formatNumber(t1)}
      </text>
      {series.map((s, si) => {
        let d = '';
        for (let i = 0; i < time.length; i += step) {
          const v = s.data[i];
          if (!Number.isFinite(v)) continue;
          d += `${d ? 'L' : 'M'}${sx(time[i]).toFixed(1)},${sy(v).toFixed(1)}`;
        }
        return <path key={s.name} d={d} fill="none" stroke={SERIES_COLORS[si % SERIES_COLORS.length]} strokeWidth={1.6} strokeLinejoin="round" />;
      })}
    </svg>
  );
}
