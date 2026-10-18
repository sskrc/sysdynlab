import { describe, expect, it } from 'vitest';
import { wheelZoomFactor } from '../src/editor/canvas/DiagramCanvas';

describe('wheelZoomFactor', () => {
  it('follows a touchpad pinch exactly (deltaY = -100·ln(scale))', () => {
    // a pinch to twice the size, split into small events, multiplies up to 2
    const step = (-100 * Math.log(2)) / 20;
    let z = 1;
    for (let i = 0; i < 20; i++) z *= wheelZoomFactor({ deltaY: step, deltaMode: 0 });
    expect(z).toBeCloseTo(2, 6);
    expect(wheelZoomFactor({ deltaY: 100 * Math.log(2) / 2, deltaMode: 0 })).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it('zooms by a moderate fixed step per mouse wheel notch', () => {
    for (const deltaY of [100, 120]) {
      const f = wheelZoomFactor({ deltaY: -deltaY, deltaMode: 0 });
      expect(f).toBeGreaterThan(1.15);
      expect(f).toBeLessThan(1.35);
    }
    const lines = wheelZoomFactor({ deltaY: 3, deltaMode: 1 });
    expect(lines).toBeGreaterThan(0.8);
    expect(lines).toBeLessThan(0.9);
  });
});
