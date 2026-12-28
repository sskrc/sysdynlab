import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { LookupTable } from '@sysdynlab/model';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/misc';
import { cn, formatNumber } from '@/lib/utils';

const W = 300;
const H = 190;
const PAD = { l: 40, r: 10, t: 10, b: 24 };

function niceTicks(min: number, max: number, n = 5): number[] {
  const span = max - min || 1;
  const step0 = span / n;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) ?? mag * 10;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Math.round(v / step) * step);
  return out;
}

function autoRange(points: [number, number][]) {
  if (!points.length) return { xMin: 0, xMax: 1, yMin: 0, yMax: 1 };
  let xMin = Math.min(...points.map((p) => p[0]));
  let xMax = Math.max(...points.map((p) => p[0]));
  let yMin = Math.min(0, ...points.map((p) => p[1]));
  let yMax = Math.max(...points.map((p) => p[1]));
  if (xMax === xMin) xMax = xMin + 1;
  if (yMax === yMin) yMax = yMin + 1;
  const py = (yMax - yMin) * 0.08;
  yMax += py;
  if (yMin < 0) yMin -= py;
  return { xMin, xMax, yMin, yMax };
}

/** Graphical function editor: drag points, click to add, double-click to remove. */
export function LookupEditor({
  value,
  onChange,
  readOnly,
  xLabel,
  yLabel,
}: {
  value: LookupTable;
  onChange: (t: LookupTable) => void;
  readOnly?: boolean;
  xLabel?: string;
  yLabel?: string;
}) {
  const { t } = useTranslation();
  const [points, setPoints] = useState<[number, number][]>(value.points);
  const dragging = useRef<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (dragging.current === null) setPoints(value.points);
  }, [value.points]);

  const range = useMemo(() => value.range ?? autoRange(points), [value.range, points]);
  const sx = (x: number) => PAD.l + ((x - range.xMin) / (range.xMax - range.xMin || 1)) * (W - PAD.l - PAD.r);
  const sy = (y: number) => H - PAD.b - ((y - range.yMin) / (range.yMax - range.yMin || 1)) * (H - PAD.t - PAD.b);
  const ix = (px: number) => range.xMin + ((px - PAD.l) / (W - PAD.l - PAD.r)) * (range.xMax - range.xMin);
  const iy = (py: number) => range.yMin + ((H - PAD.b - py) / (H - PAD.t - PAD.b)) * (range.yMax - range.yMin);

  const toLocal = (e: React.PointerEvent | React.MouseEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  };
  const round = (v: number, span: number) => {
    const d = 10 ** (Math.floor(Math.log10(span || 1)) - 2);
    return Math.round(v / d) * d;
  };

  const commit = (pts: [number, number][]) => {
    const sorted = [...pts].sort((a, b) => a[0] - b[0]);
    setPoints(sorted);
    onChange({ ...value, points: sorted });
  };

  const xticks = niceTicks(range.xMin, range.xMax);
  const yticks = niceTicks(range.yMin, range.yMax, 4);
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).join(' ');

  return (
    <div className="space-y-2">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className={cn('w-full touch-none rounded-lg border border-border bg-surface-2/60 select-none', !readOnly && 'cursor-crosshair')}
        onPointerMove={(e) => {
          const i = dragging.current;
          if (i === null) return;
          const p = toLocal(e);
          const next = points.slice();
          const prev = next[i - 1]?.[0] ?? -Infinity;
          const nxt = next[i + 1]?.[0] ?? Infinity;
          let x = round(ix(p.x), range.xMax - range.xMin);
          x = Math.min(Math.max(x, prev + 1e-9), nxt - 1e-9);
          const y = round(iy(p.y), range.yMax - range.yMin);
          next[i] = [x, y];
          setPoints(next);
        }}
        onPointerUp={() => {
          if (dragging.current !== null) {
            dragging.current = null;
            commit(points);
          }
        }}
        onPointerDown={(e) => {
          if (readOnly || (e.target as Element).getAttribute('data-pt')) return;
          const p = toLocal(e);
          if (p.x < PAD.l || p.x > W - PAD.r || p.y < PAD.t || p.y > H - PAD.b) return;
          const x = round(ix(p.x), range.xMax - range.xMin);
          const y = round(iy(p.y), range.yMax - range.yMin);
          commit([...points.filter((q) => q[0] !== x), [x, y]]);
        }}
      >
        {yticks.map((v) => (
          <g key={`y${v}`}>
            <line x1={PAD.l} x2={W - PAD.r} y1={sy(v)} y2={sy(v)} stroke="var(--border)" strokeWidth={0.6} />
            <text x={PAD.l - 4} y={sy(v) + 3} fontSize={8.5} textAnchor="end" fill="var(--fg-subtle)">
              {formatNumber(v, 3)}
            </text>
          </g>
        ))}
        {xticks.map((v) => (
          <g key={`x${v}`}>
            <line y1={PAD.t} y2={H - PAD.b} x1={sx(v)} x2={sx(v)} stroke="var(--border)" strokeWidth={0.6} />
            <text x={sx(v)} y={H - PAD.b + 11} fontSize={8.5} textAnchor="middle" fill="var(--fg-subtle)">
              {formatNumber(v, 3)}
            </text>
          </g>
        ))}
        {xLabel && (
          <text x={W - PAD.r} y={H - 2} fontSize={8.5} textAnchor="end" fill="var(--fg-muted)">
            {xLabel}
          </text>
        )}
        {yLabel && (
          <text x={PAD.l + 2} y={PAD.t + 8} fontSize={8.5} fill="var(--fg-muted)">
            {yLabel}
          </text>
        )}
        <path d={path} fill="none" stroke="var(--primary)" strokeWidth={1.8} strokeLinejoin="round" />
        {points.map((p, i) => (
          <circle
            key={i}
            data-pt="1"
            cx={sx(p[0])}
            cy={sy(p[1])}
            r={4}
            fill="var(--surface)"
            stroke="var(--primary)"
            strokeWidth={1.8}
            style={{ cursor: readOnly ? 'default' : 'grab' }}
            onPointerDown={(e) => {
              if (readOnly) return;
              e.stopPropagation();
              (e.currentTarget.ownerSVGElement as SVGSVGElement).setPointerCapture(e.pointerId);
              dragging.current = i;
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (!readOnly && points.length > 2) commit(points.filter((_, j) => j !== i));
            }}
          >
            <title>
              ({formatNumber(p[0])}, {formatNumber(p[1])})
            </title>
          </circle>
        ))}
      </svg>
      {!readOnly && <p className="text-[11px] text-fg-subtle">{t('lookup.hint')}</p>}
      <PointsTable points={points} readOnly={readOnly} onChange={commit} />
      <div className="flex items-center justify-between">
        <span className="text-xs text-fg-muted">{t('lookup.extrapolate')}</span>
        <Switch
          checked={!!value.extrapolate}
          disabled={readOnly}
          onCheckedChange={(v) => onChange({ ...value, points, extrapolate: v || undefined })}
        />
      </div>
    </div>
  );
}

function PointsTable({ points, onChange, readOnly }: { points: [number, number][]; onChange: (p: [number, number][]) => void; readOnly?: boolean }) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [pasting, setPasting] = useState(false);
  const cell =
    'h-7 w-full rounded-md border border-transparent bg-transparent px-1.5 text-right font-mono text-xs tabular-nums hover:border-border focus:border-primary focus:bg-surface focus:outline-none';
  return (
    <div>
      <div className="scrollbar-thin max-h-44 overflow-auto rounded-lg border border-border">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-surface-2 text-fg-muted">
            <tr>
              <th className="px-2 py-1 text-right font-medium">x</th>
              <th className="px-2 py-1 text-right font-medium">y</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {points.map((p, i) => (
              <tr key={`${i}-${p[0]}`} className="border-t border-border">
                {[0, 1].map((k) => (
                  <td key={k} className="px-1">
                    <input
                      className={cell}
                      defaultValue={p[k]}
                      disabled={readOnly}
                      onBlur={(e) => {
                        const v = Number(e.target.value);
                        if (!Number.isFinite(v) || v === p[k]) return;
                        const next = points.map((q) => [...q] as [number, number]);
                        next[i][k] = v;
                        onChange(next);
                      }}
                      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                    />
                  </td>
                ))}
                <td>
                  {!readOnly && points.length > 2 && (
                    <button className="p-1 text-fg-subtle hover:text-danger" onClick={() => onChange(points.filter((_, j) => j !== i))} aria-label={t('common.delete')}>
                      <Trash2 className="size-3.5" />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!readOnly && (
        <div className="mt-1.5 flex gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const last = points[points.length - 1] ?? [0, 0];
              const prev = points[points.length - 2] ?? [last[0] - 1, last[1]];
              onChange([...points, [last[0] + (last[0] - prev[0] || 1), last[1]]]);
            }}
          >
            <Plus />
            {t('lookup.addPoint')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setPasting((v) => !v)}>
            {t('lookup.paste')}
          </Button>
        </div>
      )}
      {pasting && (
        <div className="mt-1.5 space-y-1.5">
          <textarea
            className="h-24 w-full rounded-lg border border-border bg-surface p-2 font-mono text-xs"
            placeholder={'0\t0\n1\t0.5\n2\t1'}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              const pts: [number, number][] = [];
              for (const line of text.split(/\r?\n/)) {
                const nums = line.split(/[\s,;]+/).filter(Boolean).map(Number);
                if (nums.length >= 2 && nums.every(Number.isFinite)) pts.push([nums[0], nums[1]]);
              }
              if (pts.length >= 2) {
                onChange(pts);
                setPasting(false);
                setText('');
              }
            }}
          >
            {t('lookup.applyPaste')}
          </Button>
        </div>
      )}
    </div>
  );
}
