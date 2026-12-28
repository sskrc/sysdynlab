/**
 * Placement of the Live Tuning sliders next to constants, so that sliders never
 * overlap each other and cover as little of the diagram as possible.
 * Everything is in diagram coordinates.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SliderPlacement {
  /** top-left corner of the slider */
  x: number;
  y: number;
  /** pushed away from its constant (a leader line shows where it belongs) */
  far: boolean;
}

/** How many extra rows above/below the constant are tried before giving up on avoiding the diagram. */
const MAX_ROWS = 12;
/** Cost of hiding a whole label (or filling the slider with diagram content), relative to one step down the preference list. */
const COVER_WEIGHT = 12;

function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

const contains = (outer: Rect, inner: Rect) =>
  outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.w >= inner.x + inner.w && outer.y + outer.h >= inner.y + inner.h;

/**
 * @param items     constants with a slider: id and the bounds of their element
 * @param obstacles diagram content the sliders should rather not cover (labels, stocks, mini graphs, graphs)
 * @param size      slider size and the gap to keep, in diagram units
 */
export function layoutSliders(
  items: { id: string; bounds: Rect }[],
  obstacles: Rect[],
  size: { w: number; h: number; gap: number },
): Map<string, SliderPlacement> {
  const { w, h, gap } = size;
  const out = new Map<string, SliderPlacement>();
  const placed: Rect[] = [];
  // the region any candidate of an item can reach
  const reachX = w + 2 * gap;
  const reachY = (MAX_ROWS + 1) * (h + gap) + gap;
  const sorted = [...items].sort((a, b) => a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x);

  for (const { id, bounds: b } of sorted) {
    const near: Rect = { x: b.x - reachX, y: b.y - reachY, w: b.w + 2 * reachX, h: b.h + 2 * reachY };
    // content around this constant, except boxes that enclose it (e.g. a frame around a group of variables)
    const local = obstacles.filter((o) => overlap(o, near) > 0 && !contains(o, b));
    const localPlaced = placed.filter((p) => overlap(p, near) > 0);

    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const below = b.y + b.h + gap;
    const above = b.y - gap - h;
    // in order of preference; the first six keep the slider right next to its constant
    const candidates: { x: number; y: number; far: boolean }[] = [
      { x: cx - w / 2, y: below, far: false },
      { x: b.x, y: below, far: false },
      { x: b.x + b.w - w, y: below, far: false },
      { x: cx - w / 2, y: above, far: false },
      { x: b.x + b.w + 2 * gap, y: cy - h / 2, far: false },
      { x: b.x - 2 * gap - w, y: cy - h / 2, far: false },
    ];
    for (let k = 1; k <= MAX_ROWS; k++) {
      candidates.push({ x: cx - w / 2, y: below + k * (h + gap), far: true });
      candidates.push({ x: cx - w / 2, y: above - k * (h + gap), far: true });
    }

    let best: SliderPlacement | undefined;
    let bestCost = Infinity;
    for (let i = 0; i < candidates.length; i++) {
      const r: Rect = { ...candidates[i], w, h };
      // sliders never overlap each other (with a small margin so they stay distinguishable)
      const padded: Rect = { x: r.x - gap / 2, y: r.y - gap / 2, w: r.w + gap, h: r.h + gap };
      if (localPlaced.some((p) => overlap(p, padded) > 0)) continue;
      // the share of each nearby thing that the slider would hide
      let hidden = 0;
      for (const o of local) {
        const a = overlap(o, r);
        if (a > 0) hidden += a / Math.min(o.w * o.h, w * h);
      }
      const cost = i + COVER_WEIGHT * hidden;
      if (cost < bestCost) {
        bestCost = cost;
        best = candidates[i];
      }
    }
    // everything nearby is taken: go further down until there is room
    if (!best) {
      let y = below + (MAX_ROWS + 1) * (h + gap);
      for (;;) {
        const r: Rect = { x: cx - w / 2 - gap / 2, y: y - gap / 2, w: w + gap, h: h + gap };
        const hit = placed.find((p) => overlap(p, r) > 0);
        if (!hit) break;
        y = hit.y + hit.h + gap;
      }
      best = { x: cx - w / 2, y, far: true };
    }
    const chosen = best;
    out.set(id, chosen);
    placed.push({ x: chosen.x, y: chosen.y, w, h });
  }
  return out;
}
