/**
 * Runtime helpers referenced by generated simulation code (as `RT.*`).
 */

/** Lookup table in runtime form. */
export interface RTable {
  xs: Float64Array;
  ys: Float64Array;
  extrapolate: boolean;
  /** 0 = linear interpolation, 1 = hold backward (step), 2 = look forward */
  mode: 0 | 1 | 2;
}

/** Per-run mutable context (`C` in generated code). */
export interface RunContext {
  t0: number;
  t1: number;
  dt: number;
  save: number;
  rng: () => number;
  /** DELAY FIXED pipelines */
  df: DelayFixedState[];
  /** effective orders of material delays (see RT.delayOrder) */
  dord: number[];
}

export interface DelayFixedState {
  buf: Float64Array;
  p: number;
}

/** Vensim treats denominators smaller than this as zero in XIDZ/ZIDZ. */
const SMALL = 1e-6;

/** Mulberry32 PRNG — small, fast and good enough for simulation noise. */
export function createRng(seed: number): () => number {
  let a = (Math.floor(seed) >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function normal(rng: () => number): number {
  let u = 0;
  while (u === 0) u = rng();
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function truncate(C: RunContext, min: number, max: number, sample: () => number): number {
  for (let i = 0; i < 100; i++) {
    const x = sample();
    if (x >= min && x <= max) return x;
  }
  return Math.min(max, Math.max(min, sample()));
}

function bsearch(xs: Float64Array, x: number): number {
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }
  return lo;
}

function interp(tb: RTable, x: number, extrapolate: boolean, mode: 0 | 1 | 2): number {
  const xs = tb.xs;
  const ys = tb.ys;
  const n = xs.length;
  if (n === 0 || x !== x) return NaN;
  if (n === 1) return ys[0];
  if (x <= xs[0]) {
    if (extrapolate && x < xs[0] && xs[1] !== xs[0]) return ys[0] + ((x - xs[0]) * (ys[1] - ys[0])) / (xs[1] - xs[0]);
    return ys[0];
  }
  if (x >= xs[n - 1]) {
    if (extrapolate && x > xs[n - 1] && xs[n - 1] !== xs[n - 2]) {
      return ys[n - 1] + ((x - xs[n - 1]) * (ys[n - 1] - ys[n - 2])) / (xs[n - 1] - xs[n - 2]);
    }
    return ys[n - 1];
  }
  const i = bsearch(xs, x);
  if (mode === 1) return ys[i];
  if (mode === 2) return x === xs[i] ? ys[i] : ys[i + 1];
  const dx = xs[i + 1] - xs[i];
  if (dx === 0) return ys[i + 1];
  return ys[i] + ((x - xs[i]) * (ys[i + 1] - ys[i])) / dx;
}

export const RT = {
  /** Vensim MODULO keeps the sign of the dividend (like C fmod): MODULO(-1, 3) = -1 */
  mod(a: number, b: number): number {
    return a % b;
  },
  /** Effective order of a material delay: reduced while order * TIME STEP > delay (as Vensim does). */
  delayOrder(n: number, delay: number, dt: number): number {
    let k = n;
    while (k > 1 && k * dt > delay) k--;
    return k;
  },
  quantum(a: number, q: number): number {
    return q <= 0 ? a : q * Math.trunc(a / q);
  },
  xidz(a: number, b: number, x: number): number {
    return Math.abs(b) < SMALL ? x : a / b;
  },
  zidz(a: number, b: number): number {
    return Math.abs(b) < SMALL ? 0 : a / b;
  },
  /** Vensim evaluates step-like functions at TIME + TIME STEP/2 to avoid round-off issues. */
  step(t: number, dt: number, h: number, st: number): number {
    return t + dt / 2 > st ? h : 0;
  },
  pulse(t: number, dt: number, start: number, width: number): number {
    const w = width > 0 ? width : dt;
    const tt = t + dt / 2;
    return tt > start && tt < start + w ? 1 : 0;
  },
  pulseTrain(t: number, dt: number, start: number, duration: number, repeat: number, end: number): number {
    const tt = t + dt / 2;
    if (tt <= start || tt > end) return 0;
    if (!(repeat > 0)) return tt < start + Math.max(duration, dt) ? 1 : 0;
    const phase = (tt - start) % repeat;
    return phase < Math.max(duration, dt) ? 1 : 0;
  },
  ramp(t: number, _dt: number, slope: number, start: number, end: number): number {
    if (t <= start) return 0;
    if (t >= end) return slope * (end - start);
    return slope * (t - start);
  },

  lk(tb: RTable, x: number): number {
    return interp(tb, x, tb.extrapolate, tb.mode);
  },
  lkExt(tb: RTable, x: number): number {
    return interp(tb, x, true, 0);
  },
  lkFwd(tb: RTable, x: number): number {
    return interp(tb, x, false, 2);
  },
  lkBwd(tb: RTable, x: number): number {
    return interp(tb, x, false, 1);
  },
  lkInv(tb: RTable, y: number): number {
    const xs = tb.xs;
    const ys = tb.ys;
    const n = xs.length;
    if (n === 0 || y !== y) return NaN;
    for (let i = 0; i < n - 1; i++) {
      const y0 = ys[i];
      const y1 = ys[i + 1];
      if ((y >= y0 && y <= y1) || (y <= y0 && y >= y1)) {
        if (y1 === y0) return xs[i];
        return xs[i] + ((y - y0) * (xs[i + 1] - xs[i])) / (y1 - y0);
      }
    }
    // outside the range: nearest point
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(ys[i] - y) < Math.abs(ys[best] - y)) best = i;
    return xs[best];
  },
  lkArea(tb: RTable, a: number, b: number): number {
    if (a === b) return 0;
    if (a > b) return -RT.lkArea(tb, b, a);
    const pts = [a];
    for (const x of tb.xs) if (x > a && x < b) pts.push(x);
    pts.push(b);
    let area = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const x0 = pts[i];
      const x1 = pts[i + 1];
      area += ((RT.lk(tb, x0) + RT.lk(tb, x1)) / 2) * (x1 - x0);
    }
    return area;
  },

  runif(C: RunContext, min: number, max: number): number {
    return min + (max - min) * C.rng();
  },
  rnorm(C: RunContext, min: number, max: number, mean: number, sd: number): number {
    return truncate(C, min, max, () => mean + sd * normal(C.rng));
  },
  rexp(C: RunContext, min: number, max: number, shift: number, stretch: number): number {
    return truncate(C, min, max, () => -Math.log(1 - C.rng()) * stretch + shift);
  },
  rpois(C: RunContext, min: number, max: number, mean: number, shift: number, stretch: number): number {
    const sample = (): number => {
      if (mean <= 0) return shift;
      let k: number;
      if (mean < 30) {
        const L = Math.exp(-mean);
        let p = 1;
        k = 0;
        do {
          k++;
          p *= C.rng();
        } while (p > L);
        k -= 1;
      } else {
        k = Math.max(0, Math.round(mean + Math.sqrt(mean) * normal(C.rng)));
      }
      return k * stretch + shift;
    };
    return truncate(C, min, max, sample);
  },
  rtri(C: RunContext, min: number, max: number, start: number, peak: number, end: number): number {
    const sample = (): number => {
      const u = C.rng();
      const span = end - start;
      if (span <= 0) return start;
      const f = (peak - start) / span;
      return u < f ? start + Math.sqrt(u * span * (peak - start)) : end - Math.sqrt((1 - u) * span * (end - peak));
    };
    return truncate(C, min, max, sample);
  },

  dfMake(delay: number, dt: number, init: number): DelayFixedState {
    const n = Math.max(1, Math.round(delay / dt));
    return { buf: new Float64Array(n).fill(init), p: 0 };
  },
  dfStep(s: DelayFixedState, input: number): number {
    s.buf[s.p] = input;
    s.p = (s.p + 1) % s.buf.length;
    return s.buf[s.p];
  },
};

export type Runtime = typeof RT;

export function makeTable(
  points: [number, number][],
  extrapolate = false,
  interpolation: 'linear' | 'hold-backward' | 'look-forward' = 'linear',
): RTable {
  const sorted = [...points].filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])).sort((a, b) => a[0] - b[0]);
  return {
    xs: Float64Array.from(sorted.map((p) => p[0])),
    ys: Float64Array.from(sorted.map((p) => p[1])),
    extrapolate,
    mode: interpolation === 'hold-backward' ? 1 : interpolation === 'look-forward' ? 2 : 0,
  };
}
