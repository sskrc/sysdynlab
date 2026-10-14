import { describe, expect, it } from 'vitest';
import { errorsOf, model, program, run } from './helpers';

const region = { name: 'Region', elements: ['North', 'South', 'East'] };

describe('subscripts', () => {
  it('expands arrays and sums', () => {
    const m = model(
      [
        { name: 'Population', kind: 'stock', subscripts: ['Region'], equation: 'births[Region]', initial: 'initial pop[Region]' },
        { name: 'births', subscripts: ['Region'], equation: 'Population[Region] * rate' },
        { name: 'initial pop', subscripts: ['Region'], equation: '100, 200, 300' },
        { name: 'rate', equation: '0.1' },
        { name: 'total', equation: 'SUM(Population[Region!])' },
        { name: 'biggest', equation: 'VMAX(Population[Region!])' },
        { name: 'smallest', equation: 'VMIN(initial pop[Region!])' },
        { name: 'prod', equation: 'PROD(initial pop[Region!]) / 1e6' },
        { name: 'n', equation: 'ELMCOUNT(Region)' },
        { name: 'north share', equation: 'Population[North] / total' },
      ],
      { finalTime: 2 },
      [region],
    );
    const p = program(m);
    expect(p.outputs.filter((o) => o.name === 'Population').map((o) => o.key)).toEqual([
      'Population[North]',
      'Population[South]',
      'Population[East]',
    ]);
    const r = p.run();
    expect(r.series['Population[South]'][1]).toBeCloseTo(220, 12);
    expect(r.series.total[0]).toBe(600);
    expect(r.series.biggest[0]).toBe(300);
    expect(r.series.smallest[0]).toBe(100);
    expect(r.series.prod[0]).toBe(6);
    expect(r.series.n[0]).toBe(3);
    expect(r.series['north share'][2]).toBeCloseTo(1 / 6, 12);
    // constant list gives per-element constants (overridable individually or as a whole)
    expect(p.constants.map((c) => c.key)).toEqual(['initial pop[North]', 'initial pop[South]', 'initial pop[East]', 'n', 'rate']);
    expect(p.run({ overrides: { 'initial pop[south]': 0 } }).series.total[0]).toBe(400);
    expect(p.run({ overrides: { 'Initial Pop': 1 } }).series.total[0]).toBe(3);
  });

  it('supports element-specific equations', () => {
    const m = model(
      [
        { name: 'x', subscripts: ['North'], equation: '1', elementEquations: [{ subscripts: ['South'], equation: '2' }, { subscripts: ['East'], equation: 'x[North] + x[South]' }] },
        { name: 'y', subscripts: ['Region'], equation: 'x[Region] * 10' },
      ],
      {},
      [region],
    );
    const r = run(m);
    expect([r.series['y[North]'][0], r.series['y[South]'][0], r.series['y[East]'][0]]).toEqual([10, 20, 30]);
  });

  it('supports two-dimensional arrays and partial sums', () => {
    const m = model(
      [
        { name: 'm', subscripts: ['Region', 'Age'], equation: '1, 2; 3, 4; 5, 6;' },
        { name: 'by region', subscripts: ['Region'], equation: 'SUM(m[Region, Age!])' },
        { name: 'by age', subscripts: ['Age'], equation: 'SUM(m[Region!, Age])' },
        { name: 'all', equation: 'SUM(m[Region!, Age!])' },
        { name: 'scaled', subscripts: ['Age', 'Region'], equation: 'm[Region, Age] * 2' },
      ],
      {},
      [region, { name: 'Age', elements: ['young', 'old'] }],
    );
    const r = run(m);
    expect([r.series['by region[North]'][0], r.series['by region[South]'][0], r.series['by region[East]'][0]]).toEqual([3, 7, 11]);
    expect([r.series['by age[young]'][0], r.series['by age[old]'][0]]).toEqual([9, 12]);
    expect(r.series.all[0]).toBe(21);
    expect(r.series['scaled[old,East]'][0]).toBe(12);
  });

  it('supports subranges, numeric ranges and mappings', () => {
    const m = model(
      [
        { name: 'a', subscripts: ['dimA'], equation: '1, 2, 3' },
        { name: 'b', subscripts: ['dimB'], equation: 'a[dimA] * 10' },
        { name: 'c', subscripts: ['sub'], equation: '7' },
        { name: 'd', subscripts: ['all'], equation: 'Time' },
        { name: 'e', subscripts: ['sub'], equation: 'd[all] + 1' },
        { name: 'r', subscripts: ['dimR'], equation: 'Time' },
      ],
      { finalTime: 1 },
      [
        { name: 'dimA', elements: ['a1', 'a2', 'a3'], mappings: [{ to: 'dimB' }] },
        { name: 'dimB', elements: ['b1', 'b2', 'b3'] },
        { name: 'all', elements: ['sub', 'z'] },
        { name: 'sub', elements: ['x', 'y'] },
        { name: 'dimR', elements: ['(r1-r3)'] },
      ],
    );
    const p = program(m);
    const r = p.run();
    expect(r.series['b[b3]'][0]).toBe(30);
    expect(Object.keys(r.series).filter((k) => k.startsWith('c['))).toEqual(['c[x]', 'c[y]']);
    expect(Object.keys(r.series).filter((k) => k.startsWith('d['))).toEqual(['d[x]', 'd[y]', 'd[z]']);
    expect(r.series['e[y]'][1]).toBe(2);
    expect(Object.keys(r.series).filter((k) => k.startsWith('r['))).toEqual(['r[r1]', 'r[r2]', 'r[r3]']);
  });

  it('supports subscripted lookups and delays per element', () => {
    const m = model(
      [
        { name: 'tbl', kind: 'lookup', subscripts: ['North'], lookup: { points: [[0, 0], [10, 10]] }, elementEquations: [{ subscripts: ['South'], equation: '', lookup: { points: [[0, 0], [10, 20]] } }, { subscripts: ['East'], equation: '', lookup: { points: [[0, 0], [10, 30]] } }] },
        { name: 'v', subscripts: ['Region'], equation: 'tbl[Region](5)' },
        { name: 'sm', subscripts: ['Region'], equation: 'SMOOTH(v[Region], 2)' },
      ],
      {},
      [region],
    );
    const r = run(m);
    expect([r.series['v[North]'][0], r.series['v[South]'][0], r.series['v[East]'][0]]).toEqual([5, 10, 15]);
    expect(r.series['sm[East]'][5]).toBe(15);
  });

  it('reports subscript errors', () => {
    const codes = (vars: Parameters<typeof model>[0]) => errorsOf(model(vars, {}, [region])).map((d) => d.code);
    expect(codes([{ name: 'x', subscripts: ['Nowhere'], equation: '1' }])).toEqual(['sub.unknownSubscript']);
    expect(codes([{ name: 'x', subscripts: ['Region'], equation: '1' }, { name: 'y', equation: 'x' }])).toEqual(['sub.missing']);
    expect(codes([{ name: 'x', subscripts: ['Region'], equation: '1' }, { name: 'y', equation: 'x[Region, Region]' }])).toEqual(['sub.count']);
    expect(codes([{ name: 'x', subscripts: ['Region'], equation: '1, 2' }])).toEqual(['sub.listLength']);
    expect(codes([{ name: 'x', subscripts: ['North'], equation: '1' }, { name: 'y', subscripts: ['Region'], equation: 'x[Region]' }])).toContain('sub.undefinedElement');
    const twoDims = (vars: Parameters<typeof model>[0]) => errorsOf(model(vars, {}, [region, { name: 'Age', elements: ['young', 'old'] }])).map((d) => d.code);
    expect(twoDims([{ name: 'x', subscripts: ['Region'], equation: '1' }, { name: 'y', equation: 'x[young]' }])).toEqual(['sub.mismatch']);
    expect(twoDims([{ name: 'x', subscripts: ['Region'], equation: '1' }, { name: 'y', subscripts: ['Age'], equation: 'x[Region]' }])).toEqual(['sub.mismatch']);
    expect(codes([{ name: 'x', subscripts: ['Region'], equation: '1' }, { name: 'y', equation: 'x[Region!]' }])).toEqual(['sub.bangOutsideReducer']);
    expect(codes([{ name: 'x', subscripts: ['North'], equation: '1', elementEquations: [{ subscripts: ['South'], equation: '2' }] }, { name: 'y', subscripts: ['Region'], equation: 'x[Region]' }])).toContain('sub.undefinedElement');
  });
});
