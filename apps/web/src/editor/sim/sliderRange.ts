import type { ConstantInfo } from './protocol';

/** Slider bounds for a constant: its declared range, or a sensible span around the value. */
export function sliderRange(c: ConstantInfo): { min: number; max: number; step: number } {
  const r = c.range ?? {};
  let min = r.min ?? (c.value >= 0 ? 0 : c.value * 2);
  let max = r.max ?? (c.value > 0 ? c.value * 2 : c.value < 0 ? 0 : 1);
  if (max <= min) max = min + 1;
  const step = r.step ?? niceStep((max - min) / 200);
  min = Math.min(min, c.value);
  max = Math.max(max, c.value);
  return { min, max, step };
}

function niceStep(x: number): number {
  if (x <= 0) return 0.01;
  const mag = 10 ** Math.floor(Math.log10(x));
  return [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= x) ?? mag * 10;
}
