import {
  DEFAULT_SIZES,
  canonicalName,
  type FlowElement,
  type Model,
  type SketchElement,
} from '@sysdynlab/model';
import { referencedNames } from '@sysdynlab/engine';
import { round1 } from './refactor';

/**
 * Automatic placement of diagram elements created without a position (by the
 * editing API, see ./apply.ts). Heuristic, Vensim-like: stocks in rows with
 * their flows' pipes between them, clouds at the free end of a pipe, and
 * auxiliaries next to the variables they are connected with, never on top of
 * other elements or pipes.
 */

export interface Pt {
  x: number;
  y: number;
}

interface Box {
  x: number; // left
  y: number; // top
  w: number;
  h: number;
}

const LABEL_MAX_WIDTH = 116;
const LINE_HEIGHT = 15;
const MARGIN = 14;
const STOCK_SPACING = 250;
const CLOUD_DISTANCE = 130;
const GRID = 20;
const MAX_RADIUS = 1600;

/** Below stocks, flows and auxiliaries the editor draws a sparkline, below constants a slider (Live Tuning). */
const SPARKLINE_H = 20;
const SLIDER = { w: 120, h: 26 };
const NUMBER_RE = /^\s*[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?\s*$/i;

const WIDE_RE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/;

/** Approximate text width of a diagram label (the browser measures exactly; this is good enough for placement). */
export function textWidth(text: string, fontSize = 12): number {
  let w = 0;
  for (const ch of text) w += WIDE_RE.test(ch) ? fontSize : ch === ' ' ? fontSize * 0.3 : fontSize * 0.56;
  return w;
}

function labelSize(text: string, maxWidth = LABEL_MAX_WIDTH): { w: number; h: number } {
  const tw = textWidth(text);
  const lines = Math.max(1, Math.ceil(tw / maxWidth));
  return { w: Math.min(tw, maxWidth), h: lines * LINE_HEIGHT };
}

/** Bounding box of an element at its current position (approximate), with the space for sliders and sparklines below. */
export function elementBox(m: Model, el: SketchElement): Box {
  const b = shapeBox(m, el);
  const v = 'varId' in el ? m.variables[el.varId] : undefined;
  if (el.type === 'aux' && v && !v.lookup && !v.subscripts?.length && NUMBER_RE.test(v.equation)) {
    const w = Math.max(b.w, SLIDER.w);
    return { x: el.x - w / 2, y: b.y, w, h: b.h + SLIDER.h };
  }
  if (el.type === 'stock' || el.type === 'aux' || (el.type === 'flow' && el.labelPos !== 'top')) return { ...b, h: b.h + SPARKLINE_H };
  return b;
}

function shapeBox(m: Model, el: SketchElement): Box {
  const name = 'varId' in el ? (m.variables[el.varId]?.name ?? '?') : '';
  switch (el.type) {
    case 'stock': {
      const w = el.w ?? DEFAULT_SIZES.stock.w;
      const h = el.h ?? DEFAULT_SIZES.stock.h;
      return { x: el.x - w / 2, y: el.y - h / 2, w, h };
    }
    case 'aux':
    case 'alias': {
      const l = labelSize(el.type === 'alias' ? `<${name}>` : name, el.w && el.w > 40 ? el.w : LABEL_MAX_WIDTH);
      const w = l.w + 12;
      const h = l.h + 8;
      return { x: el.x - w / 2, y: el.y - h / 2, w, h };
    }
    case 'flow': {
      const l = labelSize(name);
      const r = 11;
      if (el.labelPos === 'right' || el.labelPos === 'left') {
        const w = r * 2 + 6 + l.w;
        const h = Math.max(r * 2, l.h);
        return el.labelPos === 'right' ? { x: el.x - r, y: el.y - h / 2, w, h } : { x: el.x + r - w, y: el.y - h / 2, w, h };
      }
      const w = Math.max(r * 2, l.w + 4);
      const h = r * 2 + 4 + l.h;
      return el.labelPos === 'top' ? { x: el.x - w / 2, y: el.y + r - h, w, h } : { x: el.x - w / 2, y: el.y - r, w, h };
    }
    case 'cloud': {
      const w = el.w ?? DEFAULT_SIZES.cloud.w;
      const h = el.h ?? DEFAULT_SIZES.cloud.h;
      return { x: el.x - w / 2, y: el.y - h / 2, w, h };
    }
    case 'comment': {
      const l = labelSize(el.text, 160);
      const w = Math.max(el.w ?? 0, l.w + 12);
      const h = Math.max(el.h ?? 0, l.h + 8);
      return { x: el.x - w / 2, y: el.y - h / 2, w, h };
    }
    case 'graph': {
      const w = el.w ?? DEFAULT_SIZES.graph.w;
      const h = el.h ?? DEFAULT_SIZES.graph.h;
      return { x: el.x - w / 2, y: el.y - h / 2, w, h };
    }
  }
}

function boxAt(m: Model, el: SketchElement, p: Pt): Box {
  return elementBox(m, { ...el, x: p.x, y: p.y } as SketchElement);
}

function overlaps(a: Box, b: Box, margin = MARGIN): boolean {
  return a.x < b.x + b.w + margin && b.x < a.x + a.w + margin && a.y < b.y + b.h + margin && b.y < a.y + a.h + margin;
}

/**
 * Similarity transform of a connector's control point when its endpoints move,
 * so that the arc keeps its shape.
 */
export function transformCurvePoint(curve: Pt, oldA: Pt, oldB: Pt, newA: Pt, newB: Pt): Pt {
  const ox = oldB.x - oldA.x;
  const oy = oldB.y - oldA.y;
  const len2 = ox * ox + oy * oy;
  if (len2 < 1e-6) return { x: curve.x + newA.x - oldA.x, y: curve.y + newA.y - oldA.y };
  const rx = curve.x - oldA.x;
  const ry = curve.y - oldA.y;
  const u = (rx * ox + ry * oy) / len2;
  const v = (-rx * oy + ry * ox) / len2;
  const nx = newB.x - newA.x;
  const ny = newB.y - newA.y;
  return { x: newA.x + u * nx - v * ny, y: newA.y + u * ny + v * nx };
}

/** Valve position of a pipe between two fixed ends (as the editor draws new flows). */
export function valveBetween(a: SketchElement, b: SketchElement): { valve: Pt; horizontal: boolean } {
  const horizontal = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
  const half = (e: SketchElement) =>
    e.type === 'stock'
      ? { w: (e.w ?? DEFAULT_SIZES.stock.w) / 2, h: (e.h ?? DEFAULT_SIZES.stock.h) / 2 }
      : { w: (e.w ?? DEFAULT_SIZES.cloud.w) / 2, h: (e.h ?? DEFAULT_SIZES.cloud.h) / 2 };
  const ha = half(a);
  const hb = half(b);
  if (horizontal) {
    const left = a.x < b.x ? a.x + ha.w : a.x - ha.w;
    const right = a.x < b.x ? b.x - hb.w : b.x + hb.w;
    let y = a.y;
    if (Math.abs(a.y - b.y) <= Math.min(ha.h, hb.h) - 4) y = (Math.max(a.y - ha.h, b.y - hb.h) + Math.min(a.y + ha.h, b.y + hb.h)) / 2;
    return { valve: { x: (left + right) / 2, y }, horizontal };
  }
  const top = a.y < b.y ? a.y + ha.h : a.y - ha.h;
  const bottom = a.y < b.y ? b.y - hb.h : b.y + hb.h;
  return { valve: { x: a.x, y: (top + bottom) / 2 }, horizontal };
}

/** Segments of the pipe from a stock or cloud to a valve, as the editor routes it (straight, or leaving vertically then turning). */
function pipeSegments(m: Model, end: SketchElement, v: Pt): [Pt, Pt][] {
  const b = shapeBox(m, end);
  if (v.y >= b.y + 3 && v.y <= b.y + b.h - 3) return [[{ x: v.x < end.x ? b.x : b.x + b.w, y: v.y }, v]];
  if (v.x >= b.x + 3 && v.x <= b.x + b.w - 3) return [[{ x: v.x, y: v.y < end.y ? b.y : b.y + b.h }, v]];
  const y = v.y < end.y ? b.y : b.y + b.h;
  return [
    [{ x: end.x, y }, { x: end.x, y: v.y }],
    [{ x: end.x, y: v.y }, v],
  ];
}

function segmentBox([p, q]: [Pt, Pt]): Box {
  return { x: Math.min(p.x, q.x) - 3, y: Math.min(p.y, q.y) - 3, w: Math.abs(p.x - q.x) + 6, h: Math.abs(p.y - q.y) + 6 };
}

interface Obstacle {
  box: Box;
  /** element id, or "pipe:<flow element id>" */
  owner: string;
}

const CELL = 120;

/** Obstacles bucketed by grid cell, so that a free spot is found quickly in large diagrams. */
class ObstacleIndex {
  private cells = new Map<string, Obstacle[]>();

  private *keys(b: Box, margin: number): Generator<string> {
    const x0 = Math.floor((b.x - margin) / CELL);
    const x1 = Math.floor((b.x + b.w + margin) / CELL);
    const y0 = Math.floor((b.y - margin) / CELL);
    const y1 = Math.floor((b.y + b.h + margin) / CELL);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) yield `${x},${y}`;
  }

  add(o: Obstacle) {
    for (const k of this.keys(o.box, 0)) {
      let list = this.cells.get(k);
      if (!list) this.cells.set(k, (list = []));
      list.push(o);
    }
  }

  hits(b: Box, margin: number, ignore?: Set<string>): boolean {
    for (const k of this.keys(b, margin)) {
      for (const o of this.cells.get(k) ?? []) if (!ignore?.has(o.owner) && overlaps(b, o.box, margin)) return true;
    }
    return false;
  }
}

class Placer {
  /** occupied areas of the view: placed elements and pipes */
  private obstacles = new ObstacleIndex();
  private rowCursor: Pt | null = null;

  constructor(
    private readonly m: Model,
    private readonly view: string,
    private readonly pending: Set<string>,
  ) {
    for (const el of Object.values(m.elements)) {
      if (el.view !== view || pending.has(el.id)) continue;
      this.obstacles.add({ box: elementBox(m, el), owner: el.id });
    }
    for (const el of Object.values(m.elements)) if (el.view === view && el.type === 'flow') this.addPipe(el);
  }

  private placed(id: string): SketchElement | undefined {
    const el = this.m.elements[id];
    return el && !this.pending.has(id) ? el : undefined;
  }

  /** Pipes are obstacles too (when both ends and the valve are placed). */
  private addPipe(f: FlowElement) {
    const a = this.placed(f.from);
    const b = this.placed(f.to);
    if (!a || !b || this.pending.has(f.id)) return;
    for (const seg of [...pipeSegments(this.m, a, f), ...pipeSegments(this.m, b, f)]) {
      this.obstacles.add({ box: segmentBox(seg), owner: `pipe:${f.id}` });
    }
  }

  private isFree(b: Box, ignore?: Set<string>, margin = MARGIN): boolean {
    return !this.obstacles.hits(b, margin, ignore);
  }

  /** Whether a pipe along these segments would cross nothing but its own ends. */
  private routeFree(segments: [Pt, Pt][], ignore: Set<string>): boolean {
    return segments.every((seg) => this.isFree(segmentBox(seg), ignore, 4));
  }

  /** The free position closest to `anchor` (searching outwards on a grid). */
  private findFree(el: SketchElement, anchor: Pt, prefer: 'any' | 'horizontal' = 'any'): Pt {
    const a = { x: round1(anchor.x), y: round1(anchor.y) };
    if (this.isFree(boxAt(this.m, el, a))) return a;
    for (let r = GRID; r <= MAX_RADIUS; r += GRID) {
      const ring: Pt[] = [];
      for (let d = -r; d <= r; d += GRID) {
        ring.push({ x: a.x + d, y: a.y - r }, { x: a.x + d, y: a.y + r });
        if (d !== -r && d !== r) ring.push({ x: a.x - r, y: a.y + d }, { x: a.x + r, y: a.y + d });
      }
      const cost = (p: Pt) => {
        const dx = p.x - a.x;
        const dy = p.y - a.y;
        return prefer === 'horizontal' ? Math.hypot(dx * 0.6, dy * 1.6) : Math.hypot(dx, dy * 1.15);
      };
      ring.sort((p, q) => cost(p) - cost(q));
      for (const p of ring) if (this.isFree(boxAt(this.m, el, p))) return p;
    }
    return a;
  }

  private commit(el: SketchElement, p: Pt) {
    el.x = round1(p.x);
    el.y = round1(p.y);
    this.pending.delete(el.id);
    this.obstacles.add({ box: elementBox(this.m, el), owner: el.id });
  }

  private bounds(): Box | null {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const el of Object.values(this.m.elements)) {
      if (el.view !== this.view || this.pending.has(el.id)) continue;
      const b = elementBox(this.m, el);
      x0 = Math.min(x0, b.x);
      y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.w);
      y1 = Math.max(y1, b.y + b.h);
    }
    return x0 === Infinity ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  /**
   * Where unrelated new elements go: a new structure (stock chain) starts a row
   * below the diagram; loose auxiliaries fill a row from left to right.
   */
  private nextSlot(width: number, mode: 'newRow' | 'row'): Pt {
    const b = this.bounds();
    if (mode === 'row' && this.rowCursor) {
      const x = this.rowCursor.x + Math.max(140, width + 40);
      this.rowCursor = b && x > b.x + Math.max(b.w, 900) ? { x: b.x + width / 2 + 20, y: b.y + b.h + 60 } : { x, y: this.rowCursor.y };
      return this.rowCursor;
    }
    const p = b ? { x: Math.max(b.x, 40) + width / 2 + 20, y: b.y + b.h + (mode === 'newRow' ? 120 : 60) } : { x: 220, y: 180 };
    this.rowCursor = p;
    return p;
  }

  /** Valve of a pipe between two placed ends: in the middle, or beside the row when the straight pipe is blocked. */
  private placeValveBetween(f: FlowElement, a: SketchElement, b: SketchElement) {
    const base = valveBetween(a, b);
    const ignore = new Set([a.id, b.id, f.id, `pipe:${f.id}`]);
    const options = [base];
    for (const d of [100, -100, 160, -160, 220, -220, 300, -300]) {
      options.push(
        base.horizontal
          ? { valve: { x: base.valve.x, y: (d > 0 ? Math.max(a.y, b.y) : Math.min(a.y, b.y)) + d }, horizontal: true }
          : { valve: { x: (d > 0 ? Math.max(a.x, b.x) : Math.min(a.x, b.x)) + d, y: base.valve.y }, horizontal: false },
      );
    }
    const ok = options.find(({ valve, horizontal }) => {
      const box = boxAt(this.m, { ...f, labelPos: horizontal ? 'bottom' : 'right' } as SketchElement, valve);
      return this.isFree(box, ignore) && this.routeFree([...pipeSegments(this.m, a, valve), ...pipeSegments(this.m, b, valve)], ignore);
    });
    const chosen = ok ?? base;
    f.labelPos = chosen.horizontal ? 'bottom' : 'right';
    this.commit(f, chosen.valve);
  }

  /** A pipe from a placed stock to a new cloud: the first free direction (inflows come from the left, outflows go right). */
  private placeCloudPipe(f: FlowElement, fixed: SketchElement, cloud: SketchElement, inflow: boolean) {
    const fb = shapeBox(this.m, fixed);
    const dirs: Pt[] = inflow
      ? [{ x: -1, y: 0 }, { x: 0, y: -1 }, { x: 0, y: 1 }, { x: 1, y: 0 }]
      : [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }, { x: -1, y: 0 }];
    const ignore = new Set([fixed.id, cloud.id, f.id, `pipe:${f.id}`]);
    type Option = { cloud: Pt; valve: Pt; horizontal: boolean };
    let first: Option | null = null;
    let found: Option | null = null;
    for (const reachExtra of [0, 80]) {
      for (const d of dirs) {
        const reach = (d.x ? fb.w / 2 : fb.h / 2) + CLOUD_DISTANCE + reachExtra;
        const cp = { x: fixed.x + d.x * reach, y: fixed.y + d.y * reach };
        const edge = { x: fixed.x + d.x * (fb.w / 2), y: fixed.y + d.y * (fb.h / 2) };
        const vp = { x: (edge.x + cp.x) / 2, y: (edge.y + cp.y) / 2 };
        const horizontal = d.x !== 0;
        const option = { cloud: cp, valve: vp, horizontal };
        first ??= option;
        const vBox = boxAt(this.m, { ...f, labelPos: horizontal ? 'bottom' : 'right' } as SketchElement, vp);
        if (this.isFree(boxAt(this.m, cloud, cp), ignore) && this.isFree(vBox, ignore) && this.routeFree([[edge, cp]], ignore)) {
          found = option;
          break;
        }
      }
      if (found) break;
    }
    const chosen = found ?? first;
    this.commit(cloud, chosen!.cloud);
    f.labelPos = chosen!.horizontal ? 'bottom' : 'right';
    this.commit(f, chosen!.valve);
  }

  run() {
    const els = () => Object.values(this.m.elements).filter((e) => e.view === this.view && this.pending.has(e.id));
    const flows = Object.values(this.m.elements).filter((e): e is FlowElement => e.view === this.view && e.type === 'flow');

    // 1. stocks: next to a stock they exchange a flow with, else in a row
    for (const s of els().filter((e) => e.type === 'stock')) {
      let anchor: Pt | null = null;
      for (const f of flows) {
        const down = f.from !== s.id && f.to === s.id ? this.placed(f.from) : undefined;
        const up = f.from === s.id && f.to !== s.id ? this.placed(f.to) : undefined;
        if (down?.type === 'stock') anchor = { x: down.x + STOCK_SPACING, y: down.y };
        else if (up?.type === 'stock') anchor = { x: up.x - STOCK_SPACING, y: up.y };
        if (anchor) break;
      }
      this.commit(s, this.findFree(s, anchor ?? this.nextSlot(elementBox(this.m, s).w, 'newRow'), 'horizontal'));
    }

    // 2. flows: pipes between their ends, clouds at free ends
    for (const f of flows) {
      const a = this.m.elements[f.from];
      const b = this.m.elements[f.to];
      if (!a || !b) continue;
      const aFree = this.pending.has(a.id) && a.type === 'cloud';
      const bFree = this.pending.has(b.id) && b.type === 'cloud';
      const valvePending = this.pending.has(f.id);
      if (!aFree && !bFree) {
        if (!valvePending) continue;
        this.placeValveBetween(f, a, b);
      } else if (aFree && bFree) {
        const center = valvePending ? this.findFree({ ...f, labelPos: 'bottom' }, this.nextSlot(260, 'newRow'), 'horizontal') : { x: f.x, y: f.y };
        this.commit(a, { x: center.x - 110, y: center.y });
        this.commit(b, { x: center.x + 110, y: center.y });
        if (valvePending) {
          f.labelPos = 'bottom';
          this.commit(f, center);
        }
      } else if (!valvePending) {
        // the valve was placed explicitly: the cloud goes on the far side of it
        const fixed = aFree ? b : a;
        const dx = f.x - fixed.x;
        const dy = f.y - fixed.y;
        const d = Math.hypot(dx, dy) || 1;
        this.commit(aFree ? a : b, { x: f.x + (dx / d) * 100, y: f.y + (dy / d) * 100 });
      } else {
        this.placeCloudPipe(f, aFree ? b : a, aFree ? a : b, aFree);
      }
      this.addPipe(f);
    }

    // 3. auxiliaries: next to the variables they are connected with
    const related = relations(this.m);
    const placedByVar = new Map<string, Pt[]>();
    const notePlaced = (el: SketchElement) => {
      if (!('varId' in el) || el.view !== this.view || this.pending.has(el.id)) return;
      if (!placedByVar.has(el.varId)) placedByVar.set(el.varId, []);
      placedByVar.get(el.varId)!.push(el);
    };
    for (const el of Object.values(this.m.elements)) notePlaced(el);
    let rest = els().filter((e) => e.type === 'aux');
    while (rest.length) {
      let best: { el: SketchElement; anchor: Pt; n: number } | null = null;
      for (const el of rest) {
        const pts: Pt[] = [];
        for (const id of related.get((el as { varId: string }).varId) ?? []) pts.push(...(placedByVar.get(id) ?? []));
        if (!pts.length || (best && pts.length <= best.n)) continue;
        const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
        const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
        // a single neighbour: sit above (or below) it, not on it
        best = { el, anchor: pts.length === 1 ? { x: cx, y: cy - 75 } : { x: cx, y: cy }, n: pts.length };
      }
      if (!best) {
        for (const el of rest) this.commit(el, this.findFree(el, this.nextSlot(elementBox(this.m, el).w, 'row')));
        break;
      }
      this.commit(best.el, this.findFree(best.el, best.anchor));
      notePlaced(best.el);
      rest = rest.filter((e) => e !== best!.el);
    }

    // 4. aliases next to the variable their arrow points to
    for (const al of els().filter((e) => e.type === 'alias')) {
      const c = Object.values(this.m.connectors).find((x) => x.from === al.id);
      const target = c ? this.m.elements[c.to] : undefined;
      const anchor = target ? { x: target.x - 90, y: target.y - 60 } : this.nextSlot(elementBox(this.m, al).w, 'row');
      this.commit(al, this.findFree(al, anchor));
    }

    // 5. everything else (comments, graphs, stray clouds) to the right of the diagram
    for (const el of els()) {
      const b = this.bounds();
      const box = elementBox(this.m, el);
      const anchor = b ? { x: b.x + b.w + box.w / 2 + 60, y: b.y + box.h / 2 } : { x: 220 + box.w / 2, y: 180 + box.h / 2 };
      this.commit(el, this.findFree(el, anchor));
    }
  }
}

/** Variable id -> ids of the variables it uses or that use it. */
function relations(m: Model): Map<string, Set<string>> {
  const byName = new Map(Object.values(m.variables).map((v) => [canonicalName(v.name), v.id]));
  const out = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (a === b) return;
    if (!out.has(a)) out.set(a, new Set());
    if (!out.has(b)) out.set(b, new Set());
    out.get(a)!.add(b);
    out.get(b)!.add(a);
  };
  for (const v of Object.values(m.variables)) {
    const texts = [v.equation, v.initial, ...(v.elementEquations ?? []).flatMap((d) => [d.equation, d.initial])];
    for (const t of texts) {
      if (!t) continue;
      for (const n of referencedNames(t)) {
        const id = byName.get(n);
        if (id) link(v.id, id);
      }
    }
  }
  return out;
}

/** Places the elements in `pending` (ids; their x/y are ignored). The set is emptied. */
export function placeElements(m: Model, pending: Set<string>): void {
  const views = new Set<string>();
  for (const id of pending) {
    const el = m.elements[id];
    if (el) views.add(el.view);
    else pending.delete(id);
  }
  for (const view of views) new Placer(m, view, pending).run();
}
