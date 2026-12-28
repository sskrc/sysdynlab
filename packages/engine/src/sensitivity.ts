import type { SimSettings } from '@sysdynlab/model';
import type { Program } from './compiler/types';
import { createRng } from './runtime';

export type Distribution = 'uniform' | 'normal' | 'triangular' | 'lognormal';

export interface SensitivityParam {
  /** constant key, e.g. "birth rate" or "x[a]" (bare name of a subscripted constant = all elements) */
  key: string;
  distribution: Distribution;
  min: number;
  max: number;
  /** normal/lognormal: mean (default: middle of [min, max]) */
  mean?: number;
  /** normal/lognormal: standard deviation (default: (max - min) / 6) */
  sd?: number;
  /** triangular: most likely value (default: middle) */
  mode?: number;
}

export interface SensitivityConfig {
  runs: number;
  seed?: number;
  params: SensitivityParam[];
  /** output keys to collect */
  outputs: string[];
  /** default [5, 25, 50, 75, 95] */
  percentiles?: number[];
  /** 'latin' = Latin hypercube sampling (default 'random') */
  sampling?: 'random' | 'latin';
  /** keep every run's series (memory heavy) */
  keepRuns?: boolean;
  settings?: Partial<SimSettings>;
  /** overrides applied to every run before the sampled parameters */
  baseOverrides?: Record<string, number>;
  onProgress?: (done: number, total: number) => void;
}

export interface SensitivityBand {
  min: Float64Array;
  max: Float64Array;
  mean: Float64Array;
  /** percentile (as string, e.g. "50") -> series */
  percentiles: Record<string, Float64Array>;
}

export interface SensitivityResult {
  time: Float64Array;
  outputs: Record<string, SensitivityBand>;
  runs: number;
  failed: number;
  /** sampled parameter values per run */
  samples: Record<string, number>[];
  /** all runs' series if keepRuns */
  series?: Record<string, Float64Array[]>;
}

/* ------------------------------------------------------- distributions */

/** Standard normal CDF */
export function normCdf(x: number): number {
  // Abramowitz & Stegun 7.1.26 via erf
  const t = 1 / (1 + 0.3275911 * Math.abs(x / Math.SQRT2));
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/** Inverse standard normal CDF (Acklam's algorithm). */
export function normInv(p: number): number {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - pl) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/** Maps a uniform number u in (0,1) to a sample of the parameter's distribution. */
export function sampleParam(p: SensitivityParam, u: number): number {
  const lo = Math.min(p.min, p.max);
  const hi = Math.max(p.min, p.max);
  switch (p.distribution) {
    case 'normal': {
      const mean = p.mean ?? (lo + hi) / 2;
      const sd = p.sd ?? (hi - lo) / 6;
      if (!(sd > 0)) return mean;
      const a = normCdf((lo - mean) / sd);
      const b = normCdf((hi - mean) / sd);
      return Math.min(hi, Math.max(lo, mean + sd * normInv(a + u * (b - a))));
    }
    case 'lognormal': {
      // mean/sd are of the underlying normal distribution of ln(x)
      const mean = p.mean ?? Math.log(Math.max(1e-12, (lo + hi) / 2));
      const sd = p.sd ?? 0.25;
      const a = lo > 0 ? normCdf((Math.log(lo) - mean) / sd) : 0;
      const b = hi > 0 ? normCdf((Math.log(hi) - mean) / sd) : 1;
      return Math.min(hi, Math.max(lo, Math.exp(mean + sd * normInv(a + u * (b - a)))));
    }
    case 'triangular': {
      const mode = Math.min(hi, Math.max(lo, p.mode ?? (lo + hi) / 2));
      const span = hi - lo;
      if (span <= 0) return lo;
      const f = (mode - lo) / span;
      return u < f ? lo + Math.sqrt(u * span * (mode - lo)) : hi - Math.sqrt((1 - u) * span * (hi - mode));
    }
    default:
      return lo + u * (hi - lo);
  }
}

function shuffle(n: number, rng: () => number): number[] {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function percentile(sorted: Float64Array, p: number): number {
  const n = sorted.length;
  if (!n) return NaN;
  const pos = (p / 100) * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Monte Carlo sensitivity analysis: runs the program with sampled constants and summarizes the outputs. */
export function runSensitivity(program: Program, cfg: SensitivityConfig): SensitivityResult {
  const runs = Math.max(1, Math.floor(cfg.runs));
  const rng = createRng(cfg.seed ?? 1234);
  const pcts = cfg.percentiles ?? [5, 25, 50, 75, 95];
  const keys = cfg.outputs.map((k) => program.resolveKey(k) ?? k);

  // pre-generate uniform numbers (Latin hypercube or plain random)
  const U: number[][] = cfg.params.map(() => new Array(runs));
  cfg.params.forEach((_, j) => {
    if (cfg.sampling === 'latin') {
      const perm = shuffle(runs, rng);
      for (let i = 0; i < runs; i++) U[j][i] = (perm[i] + rng()) / runs;
    } else {
      for (let i = 0; i < runs; i++) U[j][i] = rng();
    }
  });

  const samples: Record<string, number>[] = [];
  const collected: Record<string, Float64Array[]> = Object.fromEntries(keys.map((k) => [k, []]));
  let time: Float64Array | null = null;
  let failed = 0;

  for (let i = 0; i < runs; i++) {
    const sample: Record<string, number> = {};
    cfg.params.forEach((p, j) => {
      sample[p.key] = sampleParam(p, Math.min(1 - 1e-12, Math.max(1e-12, U[j][i])));
    });
    samples.push(sample);
    const res = program.run({ overrides: { ...(cfg.baseOverrides ?? {}), ...sample }, settings: cfg.settings, seed: (cfg.seed ?? 1234) + i + 1 });
    if (res.error || (time && res.time.length !== time.length)) {
      failed++;
    } else {
      time ??= res.time;
      for (const k of keys) {
        const s = res.series[k];
        if (s) collected[k].push(s);
      }
    }
    cfg.onProgress?.(i + 1, runs);
  }

  const T = time?.length ?? 0;
  const outputs: Record<string, SensitivityBand> = {};
  for (const k of keys) {
    const list = collected[k];
    const band: SensitivityBand = {
      min: new Float64Array(T),
      max: new Float64Array(T),
      mean: new Float64Array(T),
      percentiles: Object.fromEntries(pcts.map((p) => [String(p), new Float64Array(T)])),
    };
    const col = new Float64Array(list.length);
    for (let t = 0; t < T; t++) {
      let sum = 0;
      for (let r = 0; r < list.length; r++) {
        col[r] = list[r][t];
        sum += col[r];
      }
      col.sort();
      band.min[t] = col[0];
      band.max[t] = col[col.length - 1];
      band.mean[t] = sum / Math.max(1, list.length);
      for (const p of pcts) band.percentiles[String(p)][t] = percentile(col, p);
    }
    outputs[k] = band;
  }

  const result: SensitivityResult = { time: time ?? new Float64Array(0), outputs, runs, failed, samples };
  if (cfg.keepRuns) result.series = collected;
  return result;
}
