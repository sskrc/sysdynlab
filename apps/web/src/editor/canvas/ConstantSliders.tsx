import * as SL from '@radix-ui/react-slider';
import { RotateCcw } from 'lucide-react';
import { memo, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import type { SketchElement } from '@sysdynlab/model';
import { cn, formatNumber } from '@/lib/utils';
import { useEditor, usePeers, useSessionState } from '../session/hooks';
import { useSim } from '../sim/simStore';
import { sliderRange } from '../sim/sliderRange';
import type { ConstantInfo } from '../sim/protocol';
import { useUI, type Viewport } from '../state/uiStore';
import type { ElementGeometry } from './geometry';
import { layoutSliders, type Rect } from './sliderLayout';

const WIDTH = 120;
const HEIGHT = 22;
/** Longest value label (in characters) that gets its full width; longer ones are cut off. */
const MAX_LABEL_CHARS = 8;
/** Below this zoom the diagram is too small for readable sliders. */
const MIN_ZOOM = 0.45;

/**
 * Live Tuning sliders drawn right next to each constant in the diagram.
 * Moving a slider re-simulates instantly; the model itself is not changed.
 * Values are shared with collaborators unless sharing is turned off (see SimController);
 * a slider somebody else is moving shows their name.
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
  const { liveTuning, constants, overrides, hasRun, shared } = useSim(
    useShallow((s) => ({
      liveTuning: s.liveTuning,
      constants: s.constants,
      overrides: s.overrides,
      hasRun: !!s.current,
      shared: s.syncSliders,
    })),
  );
  // viewers follow shared sliders but cannot move them
  const locked = useSessionState((s) => s.readOnly) && shared;
  const movers = useSliderMovers(shared);
  const sparklines = useUI((s) => s.showSparklines) && hasRun;
  // scalar constants by variable id (subscripted constants stay in the Live Tuning panel)
  const byVar = useMemo(() => {
    const m = new Map<string, ConstantInfo>();
    for (const c of constants) if (!c.subscripts.length) m.set(c.varId, c);
    return m;
  }, [constants]);
  const z = viewport.zoom;
  const visible = liveTuning && z >= MIN_ZOOM && byVar.size > 0;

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
    const mover = movers.get(c.key);
    sliders.push(
      <ConstantSlider
        key={el.id}
        c={c}
        value={overrides[c.key]}
        left={left}
        top={top}
        shared={shared}
        locked={locked}
        moverName={mover?.user.name}
        moverColor={mover?.user.color}
      />,
    );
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

/** Collaborators currently moving a shared slider, by constant key. */
export function useSliderMovers(shared: boolean) {
  const peers = usePeers();
  return useMemo(() => {
    const m = new Map<string, (typeof peers)[number]>();
    if (shared) for (const p of peers) if (p.slider) m.set(p.slider, p);
    return m;
  }, [peers, shared]);
}

/** Tells collaborators which shared slider this user is moving (between pointer down and release). */
export function useAnnounceSlider(key: string, shared: boolean) {
  const { session } = useEditor();
  const moving = useRef(false);
  const release = () => {
    if (!moving.current) return;
    moving.current = false;
    session.setPresence({ slider: null });
  };
  // e.g. the slider disappears while it is being dragged (zoomed out)
  const releaseRef = useRef(release);
  releaseRef.current = release;
  useEffect(() => () => releaseRef.current(), []);
  return {
    onMove: () => {
      if (!shared || moving.current) return;
      moving.current = true;
      session.setPresence({ slider: key });
    },
    onRelease: release,
  };
}

const ConstantSlider = memo(function ConstantSlider({
  c,
  value,
  left,
  top,
  shared,
  locked,
  moverName,
  moverColor,
}: {
  c: ConstantInfo;
  value: number | undefined;
  left: number;
  top: number;
  shared: boolean;
  locked: boolean;
  moverName?: string;
  moverColor?: string;
}) {
  const { t } = useTranslation();
  const { sim } = useEditor();
  const announce = useAnnounceSlider(c.key, shared);
  const r = useMemo(() => sliderRange(c), [c]);
  // the value label has a fixed width, so that the track does not change its size
  // (and move the thumb away from the pointer) while dragging
  const chars = useMemo(() => labelChars(r, c.value), [r, c.value]);
  const cur = value ?? c.value;
  const changed = value !== undefined && value !== c.value;
  const labelStyle = { width: `calc(${chars}ch + 12px)` };
  return (
    <div
      className={cn(
        'pointer-events-auto absolute flex items-center gap-1 rounded-full border border-border bg-surface/95 pr-1.5 pl-2 shadow-card backdrop-blur hover:z-10 focus-within:z-10',
        !locked && 'hover:border-primary',
      )}
      style={{
        left,
        top,
        width: WIDTH,
        height: HEIGHT,
        ...(moverColor ? { borderColor: moverColor, boxShadow: `0 0 0 1px ${moverColor}` } : {}),
      }}
      title={
        moverName
          ? t('liveTuning.peerMoving', { name: moverName })
          : `${c.name}: ${formatNumber(r.min)} – ${formatNumber(r.max)}`
      }
      // keep the canvas from treating slider drags as diagram interactions
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      {moverName && (
        <span
          className="pointer-events-none absolute -top-3.5 left-2 rounded px-1 text-[9px] leading-[13px] font-medium whitespace-nowrap text-white"
          style={{ background: moverColor }}
        >
          {moverName}
        </span>
      )}
      <SL.Root
        className="relative flex h-4 min-w-0 flex-1 touch-none items-center select-none data-[disabled]:opacity-60"
        min={r.min}
        max={r.max}
        step={r.step}
        value={[cur]}
        disabled={locked}
        onValueChange={([v]) => {
          announce.onMove();
          sim.setOverride(c.key, v);
        }}
        onValueCommit={announce.onRelease}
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
          className="flex shrink-0 items-center gap-0.5 overflow-hidden rounded-full font-mono text-[10px] font-semibold text-fg tabular-nums hover:bg-surface-2 disabled:hover:bg-transparent"
          style={labelStyle}
          disabled={locked}
          onClick={() => sim.setOverride(c.key, undefined)}
          aria-label={t('liveTuning.reset')}
          title={t('liveTuning.reset')}
        >
          <span className="min-w-0 flex-1 text-right">{formatNumber(cur, 3)}</span>
          <RotateCcw className="size-2.5 shrink-0 text-fg-subtle" />
        </button>
      ) : (
        <span className="flex shrink-0 items-center gap-0.5 overflow-hidden font-mono text-[10px] text-fg-muted tabular-nums" style={labelStyle}>
          <span className="min-w-0 flex-1 text-right">{formatNumber(cur, 3)}</span>
          {/* room for the reset icon shown once the value is changed */}
          <span className="size-2.5 shrink-0" />
        </span>
      )}
    </div>
  );
});

/** Characters of the longest value label the slider can show (sampling the values it can snap to). */
export function labelChars(r: { min: number; max: number; step: number }, value: number): number {
  let n = formatNumber(value, 3).length;
  const steps = Math.max(1, Math.round((r.max - r.min) / r.step));
  const samples = Math.min(steps, 400);
  for (let i = 0; i <= samples && n < MAX_LABEL_CHARS; i++) {
    n = Math.max(n, formatNumber(r.min + Math.round((i * steps) / samples) * r.step, 3).length);
  }
  return Math.min(n, MAX_LABEL_CHARS);
}
