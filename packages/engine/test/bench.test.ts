import { describe, expect, it } from 'vitest';
import { createEmptyModel, type Variable } from '@webvensim/model';
import { compile } from '../src';

describe('performance', () => {
  it('compiles and runs a 1000-variable model quickly', () => {
    const m = createEmptyModel();
    const n = 250;
    const add = (v: Variable) => (m.variables[v.id] = v);
    for (let i = 0; i < n; i++) {
      add({ id: `s${i}`, name: `stock ${i}`, kind: 'stock', equation: `inflow ${i} - outflow ${i}`, initial: '100' });
      add({ id: `i${i}`, name: `inflow ${i}`, kind: 'flow', equation: `stock ${(i + n - 1) % n} * rate ${i} + SMOOTH(stock ${(i + 1) % n}, 3) * 0.001` });
      add({ id: `o${i}`, name: `outflow ${i}`, kind: 'flow', equation: `stock ${i} * rate ${i}` });
      add({ id: `r${i}`, name: `rate ${i}`, kind: 'aux', equation: `0.01 + 0.001 * ${i % 7}` });
    }
    m.settings = { ...m.settings, initialTime: 0, finalTime: 1000, timeStep: 1, saveStep: 1, method: 'euler' };
    const t0 = performance.now();
    const r = compile(m, { units: false });
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const res = r.program!.run();
    const elapsed = performance.now() - t0;
    expect(res.error).toBeUndefined();
    expect(res.time.length).toBe(1001);
    expect(Object.keys(res.series).length).toBe(4 * n);
    console.log(`1000 variables, 1000 steps: ${elapsed.toFixed(1)} ms`);
    expect(elapsed).toBeLessThan(1000);
    // a second run of the compiled program is much faster
    const t1 = performance.now();
    r.program!.run({ settings: { method: 'rk4' } });
    console.log(`RK4 re-run: ${(performance.now() - t1).toFixed(1)} ms`);
  });
});
