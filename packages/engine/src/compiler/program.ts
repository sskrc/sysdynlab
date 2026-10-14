import { canonicalName, type SimSettings } from '@webvensim/model';
import { extensionImpls } from '../functions/registry';
import { createRng, RT, type RunContext } from '../runtime';
import type { Compiler } from './compile';
import type { ConstantInfo, OutputInfo, Program, RunOptions, SimResult, Slot } from './types';

interface GeneratedFns {
  consts(v: Float64Array, P: Float64Array): void;
  init(v: Float64Array, t: number, C: RunContext): void;
  aux(v: Float64Array, t: number, C: RunContext): void;
  rates(v: Float64Array, d: Float64Array, t: number, C: RunContext): void;
  capture(v: Float64Array, p: Float64Array, t: number, C: RunContext): void;
  apply(v: Float64Array, p: Float64Array): void;
  clamp(v: Float64Array): void;
}

/** Normalizes "Pop[ North , a ]" -> "pop[north,a]" for key lookups. */
export function normalizeKey(key: string): string {
  const i = key.indexOf('[');
  if (i < 0) return canonicalName(key);
  const name = canonicalName(key.slice(0, i));
  const inner = key.slice(i + 1, key.lastIndexOf(']') > i ? key.lastIndexOf(']') : undefined);
  return `${name}[${inner.split(',').map((s) => canonicalName(s)).join(',')}]`;
}

export function buildProgram(c: Compiler, ordering: { initOrder: number[]; stepOrder: number[] }): Program {
  const slots = c.slots;
  const stocks = slots.filter((s) => s.kind === 'stock');
  const states = slots.filter((s) => s.kind === 'state' && s.update !== undefined);
  const consts = slots.filter((s) => s.isConst);
  const constIndex = new Map<number, number>(consts.map((s, k) => [s.index, k]));

  const lines: string[] = ['"use strict";'];
  // Large functions are split into chunks: V8 does not optimize very large functions.
  const CHUNK = 120;
  const fn = (name: string, params: string, body: string[]) => {
    if (body.length <= CHUNK) {
      lines.push(`function ${name}(${params}) {`);
      for (const b of body) lines.push('  ' + b);
      lines.push('}');
      return;
    }
    const parts: string[] = [];
    for (let i = 0, k = 0; i < body.length; i += CHUNK, k++) {
      const part = `${name}_${k}`;
      parts.push(part);
      lines.push(`function ${part}(${params}) {`);
      for (const b of body.slice(i, i + CHUNK)) lines.push('  ' + b);
      lines.push('}');
    }
    lines.push(`function ${name}(${params}) {`);
    for (const part of parts) lines.push(`  ${part}(${params});`);
    lines.push('}');
  };
  fn('consts', 'v, P', consts.map((s, k) => `v[${s.index}] = P[${k}];`));
  fn(
    'init',
    'v, t, C',
    ordering.initOrder.flatMap((i) => {
      const s = slots[i];
      const code = s.kind === 'aux' ? (s.initCode ?? s.code) : (s.initCode ?? 'NaN');
      const out = s.initPre ? [s.initPre] : [];
      out.push(`v[${i}] = ${code};`);
      if (s.initExtra) out.push(s.initExtra);
      return out;
    }),
  );
  fn('aux', 'v, t, C', ordering.stepOrder.map((i) => `v[${i}] = ${slots[i].code};`));
  fn('rates', 'v, d, t, C', stocks.map((s, k) => `d[${k}] = ${s.code};`));
  fn('capture', 'v, p, t, C', states.map((s, k) => `p[${k}] = ${s.update};`));
  fn('apply', 'v, p', states.map((s, k) => `v[${s.index}] = p[${k}];`));
  fn('clamp', 'v', stocks.filter((s) => s.nonNegative).map((s) => `if (v[${s.index}] < 0) v[${s.index}] = 0;`));
  lines.push('return { consts, init, aux, rates, capture, apply, clamp };');
  const source = lines.join('\n');

  const ext = extensionImpls();
  const factory = new Function('RT', 'T', 'X', source) as (rt: typeof RT, t: unknown, x: unknown) => GeneratedFns;
  const fns = factory(RT, c.tables, ext);

  // default constant values
  const defaults = new Float64Array(consts.length);
  consts.forEach((s, k) => {
      const f = new Function('RT', 'T', 'X', `"use strict"; return (${s.code});`) as (rt: typeof RT, t: unknown, x: unknown) => number;
    defaults[k] = f(RT, c.tables, ext);
  });

  // outputs
  const outputs: OutputInfo[] = [];
  const outSlots: number[] = [];
  const outputKeys = new Map<string, string>();
  for (const vi of c.varList) {
    if (vi.isTable) continue;
    for (let t = 0; t < vi.size; t++) {
      const si = vi.slots[t];
      if (si < 0) continue;
      const subs = c.tupleElements(vi, t);
      const key = subs.length ? `${vi.v.name}[${subs.join(',')}]` : vi.v.name;
      outputs.push({ key, varId: vi.v.id, name: vi.v.name, subscripts: subs, kind: vi.v.kind, units: vi.v.units });
      outSlots.push(si);
      outputKeys.set(normalizeKey(key), key);
    }
  }

  // constants (overridable)
  const constants: ConstantInfo[] = [];
  const overrideMap = new Map<string, number[]>();
  const addKey = (k: string, idx: number) => {
    const list = overrideMap.get(k) ?? [];
    list.push(idx);
    overrideMap.set(k, list);
  };
  consts.forEach((s: Slot, k) => {
    const vi = s.vi!;
    const subs = c.tupleElements(vi, s.tuple);
    const key = subs.length ? `${vi.v.name}[${subs.join(',')}]` : vi.v.name;
    constants.push({ key, name: vi.v.name, varId: vi.v.id, subscripts: subs, value: defaults[k], range: vi.v.range, units: vi.v.units });
    addKey(normalizeKey(key), k);
    if (subs.length) addKey(vi.canonical, k);
  });

  const outIdx = Int32Array.from(outSlots);
  const stockIdx = Int32Array.from(stocks.map((s) => s.index));
  const N = slots.length;
  const nStock = stocks.length;
  const nState = states.length;
  const baseSettings: SimSettings = { ...c.settings };

  const resolveKey = (name: string): string | undefined => outputKeys.get(normalizeKey(name));

  const run = (opts: RunOptions = {}): SimResult => {
    const s: SimSettings = { ...baseSettings, ...(opts.settings ?? {}) };
    const dt = s.timeStep;
    const t0 = s.initialTime;
    const save = s.saveStep && s.saveStep > 0 ? s.saveStep : dt;
    const empty = (code: string, message: string): SimResult => ({
      time: new Float64Array(0),
      series: Object.fromEntries(outputs.map((o) => [o.key, new Float64Array(0)])),
      error: { code, message },
    });
    if (!(dt > 0) || !Number.isFinite(dt)) return empty('sim.settings', 'TIME STEP must be positive');
    if (!(s.finalTime >= t0)) return empty('sim.settings', 'FINAL TIME must not be earlier than INITIAL TIME');
    const steps = Math.max(0, Math.floor((s.finalTime - t0) / dt + 1e-9));
    if (steps > 5e7) return empty('sim.settings', 'Too many time steps');
    const saveEvery = Math.max(1, Math.round(save / dt));
    const nSave = Math.floor(steps / saveEvery) + 1;

    const P = Float64Array.from(defaults);
    const unknown: string[] = [];
    for (const [k, value] of Object.entries(opts.overrides ?? {})) {
      const idx = overrideMap.get(normalizeKey(k));
      if (!idx) {
        unknown.push(k);
        continue;
      }
      for (const i of idx) P[i] = value;
    }

    const C: RunContext = { t0, t1: s.finalTime, dt, save, rng: createRng(opts.seed ?? 1), df: [], dord: [] };
    const v = new Float64Array(N);
    const time = new Float64Array(nSave);
    const nOut = outIdx.length;
    // row-major buffer: one row of all outputs per saved time
    const buf = new Float64Array(nSave * nOut);
    const pend = new Float64Array(nState);
    const m = method(s);
    const k1 = new Float64Array(nStock);
    const k2 = m === 'euler' ? k1 : new Float64Array(nStock);
    const k3 = m === 'rk4' ? new Float64Array(nStock) : k1;
    const k4 = m === 'rk4' ? new Float64Array(nStock) : k1;
    const y0 = m === 'euler' ? k1 : new Float64Array(nStock);

    let error: SimResult['error'];
    let saved = 0;
    try {
      fns.consts(v, P);
      fns.init(v, t0, C);
      fns.aux(v, t0, C);
      for (let step = 0; ; step++) {
        const t = t0 + step * dt;
        if (step > 0) fns.aux(v, t, C);
        if (step % saveEvery === 0) {
          time[saved] = t;
          const base = saved * nOut;
          const acc = record(v, outIdx, buf, base);
          saved++;
          if (acc !== acc || acc === Infinity || acc === -Infinity) {
            error = findNonFinite(buf, base, nOut, outputs, t);
            if (error) break;
          }
        }
        if (step >= steps) break;
        if (nState) fns.capture(v, pend, t, C);
        if (m === 'euler') {
          fns.rates(v, k1, t, C);
          axpy(v, stockIdx, v, stockIdx, dt, k1);
        } else if (m === 'rk2') {
          gather(v, stockIdx, y0);
          fns.rates(v, k1, t, C);
          scatter(v, stockIdx, y0, dt, k1);
          fns.aux(v, t + dt, C);
          fns.rates(v, k2, t + dt, C);
          combine2(v, stockIdx, y0, dt, k1, k2);
        } else {
          const h = dt / 2;
          gather(v, stockIdx, y0);
          fns.rates(v, k1, t, C);
          scatter(v, stockIdx, y0, h, k1);
          fns.aux(v, t + h, C);
          fns.rates(v, k2, t + h, C);
          scatter(v, stockIdx, y0, h, k2);
          fns.aux(v, t + h, C);
          fns.rates(v, k3, t + h, C);
          scatter(v, stockIdx, y0, dt, k3);
          fns.aux(v, t + dt, C);
          fns.rates(v, k4, t + dt, C);
          combine4(v, stockIdx, y0, dt, k1, k2, k3, k4);
        }
        fns.clamp(v);
        if (nState) fns.apply(v, pend);
      }
    } catch (e) {
      error = { code: 'sim.exception', message: String((e as Error).message ?? e) };
    }

    const series = transpose(buf, saved, nOut);

    const out: Record<string, Float64Array> = {};
    outputs.forEach((o, i) => {
      out[o.key] = series[i];
    });
    const result: SimResult = { time: saved < nSave ? time.slice(0, saved) : time, series: out };
    if (error) result.error = error;
    if (unknown.length) result.unknownOverrides = unknown;
    return result;
  };

  return {
    outputs,
    constants,
    settings: baseSettings,
    run,
    resolveKey,
    stats: { slots: N, stocks: nStock, states: nState, constants: consts.length },
    source,
  };
}

/* Small monomorphic helpers: they are optimized by the JIT quickly, unlike one big closure. */

function record(v: Float64Array, idx: Int32Array, buf: Float64Array, base: number): number {
  let acc = 0;
  for (let o = 0; o < idx.length; o++) {
    const x = v[idx[o]];
    buf[base + o] = x;
    acc += x;
  }
  return acc;
}

function findNonFinite(buf: Float64Array, base: number, n: number, outputs: OutputInfo[], t: number): SimResult['error'] {
  for (let o = 0; o < n; o++) {
    const x = buf[base + o];
    if (!Number.isFinite(x)) {
      const nan = Number.isNaN(x);
      return {
        code: nan ? 'sim.nan' : 'sim.infinite',
        message: `${outputs[o].key} became ${nan ? 'NaN (not a number)' : 'infinite'} at time ${t}`,
        time: t,
        varName: outputs[o].key,
      };
    }
  }
  return undefined;
}

/** v[idx] += h * k */
function axpy(v: Float64Array, idx: Int32Array, _v: Float64Array, _i: Int32Array, h: number, k: Float64Array): void {
  for (let i = 0; i < idx.length; i++) v[idx[i]] += h * k[i];
}

function gather(v: Float64Array, idx: Int32Array, y0: Float64Array): void {
  for (let i = 0; i < idx.length; i++) y0[i] = v[idx[i]];
}

/** v[idx] = y0 + h * k */
function scatter(v: Float64Array, idx: Int32Array, y0: Float64Array, h: number, k: Float64Array): void {
  for (let i = 0; i < idx.length; i++) v[idx[i]] = y0[i] + h * k[i];
}

function combine2(v: Float64Array, idx: Int32Array, y0: Float64Array, dt: number, k1: Float64Array, k2: Float64Array): void {
  const h = dt / 2;
  for (let i = 0; i < idx.length; i++) v[idx[i]] = y0[i] + h * (k1[i] + k2[i]);
}

function combine4(
  v: Float64Array,
  idx: Int32Array,
  y0: Float64Array,
  dt: number,
  k1: Float64Array,
  k2: Float64Array,
  k3: Float64Array,
  k4: Float64Array,
): void {
  const h = dt / 6;
  for (let i = 0; i < idx.length; i++) v[idx[i]] = y0[i] + h * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
}

function transpose(buf: Float64Array, saved: number, nOut: number): Float64Array[] {
  const out: Float64Array[] = new Array(nOut);
  for (let o = 0; o < nOut; o++) {
    const s = new Float64Array(saved);
    for (let k = 0, p = o; k < saved; k++, p += nOut) s[k] = buf[p];
    out[o] = s;
  }
  return out;
}

function method(s: SimSettings): 'euler' | 'rk2' | 'rk4' {
  return s.method === 'rk4' || s.method === 'rk2' ? s.method : 'euler';
}
