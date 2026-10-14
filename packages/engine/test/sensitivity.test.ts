import { describe, expect, it } from 'vitest';
import { optimize, runSensitivity, sampleParam } from '../src';
import { model, program } from './helpers';

const growth = () =>
  program(
    model(
      [
        { name: 'Population', kind: 'stock', equation: 'births', initial: '100' },
        { name: 'births', kind: 'flow', equation: 'Population * birth rate' },
        { name: 'birth rate', equation: '0.05', range: { min: 0, max: 0.1 } },
      ],
      { finalTime: 10, timeStep: 0.25 },
    ),
  );

describe('sensitivity', () => {
  it('produces ordered percentile bands', () => {
    const res = runSensitivity(growth(), {
      runs: 200,
      seed: 7,
      sampling: 'latin',
      params: [{ key: 'birth rate', distribution: 'uniform', min: 0, max: 0.1 }],
      outputs: ['population'],
    });
    expect(res.failed).toBe(0);
    expect(res.samples.length).toBe(200);
    const b = res.outputs.Population;
    const last = res.time.length - 1;
    expect(b.min[0]).toBe(100);
    expect(b.max[0]).toBe(100);
    expect(b.min[last]).toBeLessThan(b.percentiles['5'][last]);
    expect(b.percentiles['5'][last]).toBeLessThan(b.percentiles['50'][last]);
    expect(b.percentiles['50'][last]).toBeLessThan(b.percentiles['95'][last]);
    expect(b.percentiles['95'][last]).toBeLessThan(b.max[last]);
    // median of uniform(0, 0.1) is 0.05 -> about 100 * 1.0125^40
    expect(b.percentiles['50'][last]).toBeCloseTo(100 * Math.pow(1.0125, 40), -1);
  });
  it('samples distributions within bounds', () => {
    for (const distribution of ['uniform', 'normal', 'triangular', 'lognormal'] as const) {
      for (let u = 0.001; u < 1; u += 0.05) {
        const x = sampleParam({ key: 'x', distribution, min: 1, max: 3, mean: distribution === 'lognormal' ? 0.6 : 2, sd: 0.5, mode: 1.5 }, u);
        expect(x).toBeGreaterThanOrEqual(1);
        expect(x).toBeLessThanOrEqual(3);
      }
    }
    expect(sampleParam({ key: 'x', distribution: 'normal', min: 0, max: 10, mean: 5, sd: 1 }, 0.5)).toBeCloseTo(5, 6);
  });
});

describe('optimize', () => {
  it('calibrates a parameter to data', () => {
    const p = growth();
    const truth = p.run({ overrides: { 'birth rate': 0.073 } });
    const data: [number, number][] = Array.from(truth.time).map((t, i) => [t, truth.series.Population[i]]);
    const res = optimize(p, {
      params: [{ key: 'birth rate', min: 0, max: 0.2 }],
      objective: { type: 'calibrate', key: 'Population', data },
    });
    expect(res.best['birth rate']).toBeCloseTo(0.073, 4);
    expect(res.value).toBeLessThan(1e-3);
  });
  it('maximizes within bounds', () => {
    const res = optimize(growth(), {
      params: [{ key: 'birth rate', min: 0, max: 0.08 }],
      objective: { type: 'maximize', key: 'Population' },
    });
    expect(res.best['birth rate']).toBeCloseTo(0.08, 3);
    expect(res.value).toBeGreaterThan(200);
  });
});
