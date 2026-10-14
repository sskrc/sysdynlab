import * as SL from '@radix-ui/react-slider';
import { RotateCcw } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import type { SketchElement } from '@webvensim/model';
import { cn, formatNumber } from '@/lib/utils';
import { useEditor } from '../session/hooks';
import { useSim } from '../sim/simStore';
import { sliderRange } from '../sim/sliderRange';
import type { ConstantInfo } from '../sim/protocol';
import { useUI, type Viewport } from '../state/uiStore';
import type { ElementGeometry } from './geometry';
import { layoutSliders, type Rect } from './sliderLayout';

const WIDTH = 108;
const HEIGHT = 22;
/** Below this zoom the diagram is too small for readable sliders. */
const MIN_ZOOM = 0.45;

/**
 * SyntheSim sliders drawn right next to each constant in the diagram.
 * Moving a slider re-simulates instantly; the model itself is not changed.
 * Sliders never overlap each other and avoid covering labels, mini graphs and graphs.
 */
export function ConstantSliders({
  elements,
  geoms,
  viewport,
}: {
  elements: SketchElement[];
  geoms: Map<string, ElementGeometry>;
  viewport: Viewport;
}) {
  const { synthesim, constants, overrides, hasRun } = useSim(
    useShallow((s) => ({ synthesim: s.synthesim, constants: s.constants, overrides: s.overrides, hasRun: !!s.current })),
  );
  const sparklines = useUI((s) => s.showSparklines) && hasRun;
  // scalar constants by variable id (subscripted constants stay in the SyntheSim panel)
  const byVar = useMemo(() => {
    const m = new Map<string, ConstantInfo>();
    for (const c of constants) if (!c.subscripts.length) m.set(c.varId, c);
    return m;
  }, [constants]);
  const z = viewport.zoom;
  const visible = synthesim && z >= MIN_ZOOM && byVar.size > 0;

  // placement in diagram coordinates: only depends on the zoom, not on panning
  const layout = useMemo(() => {
    if (!visible) return null;
    const items: { id: string; bounds: Rect }[] = [];
    const obstacles: Rect[] = [];
    for (const el of elements) {
      const g = geoms.get(el.id);
      if (!g) continue;
      const slider = (el.type === 'aux' || el.type === 'alias') && byVar.has(el.varId);
      if (slider) items.push({ id: el.id, bounds: g.bounds });
      obstacles.push(g.bounds);
      // the mini graph under a variable (constants show their slider instead)
      if (sparklines && !slider && (el.type === 'stock' || el.type === 'aux' || el.type === 'flow')) {
        const b = g.bounds;
        obstacles.push({ x: b.x + b.w / 2 - 26, y: b.y + b.h + 2, w: 52, h: 18 });
      }
    }
    return layoutSliders(items, obstacles, { w: WIDTH / z, h: HEIGHT / z, gap: 3 / z });
  }, [visible, elements, geoms, byVar, sparklines, z]);

  if (!visible || !layout) return null;
  const sx = (x: number) => viewport.x + x * z;
  const sy = (y: number) => viewport.y + y * z;
  const leaders: { id: string; x1: number; y1: number; x2: number; y2: number }[] = [];
  const sliders: React.ReactNode[] = [];
  for (const el of elements) {
    const p = layout.get(el.id);
    if (!p || !('varId' in el)) continue;
    const c = byVar.get(el.varId)!;
    const left = sx(p.x);
    const top = sy(p.y);
    if (p.far) {
      // a thin line from a slider that had to move away to its constant
      const b = geoms.get(el.id)!.bounds;
      const below = p.y > b.y;
      leaders.push({
        id: el.id,
        x1: left + WIDTH / 2,
        y1: below ? top : top + HEIGHT,
        x2: sx(b.x + b.w / 2),
        y2: below ? sy(b.y + b.h) : sy(b.y),
      });
    }
    sliders.push(<ConstantSlider key={el.id} c={c} value={overrides[c.key]} left={left} top={top} />);
  }
  return (
    <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
      {leaders.length > 0 && (
        <svg className="absolute inset-0 h-full w-full" aria-hidden>
          {leaders.map((l) => (
            <line key={l.id} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} stroke="var(--border-strong)" strokeWidth={1} strokeDasharray="3 2" />
          ))}
        </svg>
      )}
      {sliders}
    </div>
  );
}

const ConstantSlider = memo(function ConstantSlider({
  c,
  value,
  left,
  top,
}: {
  c: ConstantInfo;
  value: number | undefined;
  left: number;
  top: number;
}) {
  const { t } = useTranslation();
  const { sim } = useEditor();
  const r = sliderRange(c);
  const cur = value ?? c.value;
  const changed = value !== undefined && value !== c.value;
  return (
    <div
      className="pointer-events-auto absolute flex items-center gap-1 rounded-full border border-border bg-surface/95 pr-1.5 pl-2 shadow-card backdrop-blur hover:z-10 focus-within:z-10 hover:border-primary"
      style={{ left, top, width: WIDTH, height: HEIGHT }}
      title={`${c.name}: ${formatNumber(r.min)} – ${formatNumber(r.max)}`}
      // keep the canvas from treating slider drags as diagram interactions
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <SL.Root
        className="relative flex h-4 min-w-0 flex-1 touch-none items-center select-none"
        min={r.min}
        max={r.max}
        step={r.step}
        value={[cur]}
        onValueChange={([v]) => sim.setOverride(c.key, v)}
      >
        <SL.Track className="relative h-1 grow overflow-hidden rounded-full bg-surface-3">
          <SL.Range className={cn('absolute h-full', changed ? 'bg-warning' : 'bg-primary')} />
        </SL.Track>
        <SL.Thumb
          aria-label={c.name}
          className={cn(
            'block size-3 rounded-full border-2 bg-surface shadow focus:outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)]',
            changed ? 'border-warning' : 'border-primary',
          )}
        />
      </SL.Root>
      {changed ? (
        <button
          className="flex shrink-0 items-center gap-0.5 rounded-full px-0.5 font-mono text-[10px] font-semibold text-fg tabular-nums hover:bg-surface-2"
          onClick={() => sim.setOverride(c.key, undefined)}
          aria-label={t('synthesim.reset')}
          title={t('synthesim.reset')}
        >
          {formatNumber(cur, 3)}
          <RotateCcw className="size-2.5 text-fg-subtle" />
        </button>
      ) : (
        <span className="shrink-0 font-mono text-[10px] text-fg-muted tabular-nums">{formatNumber(cur, 3)}</span>
      )}
    </div>
  );
});
