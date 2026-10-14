import { memo, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { canonicalName, type GraphElement, type Variable } from '@webvensim/model';
import { normalizeKey } from '@webvensim/engine';
import { formatNumber, SERIES_COLORS } from '@/lib/utils';
import { useModel } from '../session/hooks';
import { useSim, visibleRuns, type Run } from '../sim/simStore';
import type { ElementGeometry } from './geometry';
import { SELECT } from './nodes';

interface ResolvedSeries {
  label: string;
  key: string | null;
}

/** Maps the graph's variable names to output keys (a bare subscripted name expands to all elements). */
export function resolveSeries(
  series: string[],
  variables: Record<string, Variable>,
  outputsByVar: Record<string, { key: string }[]>,
): ResolvedSeries[] {
  const byName = new Map(Object.values(variables).map((v) => [canonicalName(v.name), v]));
  const out: ResolvedSeries[] = [];
  for (const s of series) {
    const base = s.replace(/\[.*$/, '');
    const v = byName.get(canonicalName(base));
    const outs = v ? (outputsByVar[v.id] ?? []) : [];
    if (!v || !outs.length) {
      out.push({ label: s, key: null });
      continue;
    }
    if (base.length < s.length) {
      const want = normalizeKey(`${v.name}${s.slice(base.length)}`);
      const hit = outs.find((o) => normalizeKey(o.key) === want);
      out.push({ label: hit?.key ?? s, key: hit?.key ?? null });
    } else {
      for (const o of outs) out.push({ label: o.key, key: o.key });
    }
  }
  return out;
}

function niceTicks(min: number, max: number, n: number): number[] {
  const span = max - min || Math.abs(max) || 1;
  const raw = span / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? mag * 10;
  const ticks: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) ticks.push(Math.round(v / step) * step);
  return ticks;
}

const TITLE_H = 22;
const LEGEND_H = 16;
const PAD = 8;

interface ChartProps {
  el: GraphElement;
  geom: ElementGeometry;
  selected: boolean;
  remoteColor?: string;
}

/** A live graph or table of simulation results drawn as part of the diagram. */
export const DiagramChart = memo(function DiagramChart({ el, geom, selected, remoteColor }: ChartProps) {
  const { t } = useTranslation();
  const variables = useModel((m) => m.variables);
  const sim = useSim(
    useShallow((s) => ({ current: s.current, compare: s.compare, saved: s.saved, scenarioRuns: s.scenarioRuns, outputsByVar: s.outputsByVar })),
  );
  const runs: Run[] = useMemo(
    () => (el.showCompared ? visibleRuns(sim as never) : sim.current ? [sim.current] : []),
    [el.showCompared, sim],
  );
  const series = useMemo(() => resolveSeries(el.series, variables, sim.outputsByVar), [el.series, variables, sim.outputsByVar]);
  // phase plot: one scalar variable on the horizontal axis instead of Time
  const xSeries = useMemo(
    () => (el.xAxis ? resolveSeries([el.xAxis], variables, sim.outputsByVar)[0] : null),
    [el.xAxis, variables, sim.outputsByVar],
  );
  const b = geom.bounds;
  const title = el.title || series.map((s) => s.label).join(', ') || t('canvas.graphUntitled');

  let body: React.ReactNode;
  if (!el.series.length) {
    body = <Message b={b} text={t('canvas.graphEmpty')} />;
  } else if (!runs.length) {
    body = <Message b={b} text={t('results.noRun')} />;
  } else if (el.display === 'table') {
    body = <TableBody el={el} b={b} runs={runs} series={series} />;
  } else if (xSeries && !xSeries.key) {
    body = <Message b={b} text={t('canvas.graphNoXAxis', { name: el.xAxis })} />;
  } else {
    body = <GraphBody el={el} b={b} runs={runs} series={series} xSeries={xSeries} />;
  }

  return (
    <g data-hit="element" data-id={el.id} data-name={el.title || undefined}>
      <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={8} fill="var(--surface)" stroke="var(--border-strong)" strokeWidth={1} />
      <text x={b.x + PAD + 2} y={b.y + 15} fontSize={11.5} fontWeight={600} fill="var(--diagram-ink)" style={{ pointerEvents: 'none' }}>
        <tspan>{clip(title, Math.floor((b.w - 2 * PAD) / 6.5))}</tspan>
      </text>
      {body}
      {selected && (
        <rect x={b.x - 3} y={b.y - 3} width={b.w + 6} height={b.h + 6} rx={10} fill="none" stroke={SELECT} strokeWidth={1.5} vectorEffect="non-scaling-stroke" style={{ pointerEvents: 'none' }} />
      )}
      {!selected && remoteColor && (
        <rect x={b.x - 3} y={b.y - 3} width={b.w + 6} height={b.h + 6} rx={10} fill="none" stroke={remoteColor} strokeWidth={1.5} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" style={{ pointerEvents: 'none' }} />
      )}
    </g>
  );
});

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, Math.max(1, n - 1))}…` : s;
}

function Message({ b, text }: { b: ElementGeometry['bounds']; text: string }) {
  return (
    <text x={b.x + b.w / 2} y={b.y + b.h / 2 + 4} textAnchor="middle" fontSize={11} fill="var(--fg-subtle)" style={{ pointerEvents: 'none' }}>
      {text}
    </text>
  );
}

function colorOf(i: number, run: Run, runs: Run[], nSeries: number): string {
  return nSeries === 1 && runs.length > 1 ? run.color : SERIES_COLORS[i % SERIES_COLORS.length];
}

function GraphBody({
  el,
  b,
  runs,
  series,
  xSeries,
}: {
  el: GraphElement;
  b: ElementGeometry['bounds'];
  runs: Run[];
  series: ResolvedSeries[];
  xSeries: ResolvedSeries | null;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGGElement>(null);
  const legend = series.length > 1 || runs.length > 1;
  const left = b.x + 46;
  const right = b.x + b.w - PAD - 4;
  const top = b.y + TITLE_H + 4;
  const bottom = b.y + b.h - 16 - (legend ? LEGEND_H : 0);
  const time = runs[0].time;
  const xKey = xSeries?.key ?? null;
  /** horizontal values of a run: Time, or the X-axis variable of a phase plot */
  const xOf = (run: Run): ArrayLike<number> | undefined => (xKey ? run.series[xKey] : run.time);
  let t0 = time[0] ?? 0;
  let t1 = time[time.length - 1] ?? 1;
  if (xKey) {
    t0 = Infinity;
    t1 = -Infinity;
    for (const run of runs) {
      const xs = xOf(run);
      if (!xs) continue;
      for (let i = 0; i < xs.length; i++) {
        const v = xs[i];
        if (!Number.isFinite(v)) continue;
        if (v < t0) t0 = v;
        if (v > t1) t1 = v;
      }
    }
    if (!Number.isFinite(t0)) {
      t0 = 0;
      t1 = 1;
    }
    if (t1 === t0) {
      t1 += Math.abs(t1) * 0.1 || 1;
      t0 -= Math.abs(t0) * 0.1 || 0;
    }
  }

  let min = Infinity;
  let max = -Infinity;
  for (const run of runs)
    for (const s of series) {
      const d = s.key ? run.series[s.key] : undefined;
      if (!d) continue;
      for (const v of d) {
        if (!Number.isFinite(v)) continue;
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
  if (!Number.isFinite(min)) {
    min = 0;
    max = 1;
  }
  if (el.yMin !== undefined) min = el.yMin;
  if (el.yMax !== undefined) max = el.yMax;
  if (max === min) {
    max += Math.abs(max) * 0.1 || 1;
    min -= Math.abs(min) * 0.1 || 0;
  }
  const yTicks = niceTicks(min, max, Math.max(2, Math.floor((bottom - top) / 34)));
  if (el.yMin === undefined) min = Math.min(min, yTicks[0]);
  if (el.yMax === undefined) max = Math.max(max, yTicks[yTicks.length - 1]);
  const xTicks = niceTicks(t0, t1, Math.max(2, Math.floor((right - left) / 70)));
  if (xKey) {
    t0 = Math.min(t0, xTicks[0]);
    t1 = Math.max(t1, xTicks[xTicks.length - 1]);
  }
  const sx = (tt: number) => left + ((tt - t0) / (t1 - t0 || 1)) * (right - left);
  const sy = (v: number) => bottom - ((v - min) / (max - min || 1)) * (bottom - top);
  // at most ~400 points per line, always including the last one
  const step = Math.max(1, Math.floor(time.length / 400));
  const sample: number[] = [];
  for (let i = 0; i < time.length; i += step) sample.push(i);
  if (sample[sample.length - 1] !== time.length - 1) sample.push(time.length - 1);

  const lines: { d: string; color: string; dashed: boolean; key: string }[] = [];
  runs.forEach((run, ri) => {
    series.forEach((s, si) => {
      const data = s.key ? run.series[s.key] : undefined;
      const xs = xOf(run);
      if (!data || !xs) return;
      let d = '';
      let pen = false;
      for (const i of sample) {
        if (i >= run.time.length) break;
        const v = data[i];
        if (!Number.isFinite(v) || !Number.isFinite(xs[i])) {
          pen = false;
          continue;
        }
        const y = Math.min(bottom + 2, Math.max(top - 2, sy(v)));
        d += `${pen ? 'L' : 'M'}${sx(xs[i]).toFixed(1)},${y.toFixed(1)}`;
        pen = true;
      }
      lines.push({ d, color: colorOf(si, run, runs, series.length), dashed: ri > 0 && series.length > 1, key: `${run.id}:${s.label}` });
    });
  });

  const onMove = (e: React.PointerEvent) => {
    const g = ref.current;
    const ctm = g?.getScreenCTM();
    if (!g || !ctm || e.buttons) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    if (p.x < left || p.x > right || p.y < top || p.y > bottom) {
      setHover(null);
      return;
    }
    let best = 0;
    if (xKey) {
      // phase plot: the saved time whose point (of the current run) is closest to the pointer
      const xs = xOf(runs[0]);
      let bestD = Infinity;
      for (let i = 0; xs && i < time.length; i++) {
        if (!Number.isFinite(xs[i])) continue;
        for (const s of series) {
          const v = s.key ? runs[0].series[s.key]?.[i] : undefined;
          if (v === undefined || !Number.isFinite(v)) continue;
          const d = Math.hypot(sx(xs[i]) - p.x, sy(v) - p.y);
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
      }
    } else {
      const tt = t0 + ((p.x - left) / (right - left)) * (t1 - t0);
      for (let i = 1; i < time.length; i++) if (Math.abs(time[i] - tt) < Math.abs(time[best] - tt)) best = i;
    }
    setHover(best);
  };
  const hoverX = hover !== null ? (xKey ? xOf(runs[0])?.[hover] : time[hover]) : undefined;

  return (
    <g ref={ref} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
      <rect x={left} y={top} width={right - left} height={bottom - top} fill="transparent" />
      {yTicks.map((v) => (
        <g key={`y${v}`} style={{ pointerEvents: 'none' }}>
          <line x1={left} x2={right} y1={sy(v)} y2={sy(v)} stroke="var(--border)" strokeWidth={0.7} />
          <text x={left - 5} y={sy(v) + 3.5} fontSize={9.5} textAnchor="end" fill="var(--fg-subtle)">
            {formatNumber(v, 3)}
          </text>
        </g>
      ))}
      <line x1={left} x2={right} y1={bottom} y2={bottom} stroke="var(--border-strong)" strokeWidth={0.8} />
      {xTicks.map((v) => (
        <text key={`x${v}`} x={sx(v)} y={bottom + 12} fontSize={9.5} textAnchor="middle" fill="var(--fg-subtle)" style={{ pointerEvents: 'none' }}>
          {formatNumber(v, 4)}
        </text>
      ))}
      {xSeries && (
        <text
          x={right}
          y={bottom - 4}
          fontSize={9.5}
          textAnchor="end"
          fill="var(--fg-muted)"
          stroke="var(--surface)"
          strokeWidth={3}
          paintOrder="stroke"
          style={{ pointerEvents: 'none' }}
        >
          {clip(xSeries.label, Math.floor((right - left) / 6))} →
        </text>
      )}
      <g style={{ pointerEvents: 'none' }}>
        {lines.map((l) => (
          <path key={l.key} d={l.d} fill="none" stroke={l.color} strokeWidth={1.8} strokeDasharray={l.dashed ? '5 3' : undefined} strokeLinejoin="round" />
        ))}
      </g>
      {legend && (
        <g style={{ pointerEvents: 'none' }}>
          {(series.length > 1 ? series.map((s, i) => ({ label: s.label, color: SERIES_COLORS[i % SERIES_COLORS.length] })) : runs.map((r) => ({ label: r.name, color: r.color })))
            .slice(0, 6)
            .map((item, i, arr) => {
              const w = (b.w - 2 * PAD) / arr.length;
              const x = b.x + PAD + i * w;
              const y = b.y + b.h - 8;
              return (
                <g key={i}>
                  <line x1={x} x2={x + 12} y1={y - 3} y2={y - 3} stroke={item.color} strokeWidth={2.5} />
                  <text x={x + 16} y={y} fontSize={9.5} fill="var(--fg-muted)">
                    {clip(item.label, Math.floor((w - 20) / 5.6))}
                  </text>
                </g>
              );
            })}
        </g>
      )}
      {hover !== null && hoverX !== undefined && Number.isFinite(hoverX) && (
        <HoverInfo
          x={sx(hoverX)}
          top={top}
          bottom={bottom}
          left={left}
          right={right}
          time={time[hover]}
          items={[
            ...(xSeries ? [{ label: xSeries.label, v: hoverX, color: 'var(--fg-subtle)', y: null }] : []),
            // a phase plot only marks the current run (the other runs are elsewhere on the x axis)
            ...(xKey ? runs.slice(0, 1) : runs).flatMap((run) =>
              series.map((s, si) => {
                const v = s.key ? run.series[s.key]?.[hover] : undefined;
                return {
                  label: runs.length > 1 ? `${s.label} (${run.name})` : s.label,
                  v,
                  color: colorOf(si, run, runs, series.length),
                  y: v !== undefined && Number.isFinite(v) ? sy(v) : null,
                };
              }),
            ),
          ]}
        />
      )}
    </g>
  );
}

function HoverInfo({
  x,
  top,
  bottom,
  left,
  right,
  time,
  items,
}: {
  x: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
  time: number;
  items: { label: string; v: number | undefined; color: string; y: number | null }[];
}) {
  const shown = items.slice(0, 6);
  const w = 150;
  const h = 16 + shown.length * 13;
  const bx = x + 8 + w > right ? x - 8 - w : x + 8;
  return (
    <g style={{ pointerEvents: 'none' }}>
      <line x1={x} x2={x} y1={top} y2={bottom} stroke="var(--fg-subtle)" strokeDasharray="3 3" strokeWidth={0.8} />
      {shown.map((it, i) => it.y !== null && <circle key={i} cx={x} cy={it.y} r={2.8} fill={it.color} stroke="var(--surface)" strokeWidth={1} />)}
      <rect x={Math.max(left, bx)} y={top + 2} width={w} height={h} rx={5} fill="var(--surface)" stroke="var(--border-strong)" strokeWidth={0.8} opacity={0.96} />
      <text x={Math.max(left, bx) + 7} y={top + 14} fontSize={9.5} fontWeight={600} fill="var(--fg)">
        t = {formatNumber(time, 5)}
      </text>
      {shown.map((it, i) => (
        <text key={i} x={Math.max(left, bx) + 7} y={top + 27 + i * 13} fontSize={9.5} fill="var(--fg-muted)">
          <tspan fill={it.color}>■ </tspan>
          {clip(it.label, 14)}: <tspan fill="var(--fg)" fontWeight={600}>{it.v === undefined ? '—' : formatNumber(it.v, 4)}</tspan>
        </text>
      ))}
    </g>
  );
}

function TableBody({ b, runs, series }: { el: GraphElement; b: ElementGeometry['bounds']; runs: Run[]; series: ResolvedSeries[] }) {
  const run = runs[0];
  const time = run.time;
  const rowH = 15;
  const top = b.y + TITLE_H + 2;
  const minCol = 64;
  const maxCols = Math.max(1, Math.floor((b.w - 2 * PAD) / minCol) - 1);
  const cols = series.slice(0, maxCols);
  const colW = (b.w - 2 * PAD) / (cols.length + 1);
  const rows = Math.max(1, Math.floor((b.y + b.h - PAD - top) / rowH) - 1);
  // evenly spaced sample of the saved times, always including the first and the last
  const idx: number[] = [];
  const n = Math.min(rows, time.length);
  for (let i = 0; i < n; i++) idx.push(n === 1 ? 0 : Math.round((i * (time.length - 1)) / (n - 1)));
  // right edge of column c (column 0 is Time)
  const cx = (c: number) => b.x + PAD + (c + 1) * colW - 4;
  return (
    <g style={{ pointerEvents: 'none' }} fontSize={10}>
      <rect x={b.x + 1} y={top} width={b.w - 2} height={rowH} fill="var(--surface-2)" />
      <text x={cx(0)} y={top + 11} textAnchor="end" fill="var(--fg-muted)" fontWeight={600}>
        Time
      </text>
      {cols.map((s, c) => (
        <text key={s.label} x={cx(c + 1)} y={top + 11} textAnchor="end" fill={SERIES_COLORS[c % SERIES_COLORS.length]} fontWeight={600}>
          {clip(s.label, Math.floor(colW / 6))}
        </text>
      ))}
      {idx.map((i, r) => {
        const y = top + rowH * (r + 1);
        return (
          <g key={r}>
            {r % 2 === 1 && <rect x={b.x + 1} y={y} width={b.w - 2} height={rowH} fill="var(--surface-2)" opacity={0.5} />}
            <text x={cx(0)} y={y + 11} textAnchor="end" fill="var(--fg-muted)" className="tabular-nums">
              {formatNumber(time[i], 5)}
            </text>
            {cols.map((s, c) => {
              const v = s.key ? run.series[s.key]?.[i] : undefined;
              return (
                <text key={s.label} x={cx(c + 1)} y={y + 11} textAnchor="end" fill="var(--fg)" className="tabular-nums">
                  {v === undefined ? '—' : formatNumber(v, 5)}
                </text>
              );
            })}
          </g>
        );
      })}
      {series.length > cols.length && (
        <text x={b.x + b.w - PAD} y={b.y + 15} textAnchor="end" fill="var(--fg-subtle)" fontSize={9.5}>
          +{series.length - cols.length}
        </text>
      )}
    </g>
  );
}
