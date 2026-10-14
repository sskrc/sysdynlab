import { describe, expect, it } from 'vitest';
import { layoutSliders, type Rect } from '../src/editor/canvas/sliderLayout';

const SIZE = { w: 108, h: 22, gap: 3 };
/** label bounds of a constant centered at (x, y) */
const label = (x: number, y: number, w = 40): Rect => ({ x: x - w / 2, y: y - 8, w, h: 16 });
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** share of `b` covered by `a` */
const hidden = (a: Rect, b: Rect) =>
  (Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))) / (b.w * b.h);
const rects = (m: Map<string, { x: number; y: number }>) => new Map([...m].map(([id, p]) => [id, { ...p, w: SIZE.w, h: SIZE.h }]));

function expectNoSliderOverlap(placed: Map<string, Rect>) {
  const list = [...placed.values()];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) expect(overlaps(list[i], list[j])).toBe(false);
}

describe('layoutSliders', () => {
  it('puts a lone slider centered right below its constant', () => {
    const b = label(200, 100);
    const out = layoutSliders([{ id: 'a', bounds: b }], [b], SIZE);
    expect(out.get('a')).toEqual({ x: 200 - 54, y: b.y + b.h + 3, far: false });
  });

  it('keeps sliders of neighbouring constants apart and next to their constants', () => {
    // like "b" and "c" in the Roessler model: 51 px apart
    const b = label(416, 122, 12);
    const c = label(467, 127, 12);
    const out = layoutSliders(
      [
        { id: 'b', bounds: b },
        { id: 'c', bounds: c },
      ],
      [b, c],
      SIZE,
    );
    const placed = rects(out);
    expectNoSliderOverlap(placed);
    expect(out.get('b')?.far).toBe(false);
    expect(out.get('c')?.far).toBe(false);
    // neither slider hides the other constant's name (touching the edge of its box is fine)
    expect(hidden(placed.get('b')!, c)).toBeLessThan(0.15);
    expect(hidden(placed.get('c')!, b)).toBeLessThan(0.15);
  });

  it('places sliders of a column of parameters beside them instead of on the next name', () => {
    const items = Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, bounds: label(300, 100 + i * 26, 70) }));
    const out = layoutSliders(items, items.map((i) => i.bounds), SIZE);
    const placed = rects(out);
    expectNoSliderOverlap(placed);
    for (const it of items) {
      expect(out.get(it.id)?.far).toBe(false);
      for (const other of items) expect(overlaps(placed.get(it.id)!, other.bounds)).toBe(false);
    }
  });

  it('never overlaps even when many constants sit on top of each other', () => {
    const items = Array.from({ length: 40 }, (_, i) => ({ id: `k${i}`, bounds: label(500 + (i % 3), 300 + (i % 2)) }));
    const out = layoutSliders(items, items.map((i) => i.bounds), SIZE);
    expect(out.size).toBe(40);
    expectNoSliderOverlap(rects(out));
    expect([...out.values()].some((p) => p.far)).toBe(true);
  });

  it('avoids graphs on the diagram but ignores a frame drawn around the constant', () => {
    const b = label(200, 100);
    const graph: Rect = { x: 100, y: 112, w: 300, h: 200 };
    const frame: Rect = { x: 0, y: 0, w: 1000, h: 1000 };
    const out = layoutSliders([{ id: 'a', bounds: b }], [b, graph, frame], SIZE);
    const r = rects(out).get('a')!;
    expect(overlaps(r, graph)).toBe(false);
    expect(out.get('a')).toEqual({ x: 200 - 54, y: b.y - 3 - 22, far: false }); // above
  });
});
