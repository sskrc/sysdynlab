import type { Connector, FlowElement, SketchElement } from '@webvensim/model';
import { DEFAULT_SIZES } from '@webvensim/model';
import { layoutLabel, type LabelLayout } from './text';

export interface Pt {
  x: number;
  y: number;
}

/** Axis-aligned box (top-left based). */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Shape =
  | { kind: 'rect'; cx: number; cy: number; w: number; h: number }
  | { kind: 'circle'; cx: number; cy: number; r: number }
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number };

export interface LabelGeom {
  /** center x of the text block */
  x: number;
  /** top y of the text block */
  y: number;
  layout: LabelLayout;
}

export interface ElementGeometry {
  /** shape arrows/pipes attach to */
  shape: Shape;
  /** full visual bounds (selection, marquee, fit) */
  bounds: Box;
  label?: LabelGeom;
}

export const LABEL_MAX_WIDTH = 116;
export const FONT_SIZE = 12;
export const VALVE_R = 9;

export function shapeCenter(s: Shape): Pt {
  return { x: s.cx, y: s.cy };
}

export function shapeBox(s: Shape): Box {
  switch (s.kind) {
    case 'rect':
      return { x: s.cx - s.w / 2, y: s.cy - s.h / 2, w: s.w, h: s.h };
    case 'circle':
      return { x: s.cx - s.r, y: s.cy - s.r, w: s.r * 2, h: s.r * 2 };
    case 'ellipse':
      return { x: s.cx - s.rx, y: s.cy - s.ry, w: s.rx * 2, h: s.ry * 2 };
  }
}

export function insideShape(s: Shape, p: Pt, pad = 0): boolean {
  switch (s.kind) {
    case 'rect':
      return Math.abs(p.x - s.cx) <= s.w / 2 + pad && Math.abs(p.y - s.cy) <= s.h / 2 + pad;
    case 'circle':
      return Math.hypot(p.x - s.cx, p.y - s.cy) <= s.r + pad;
    case 'ellipse': {
      const dx = (p.x - s.cx) / (s.rx + pad);
      const dy = (p.y - s.cy) / (s.ry + pad);
      return dx * dx + dy * dy <= 1;
    }
  }
}

export function unionBox(a: Box, b: Box): Box {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export function boxContains(outer: Box, inner: Box): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
}

export function boxesIntersect(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function normalizeBox(a: Pt, b: Pt): Box {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

/** Display text of an element (alias names are wrapped in <>). */
export function elementText(el: SketchElement, name: string | undefined): string {
  switch (el.type) {
    case 'alias':
      return `<${name ?? '?'}>`;
    case 'comment':
      return el.text;
    case 'cloud':
      return '';
    case 'graph':
      return el.title ?? '';
    default:
      return name ?? '?';
  }
}

/** Geometry of an element. `name` is the variable name for variable elements. */
export function elementGeometry(el: SketchElement, name: string | undefined): ElementGeometry {
  const fontSize = el.style?.fontSize ?? FONT_SIZE;
  const bold = !!el.style?.bold;
  switch (el.type) {
    case 'stock': {
      const w = el.w ?? DEFAULT_SIZES.stock.w;
      const h = el.h ?? DEFAULT_SIZES.stock.h;
      const shape: Shape = { kind: 'rect', cx: el.x, cy: el.y, w, h };
      const pos = el.labelPos ?? 'center';
      const layout = layoutLabel(name ?? '?', pos === 'center' ? Math.max(30, w - 10) : LABEL_MAX_WIDTH, fontSize, bold);
      let label: LabelGeom;
      if (pos === 'center') label = { x: el.x, y: el.y - layout.height / 2, layout };
      else if (pos === 'top') label = { x: el.x, y: el.y - h / 2 - 3 - layout.height, layout };
      else if (pos === 'left') label = { x: el.x - w / 2 - 4 - layout.width / 2, y: el.y - layout.height / 2, layout };
      else if (pos === 'right') label = { x: el.x + w / 2 + 4 + layout.width / 2, y: el.y - layout.height / 2, layout };
      else label = { x: el.x, y: el.y + h / 2 + 3, layout };
      const lb: Box = { x: label.x - layout.width / 2, y: label.y, w: layout.width, h: layout.height };
      return { shape, bounds: unionBox(shapeBox(shape), lb), label };
    }
    case 'aux':
    case 'alias': {
      const text = elementText(el, name);
      const layout = layoutLabel(text, el.w && el.w > 40 ? el.w : LABEL_MAX_WIDTH, fontSize, bold);
      const shapeKind = el.type === 'aux' ? (el.shape ?? 'none') : 'none';
      const label: LabelGeom = { x: el.x, y: el.y - layout.height / 2, layout };
      if (shapeKind === 'circle') {
        const r = Math.max(14, layout.width / 2 + 6, layout.height / 2 + 6);
        const shape: Shape = { kind: 'circle', cx: el.x, cy: el.y, r };
        return { shape, bounds: shapeBox(shape), label };
      }
      const pw = layout.width + 10;
      const ph = layout.height + 6;
      const shape: Shape =
        shapeKind === 'box' || shapeKind === 'diamond'
          ? { kind: 'rect', cx: el.x, cy: el.y, w: pw + 4, h: ph + 4 }
          : { kind: 'ellipse', cx: el.x, cy: el.y, rx: pw / 2 + 2, ry: ph / 2 + 3 };
      return { shape, bounds: { x: el.x - pw / 2, y: el.y - ph / 2, w: pw, h: ph }, label };
    }
    case 'flow': {
      const shape: Shape = { kind: 'circle', cx: el.x, cy: el.y, r: VALVE_R + 2 };
      const layout = layoutLabel(name ?? '?', el.w && el.w > 40 ? el.w : LABEL_MAX_WIDTH, fontSize, bold);
      const pos = el.labelPos ?? 'bottom';
      let label: LabelGeom;
      if (pos === 'top') label = { x: el.x, y: el.y - VALVE_R - 4 - layout.height, layout };
      else if (pos === 'left') label = { x: el.x - VALVE_R - 6 - layout.width / 2, y: el.y - layout.height / 2, layout };
      else if (pos === 'right') label = { x: el.x + VALVE_R + 6 + layout.width / 2, y: el.y - layout.height / 2, layout };
      else label = { x: el.x, y: el.y + VALVE_R + 4, layout };
      const lb: Box = { x: label.x - layout.width / 2 - 2, y: label.y - 1, w: layout.width + 4, h: layout.height + 2 };
      return { shape, bounds: unionBox(shapeBox(shape), lb), label };
    }
    case 'cloud': {
      const w = el.w ?? DEFAULT_SIZES.cloud.w;
      const h = el.h ?? DEFAULT_SIZES.cloud.h;
      const shape: Shape = { kind: 'rect', cx: el.x, cy: el.y, w, h };
      return { shape, bounds: shapeBox(shape) };
    }
    case 'graph': {
      const w = el.w ?? DEFAULT_SIZES.graph.w;
      const h = el.h ?? DEFAULT_SIZES.graph.h;
      const shape: Shape = { kind: 'rect', cx: el.x, cy: el.y, w, h };
      return { shape, bounds: shapeBox(shape) };
    }
    case 'comment': {
      const shapeKind = el.shape ?? 'none';
      if (shapeKind === 'loop-cw' || shapeKind === 'loop-ccw') {
        const r = Math.max(16, (el.w ?? 36) / 2);
        const layout = layoutLabel(el.text || '', r * 1.6, fontSize, true);
        const shape: Shape = { kind: 'circle', cx: el.x, cy: el.y, r };
        return { shape, bounds: shapeBox(shape), label: { x: el.x, y: el.y - layout.height / 2, layout } };
      }
      const layout = layoutLabel(el.text || ' ', el.w && el.w > 30 ? el.w - 12 : 180, fontSize, bold);
      const w = Math.max(layout.width + 14, shapeKind === 'box' ? el.w ?? 0 : 0);
      const h = Math.max(layout.height + 10, shapeKind === 'box' ? el.h ?? 0 : 0);
      const shape: Shape = { kind: 'rect', cx: el.x, cy: el.y, w, h };
      return { shape, bounds: shapeBox(shape), label: { x: el.x, y: el.y - layout.height / 2, layout } };
    }
  }
}

/* ------------------------------------------------------------------------ */
/* Connectors (circular arcs through a control point)                        */
/* ------------------------------------------------------------------------ */

export function circleThrough(a: Pt, b: Pt, c: Pt): { cx: number; cy: number; r: number } | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a.x * a.x + a.y * a.y;
  const b2 = b.x * b.x + b.y * b.y;
  const c2 = c.x * c.x + c.y * c.y;
  const cx = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
  const cy = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  return { cx, cy, r: Math.hypot(a.x - cx, a.y - cy) };
}

function mod2pi(a: number): number {
  const t = Math.PI * 2;
  return ((a % t) + t) % t;
}

/** Perpendicular distance of p from the line a-b. */
export function distanceToLine(p: Pt, a: Pt, b: Pt): number {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / len;
}

export interface CurveFn {
  at(t: number): Pt;
  tangent(t: number): Pt;
  arc: { cx: number; cy: number; r: number; a1: number; delta: number } | null;
}

export function makeCurve(p1: Pt, p2: Pt, control?: Pt | null): CurveFn {
  if (control && distanceToLine(control, p1, p2) > 2) {
    const c = circleThrough(p1, control, p2);
    if (c && c.r < 1e5) {
      const a1 = Math.atan2(p1.y - c.cy, p1.x - c.cx);
      const a2 = Math.atan2(p2.y - c.cy, p2.x - c.cx);
      const ac = Math.atan2(control.y - c.cy, control.x - c.cx);
      const dPos = mod2pi(a2 - a1);
      const delta = mod2pi(ac - a1) < dPos ? dPos : dPos - Math.PI * 2;
      return {
        arc: { ...c, a1, delta },
        at: (t) => {
          const a = a1 + t * delta;
          return { x: c.cx + c.r * Math.cos(a), y: c.cy + c.r * Math.sin(a) };
        },
        tangent: (t) => {
          const a = a1 + t * delta;
          const s = Math.sign(delta);
          return { x: -Math.sin(a) * s, y: Math.cos(a) * s };
        },
      };
    }
  }
  const len = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
  const dir = { x: (p2.x - p1.x) / len, y: (p2.y - p1.y) / len };
  return {
    arc: null,
    at: (t) => ({ x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t }),
    tangent: () => dir,
  };
}

/** Finds the parameter where the curve leaves `shape`, searching from `from` toward `to`. */
function exitParam(curve: CurveFn, shape: Shape, from: number, to: number, pad: number): number {
  const N = 48;
  let prev = from;
  for (let i = 1; i <= N; i++) {
    const t = from + ((to - from) * i) / N;
    if (!insideShape(shape, curve.at(t), pad)) {
      let lo = prev;
      let hi = t;
      for (let k = 0; k < 20; k++) {
        const mid = (lo + hi) / 2;
        if (insideShape(shape, curve.at(mid), pad)) lo = mid;
        else hi = mid;
      }
      return hi;
    }
    prev = t;
  }
  return from;
}

export interface ConnectorGeom {
  path: string;
  start: Pt;
  tip: Pt;
  /** unit direction at the tip */
  dir: Pt;
  /** point on the curve in the middle (curve handle) */
  mid: Pt;
  midTangent: Pt;
  arrow: string;
  polarityPos: Pt;
}

export function connectorGeometry(from: Shape, to: Shape, curvePt?: Pt | null): ConnectorGeom | null {
  const p1 = shapeCenter(from);
  const p2 = shapeCenter(to);
  if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 1) return null;
  const curve = makeCurve(p1, p2, curvePt);
  const t0 = exitParam(curve, from, 0, 1, 1);
  const t1 = exitParam(curve, to, 1, 0, 2);
  if (t1 <= t0) return null;
  const start = curve.at(t0);
  const tip = curve.at(t1);
  const dir = curve.tangent(t1);
  let path: string;
  if (curve.arc) {
    const sweepAngle = curve.arc.delta * (t1 - t0);
    const large = Math.abs(sweepAngle) > Math.PI ? 1 : 0;
    const sweep = curve.arc.delta > 0 ? 1 : 0;
    const r = curve.arc.r;
    path = `M${start.x.toFixed(2)},${start.y.toFixed(2)} A${r.toFixed(2)},${r.toFixed(2)} 0 ${large} ${sweep} ${tip.x.toFixed(2)},${tip.y.toFixed(2)}`;
  } else {
    path = `M${start.x.toFixed(2)},${start.y.toFixed(2)} L${tip.x.toFixed(2)},${tip.y.toFixed(2)}`;
  }
  const L = 9;
  const W = 4.2;
  const perp = { x: -dir.y, y: dir.x };
  const base = { x: tip.x - dir.x * L, y: tip.y - dir.y * L };
  const notch = { x: tip.x - dir.x * L * 0.72, y: tip.y - dir.y * L * 0.72 };
  const arrow = [
    tip,
    { x: base.x + perp.x * W, y: base.y + perp.y * W },
    notch,
    { x: base.x - perp.x * W, y: base.y - perp.y * W },
  ]
    .map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)
    .join(' ');
  const tm = (t0 + t1) / 2;
  const mid = curve.at(tm);
  // polarity on the outer side of the arc (or left of the direction for straight lines)
  let side = perp;
  if (curve.arc) {
    const out = { x: tip.x - curve.arc.cx, y: tip.y - curve.arc.cy };
    if (out.x * perp.x + out.y * perp.y < 0) side = { x: -perp.x, y: -perp.y };
  }
  const polarityPos = { x: tip.x - dir.x * 15 + side.x * 9, y: tip.y - dir.y * 15 + side.y * 9 };
  return { path, start, tip, dir, mid, midTangent: curve.tangent(tm), arrow, polarityPos };
}

/**
 * Re-expresses a control point so that the connector keeps its shape when its
 * endpoints move (similarity transform of the endpoint frame).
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

/* ------------------------------------------------------------------------ */
/* Flow pipes                                                                */
/* ------------------------------------------------------------------------ */

/** Polyline from the border of `s` to point `p`, orthogonal (Vensim-like). */
function routeFrom(s: Shape, p: Pt): Pt[] {
  const b = shapeBox(s);
  const cx = s.cx;
  const cy = s.cy;
  const m = 3;
  if (p.y >= b.y + m && p.y <= b.y + b.h - m) {
    const x = p.x < cx ? b.x : b.x + b.w;
    if ((p.x < cx && p.x <= b.x) || (p.x >= cx && p.x >= b.x + b.w)) return [{ x, y: p.y }, p];
  }
  if (p.x >= b.x + m && p.x <= b.x + b.w - m) {
    const y = p.y < cy ? b.y : b.y + b.h;
    if ((p.y < cy && p.y <= b.y) || (p.y >= cy && p.y >= b.y + b.h)) return [{ x: p.x, y }, p];
  }
  if (insideShape(s, p)) return [{ x: cx, y: cy }, p];
  // L-shape: leave vertically, then go horizontally into p
  const y = p.y < cy ? b.y : b.y + b.h;
  return [{ x: cx, y }, { x: cx, y: p.y }, p];
}

export interface FlowGeom {
  points: Pt[];
  path: string;
  arrow: string;
  valve: Pt;
  /** direction of the pipe at the valve: true if the pipe runs vertically there */
  vertical: boolean;
}

export function flowGeometry(flow: FlowElement, fromShape: Shape | null, toShape: Shape | null): FlowGeom {
  const valve = { x: flow.x, y: flow.y };
  const inPts = fromShape ? routeFrom(fromShape, valve) : [valve];
  const outPts = toShape ? routeFrom(toShape, valve).reverse() : [valve];
  const points = [...inPts.slice(0, -1), valve, ...outPts.slice(1)];
  // vertical at valve?
  const before = inPts.length > 1 ? inPts[inPts.length - 2] : null;
  const after = outPts.length > 1 ? outPts[1] : null;
  const ref = before ?? after;
  const vertical = ref ? Math.abs(ref.x - valve.x) < Math.abs(ref.y - valve.y) : false;
  // arrow at the end
  const end = points[points.length - 1];
  const prev = points.length > 1 ? points[points.length - 2] : end;
  const len = Math.hypot(end.x - prev.x, end.y - prev.y) || 1;
  const dir = { x: (end.x - prev.x) / len, y: (end.y - prev.y) / len };
  const perp = { x: -dir.y, y: dir.x };
  const L = 9;
  const W = 7;
  const base = { x: end.x - dir.x * L, y: end.y - dir.y * L };
  const arrow = [end, { x: base.x + perp.x * W, y: base.y + perp.y * W }, { x: base.x - perp.x * W, y: base.y - perp.y * W }]
    .map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)
    .join(' ');
  // shorten the drawn pipe so it ends at the arrow base
  const drawn = points.slice();
  drawn[drawn.length - 1] = base;
  const path = drawn.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
  return { points, path, arrow, valve, vertical };
}

/** Bounds of a connector (approximate, for marquee). */
export function connectorBox(g: ConnectorGeom): Box {
  return normalizeBox(
    { x: Math.min(g.start.x, g.tip.x, g.mid.x), y: Math.min(g.start.y, g.tip.y, g.mid.y) },
    { x: Math.max(g.start.x, g.tip.x, g.mid.x), y: Math.max(g.start.y, g.tip.y, g.mid.y) },
  );
}

export type { Connector };
