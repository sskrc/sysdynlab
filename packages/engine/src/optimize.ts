import type { SimSettings } from '@sysdynlab/model';
import { normalizeKey } from './compiler/program';
import type { Program, SimResult } from './compiler/types';

export interface OptimizeParam {
  key: string;
  min: number;
  max: number;
  initial?: number;
}

export type Objective =
  | {
      type: 'maximize' | 'minimize';
      /** output key */
      key: string;
      /** how to reduce the series to one number (default 'final') */
      at?: 'final' | 'sum' | 'mean' | 'max' | 'min';
    }
  | {
      /** minimize the sum of squared errors between the output and data */
      type: 'calibrate';
      key: string;
      /** (time, value) observations */
      data: [number, number][];
    };

export interface OptimizeConfig {
  params: OptimizeParam[];
  objective: Objective;
  /** default 100 * number of params (min 200) */
  maxIterations?: number;
  /** stop when the simplex values differ by less than this (relative), default 1e-8 */
  tolerance?: number;
  settings?: Partial<SimSettings>;
  baseOverrides?: Record<string, number>;
  onProgress?: (iteration: number, best: number) => void;
}

export interface OptimizeResult {
  /** best parameter values */
  best: Record<string, number>;
  /** objective value at the best point (the payoff for maximize, the error for calibrate) */
  value: number;
  iterations: number;
  evaluations: number;
  converged: boolean;
  /** best value after each iteration */
  history: number[];
}

/** Interpolates a saved series at time t. */
function valueAt(res: SimResult, key: string, t: number): number {
  const time = res.time;
  const s = res.series[key];
  if (!s || !time.length) return NaN;
  if (t <= time[0]) return s[0];
  if (t >= time[time.length - 1]) return s[s.length - 1];
  let lo = 0;
  let hi = time.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (time[mid] <= t) lo = mid;
    else hi = mid;
  }
  const f = (t - time[lo]) / (time[hi] - time[lo]);
  return s[lo] + f * (s[hi] - s[lo]);
}

/** Returns a value to MINIMIZE. */
function score(program: Program, objective: Objective, res: SimResult): number {
  if (res.error) return Infinity;
  const key = program.resolveKey(objective.key) ?? objective.key;
  const s = res.series[key];
  if (!s || !s.length) return Infinity;
  if (objective.type === 'calibrate') {
    let sse = 0;
    for (const [t, v] of objective.data) {
      const d = valueAt(res, key, t) - v;
      sse += d * d;
    }
    return sse;
  }
  let x: number;
  switch (objective.at ?? 'final') {
    case 'sum':
      x = s.reduce((a, b) => a + b, 0);
      break;
    case 'mean':
      x = s.reduce((a, b) => a + b, 0) / s.length;
      break;
    case 'max':
      x = Math.max(...s);
      break;
    case 'min':
      x = Math.min(...s);
      break;
    default:
      x = s[s.length - 1];
  }
  if (!Number.isFinite(x)) return Infinity;
  return objective.type === 'maximize' ? -x : x;
}

/**
 * Nelder–Mead optimization of constants within bounds (bounded through a
 * sine transform). Used for policy optimization and model calibration.
 */
export function optimize(program: Program, cfg: OptimizeConfig): OptimizeResult {
  const n = cfg.params.length;
  const maxIt = cfg.maxIterations ?? Math.max(200, 100 * n);
  const tol = cfg.tolerance ?? 1e-8;
  const defaults = new Map(program.constants.map((c) => [normalizeKey(c.key), c.value]));

  const toX = (z: number[]) =>
    cfg.params.map((p, i) => p.min + ((p.max - p.min) * (Math.sin(z[i]) + 1)) / 2);
  const toZ = (x: number, p: OptimizeParam) => {
    const span = p.max - p.min;
    const u = span > 0 ? Math.min(1, Math.max(-1, (2 * (x - p.min)) / span - 1)) : 0;
    return Math.asin(u);
  };

  let evaluations = 0;
  const f = (z: number[]): number => {
    evaluations++;
    const xs = toX(z);
    const overrides: Record<string, number> = { ...(cfg.baseOverrides ?? {}) };
    cfg.params.forEach((p, i) => (overrides[p.key] = xs[i]));
    return score(program, cfg.objective, program.run({ overrides, settings: cfg.settings }));
  };

  if (n === 0) {
    const v = f([]);
    return { best: {}, value: cfg.objective.type === 'maximize' ? -v : v, iterations: 0, evaluations, converged: true, history: [] };
  }

  const z0 = cfg.params.map((p) => {
    const init = p.initial ?? defaults.get(normalizeKey(p.key)) ?? (p.min + p.max) / 2;
    return toZ(init, p);
  });
  // simplex
  const simplex: { z: number[]; v: number }[] = [{ z: z0, v: f(z0) }];
  for (let i = 0; i < n; i++) {
    const z = [...z0];
    z[i] = z[i] + (Math.abs(z[i]) > 1.2 ? -0.35 : 0.35);
    simplex.push({ z, v: f(z) });
  }

  const history: number[] = [];
  let it = 0;
  let converged = false;
  for (; it < maxIt; it++) {
    simplex.sort((a, b) => a.v - b.v);
    history.push(simplex[0].v);
    cfg.onProgress?.(it, cfg.objective.type === 'maximize' ? -simplex[0].v : simplex[0].v);
    const best = simplex[0].v;
    const worst = simplex[n].v;
    if (Number.isFinite(best) && Math.abs(worst - best) <= tol * (Math.abs(best) + tol)) {
      converged = true;
      break;
    }
    const centroid = new Array(n).fill(0);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) centroid[j] += simplex[i].z[j] / n;
    const along = (t: number) => centroid.map((c, j) => c + t * (simplex[n].z[j] - c));
    const zr = along(-1);
    const vr = f(zr);
    if (vr < simplex[0].v) {
      const ze = along(-2);
      const ve = f(ze);
      simplex[n] = ve < vr ? { z: ze, v: ve } : { z: zr, v: vr };
    } else if (vr < simplex[n - 1].v) {
      simplex[n] = { z: zr, v: vr };
    } else {
      const outside = vr < simplex[n].v;
      const zc = along(outside ? -0.5 : 0.5);
      const vc = f(zc);
      if (vc < (outside ? vr : simplex[n].v)) {
        simplex[n] = { z: zc, v: vc };
      } else {
        for (let i = 1; i <= n; i++) {
          const z = simplex[i].z.map((x, j) => simplex[0].z[j] + 0.5 * (x - simplex[0].z[j]));
          simplex[i] = { z, v: f(z) };
        }
      }
    }
  }
  simplex.sort((a, b) => a.v - b.v);
  const xs = toX(simplex[0].z);
  const best: Record<string, number> = {};
  cfg.params.forEach((p, i) => (best[p.key] = xs[i]));
  const v = simplex[0].v;
  return {
    best,
    value: cfg.objective.type === 'maximize' ? -v : v,
    iterations: it,
    evaluations,
    converged,
    history: cfg.objective.type === 'maximize' ? history.map((h) => -h) : history,
  };
}
