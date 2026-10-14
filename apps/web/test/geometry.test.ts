import { describe, expect, it } from 'vitest';
import {
  circleThrough,
  connectorGeometry,
  flowGeometry,
  insideShape,
  makeCurve,
  transformCurvePoint,
  type Shape,
} from '../src/editor/canvas/geometry';

const rect = (cx: number, cy: number, w = 80, h = 48): Shape => ({ kind: 'rect', cx, cy, w, h });

describe('arcs', () => {
  it('finds the circle through three points', () => {
    const c = circleThrough({ x: -1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 0 })!;
    expect(c.cx).toBeCloseTo(0);
    expect(c.cy).toBeCloseTo(0);
    expect(c.r).toBeCloseTo(1);
    expect(circleThrough({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 })).toBeNull();
  });

  it('the curve passes through the control point and both ends', () => {
    for (const control of [{ x: 50, y: 40 }, { x: 50, y: -40 }]) {
      const curve = makeCurve({ x: 0, y: 0 }, { x: 100, y: 0 }, control);
      expect(curve.at(0).x).toBeCloseTo(0);
      expect(curve.at(1).x).toBeCloseTo(100);
      // somewhere along the arc we hit the control point
      let best = Infinity;
      for (let t = 0; t <= 1; t += 0.001) {
        const p = curve.at(t);
        best = Math.min(best, Math.hypot(p.x - control.x, p.y - control.y));
      }
      expect(best).toBeLessThan(0.5);
    }
  });

  it('connectors start and end on the shape borders', () => {
    const a = rect(0, 0);
    const b = rect(300, 0);
    for (const curve of [undefined, { x: 150, y: 60 }]) {
      const g = connectorGeometry(a, b, curve)!;
      // arrows leave a 1px gap at the source and 2px at the target
      expect(insideShape(a, g.start, 1.5)).toBe(true);
      expect(insideShape(a, g.start, 0.5)).toBe(false);
      expect(insideShape(b, g.tip, 2.5)).toBe(true);
      expect(insideShape(b, g.tip, 1.5)).toBe(false);
      // the arrow points into the target
      expect(g.dir.x).toBeGreaterThan(0);
    }
  });

  it('keeps the arc shape when endpoints move', () => {
    const p = transformCurvePoint({ x: 50, y: 20 }, { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 100 });
    expect(p.x).toBeCloseTo(-20);
    expect(p.y).toBeCloseTo(50);
  });
});

describe('flow pipes', () => {
  const flow = (x: number, y: number) =>
    ({ id: 'f', view: 'v', type: 'flow', varId: 'x', x, y, from: 'a', to: 'b' }) as const;

  it('straight pipe between aligned stocks goes through the valve', () => {
    const g = flowGeometry(flow(150, 0), rect(0, 0), rect(300, 0));
    expect(g.points[0]).toEqual({ x: 40, y: 0 });
    expect(g.points.at(-1)).toEqual({ x: 260, y: 0 });
    expect(g.points.some((p) => p.x === 150 && p.y === 0)).toBe(true);
    expect(g.vertical).toBe(false);
  });

  it('routes an L-shaped pipe when the target is offset', () => {
    const g = flowGeometry(flow(150, 0), rect(0, 0), rect(300, 200));
    // every segment is horizontal or vertical
    for (let i = 1; i < g.points.length; i++) {
      const a = g.points[i - 1];
      const b = g.points[i];
      expect(a.x === b.x || a.y === b.y).toBe(true);
    }
    expect(insideShape(rect(300, 200), g.points.at(-1)!, 0.5)).toBe(true);
  });

  it('vertical pipes are detected', () => {
    const g = flowGeometry(flow(0, 150), rect(0, 0), rect(0, 300));
    expect(g.vertical).toBe(true);
  });
});
