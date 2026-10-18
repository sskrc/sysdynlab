import { describe, expect, it } from 'vitest';
import { labelChars } from '../src/editor/canvas/ConstantSliders';

describe('labelChars', () => {
  it('fits the longest value the slider can snap to', () => {
    // 0 … 20 in steps of 0.1: "19.9" is longer than the ends "0" and "20"
    expect(labelChars({ min: 0, max: 20, step: 0.1 }, 10)).toBe(4);
    expect(labelChars({ min: 0, max: 0.1, step: 0.0005 }, 0.05)).toBe(6); // "0.0995"
    expect(labelChars({ min: -5, max: 5, step: 0.05 }, 0)).toBe(5); // "-4.95"
  });

  it('counts the current value even when it is off the step grid', () => {
    expect(labelChars({ min: 0, max: 2, step: 1 }, 1.23)).toBe(4);
  });

  it('caps very long labels', () => {
    expect(labelChars({ min: 0, max: 2e7, step: 1.234e3 }, 1.111e7)).toBeLessThanOrEqual(8);
  });
});
