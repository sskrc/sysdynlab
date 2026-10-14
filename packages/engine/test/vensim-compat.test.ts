/**
 * Regression tests for Vensim semantics found by comparing against
 * reference output of the SDXorg test-models suite.
 */
import { describe, expect, it } from 'vitest';
import { errorsOf, model, run } from './helpers';

describe('Vensim compatibility', () => {
  it('^ is right-associative and binds tighter than unary minus', () => {
    const r = run(model([
      { name: 'a', equation: '4^3^2' },
      { name: 'b', equation: '2^-2^-3' },
      { name: 'c', equation: '-Time^2' },
    ], { finalTime: 2 }));
    expect(r.series.a[0]).toBe(262144);
    expect(r.series.b[0]).toBeCloseTo(0.917004, 6);
    expect(r.series.c[2]).toBe(-4);
  });

  it('MODULO keeps the sign of the dividend', () => {
    expect(run(model([{ name: 'm', equation: 'MODULO(-1, 3) * 10 + MODULO(7, 3)' }])).series.m[0]).toBe(-9);
  });

  it('DELAY N reduces its order when order * TIME STEP > delay time; DELAY3 does not', () => {
    const vensim = [6, 6, 1.52, -0.272, -0.8096, -0.95296, -0.9888, -0.997402, -0.999409];
    const r = run(
      model(
        [
          { name: 'input', equation: '-1 + STEP(5, 5)' },
          { name: 'o3', equation: 'DELAY N(input, 1.25, 6, 3)' },
          { name: 'o2', equation: 'DELAY N(input, 1.25, 6, 2)' },
          { name: 'order', equation: '2 + STEP(1, 10)' },
          { name: 'ov', equation: 'DELAY N(input, 1.25, 6, order)' },
        ],
        { timeStep: 0.5, saveStep: 0.5, finalTime: 4 },
      ),
    );
    vensim.forEach((v, i) => expect(r.series.o3[i]).toBeCloseTo(v, 5));
    expect(Array.from(r.series.o2)).toEqual(Array.from(r.series.o3));
    expect(Array.from(r.series.ov)).toEqual(Array.from(r.series.o2));
    const d3 = run(model([{ name: 'x', equation: 'SMOOTH N(DELAY3(Time, 2), 29, 1, 2)' }], { finalTime: 6 }));
    expect(d3.series.x[5]).toBeCloseTo(0.958665, 6);
  });

  it('subscript ranges and elements used as values give their position in the family', () => {
    const r = run(
      model(
        [
          { name: 'pos', subscripts: ['sub'], equation: 'sub' },
          { name: 'eq', subscripts: ['d1', 'd3'], equation: 'IF THEN ELSE(d1 = d3, 1, 0)' },
          { name: 'is b', subscripts: ['d1'], equation: 'IF THEN ELSE(d1 = B, 1, 0)' },
        ],
        { finalTime: 0 },
        [
          { name: 'd1', elements: ['A', 'B', 'C'] },
          { name: 'd3', elements: ['A', 'C', 'B'] },
          { name: 'sub', elements: ['B', 'C'] },
        ],
      ),
    );
    expect([r.series['pos[B]'][0], r.series['pos[C]'][0]]).toEqual([2, 3]);
    expect(r.series['eq[B,B]'][0]).toBe(1);
    expect(r.series['eq[B,C]'][0]).toBe(0);
    expect([r.series['is b[A]'][0], r.series['is b[B]'][0]]).toEqual([0, 1]);
  });

  it('allows partially defined arrays', () => {
    const m = model(
      [
        { name: 'x', subscripts: ['A'], equation: '5 * Time', elementEquations: [{ subscripts: ['C'], equation: '-Time' }] },
        { name: 'y', equation: 'x[A] + x[C]' },
      ],
      { finalTime: 2 },
      [{ name: 'Dims', elements: ['A', 'B', 'C'] }],
    );
    const r = run(m);
    expect(Object.keys(r.series).filter((k) => k.startsWith('x['))).toEqual(['x[A]', 'x[C]']);
    expect(r.series.y[2]).toBe(8);
    m.variables.z = { id: 'z', name: 'z', kind: 'aux', equation: 'x[B]' };
    expect(errorsOf(m).map((d) => d.code)).toEqual(['sub.undefinedElement']);
  });

  it('supports TABBED ARRAY constants', () => {
    const r = run(
      model([{ name: 't', subscripts: ['r', 'c'], equation: 'TABBED ARRAY(\n 1 2 3\n 4 5 6)' }], { finalTime: 0 }, [
        { name: 'r', elements: ['r1', 'r2'] },
        { name: 'c', elements: ['c1', 'c2', 'c3'] },
      ]),
    );
    expect(r.series['t[r2,c1]'][0]).toBe(4);
  });

  it('maps subscripts through mappings before subrange membership', () => {
    const r = run(
      model(
        [
          { name: 'pop', subscripts: ['infant'], equation: '1', elementEquations: [{ subscripts: ['older'], equation: 'aging[previous] * 10' }] },
          { name: 'aging', subscripts: ['age'], equation: '1, 2, 3' },
        ],
        { finalTime: 0 },
        [
          { name: 'age', elements: ['infant', 'child', 'adult'] },
          { name: 'older', elements: ['child', 'adult'] },
          { name: 'previous', elements: ['infant', 'child'], mappings: [{ to: 'older' }] },
        ],
      ),
    );
    expect([r.series['pop[child]'][0], r.series['pop[adult]'][0]]).toEqual([10, 20]);
  });
});
