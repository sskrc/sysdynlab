import { describe, expect, it } from 'vitest';
import { compile, registerFunction, unregisterFunction } from '../src';
import { errorsOf, model, program, run } from './helpers';

const growth = (method: 'euler' | 'rk2' | 'rk4', dt: number) =>
  model(
    [
      { name: 'Population', kind: 'stock', equation: 'births', initial: '100' },
      { name: 'births', kind: 'flow', equation: 'Population * birth rate' },
      { name: 'birth rate', equation: '0.1' },
    ],
    { finalTime: 10, timeStep: dt, saveStep: 1, method },
  );

describe('integration', () => {
  it('Euler matches the discrete solution exactly', () => {
    const r = run(growth('euler', 0.5));
    expect(r.time.length).toBe(11);
    for (let t = 0; t <= 10; t++) expect(r.series.Population[t]).toBeCloseTo(100 * Math.pow(1.05, 2 * t), 9);
    expect(r.series.births[3]).toBeCloseTo(r.series.Population[3] * 0.1, 12);
  });
  it('RK4 matches exp growth', () => {
    const r = run(growth('rk4', 0.25));
    expect(r.series.Population[10]).toBeCloseTo(100 * Math.exp(1), 5);
  });
  it('RK2 is second order', () => {
    const exact = 100 * Math.exp(1);
    const e1 = Math.abs(run(growth('rk2', 0.5)).series.Population[10] - exact);
    const e2 = Math.abs(run(growth('rk2', 0.25)).series.Population[10] - exact);
    expect(e1 / e2).toBeGreaterThan(3.5);
    expect(e1 / e2).toBeLessThan(4.5);
  });
  it('teacup cooling matches the exact solution (RK4)', () => {
    const m = model(
      [
        { name: 'Teacup Temperature', kind: 'stock', equation: '-Heat Loss to Room', initial: '180', units: 'Degrees' },
        { name: 'Heat Loss to Room', kind: 'flow', equation: '(Teacup Temperature - Room Temperature) / Characteristic Time' },
        { name: 'Room Temperature', equation: '70' },
        { name: 'Characteristic Time', equation: '10' },
      ],
      { finalTime: 30, timeStep: 0.125, saveStep: 1, method: 'rk4' },
    );
    const r = run(m);
    for (let t = 0; t <= 30; t += 5) {
      expect(r.series['Teacup Temperature'][t]).toBeCloseTo(70 + 110 * Math.exp(-t / 10), 6);
    }
  });
  it('saveper and settings overrides', () => {
    const p = program(growth('euler', 0.25));
    const r = p.run({ settings: { saveStep: 2, finalTime: 4 } });
    expect(Array.from(r.time)).toEqual([0, 2, 4]);
    const r2 = p.run({ settings: { initialTime: 5, finalTime: 6, saveStep: 0.5 } });
    expect(Array.from(r2.time)).toEqual([5, 5.5, 6]);
  });
  it('overrides constants by display or canonical name', () => {
    const p = program(growth('euler', 1));
    expect(p.constants.map((c) => c.key)).toEqual(['birth rate']);
    const r = p.run({ overrides: { Birth_Rate: 0 } });
    expect(r.series.Population[10]).toBe(100);
    const r2 = p.run({ overrides: { 'nope': 1 } });
    expect(r2.unknownOverrides).toEqual(['nope']);
  });
  it('non-negative stocks', () => {
    const m = model([
      { name: 'S', kind: 'stock', equation: '-out', initial: '25', nonNegative: true },
      { name: 'out', kind: 'flow', equation: '10' },
    ]);
    const r = run(m);
    expect(Array.from(r.series.S.slice(0, 5))).toEqual([25, 15, 5, 0, 0]);
  });
  it('INTEG inline in an aux equation', () => {
    const m = model([{ name: 'acc', equation: 'INTEG(2, 1)' }]);
    expect(run(m).series.acc[10]).toBe(21);
  });
  it('time variables', () => {
    const m = model(
      [
        { name: 't', equation: 'Time' },
        { name: 'dt', equation: 'TIME STEP' },
        { name: 'span', equation: 'FINAL TIME - INITIAL TIME' },
        { name: 'sp', equation: 'SAVEPER' },
      ],
      { finalTime: 2, timeStep: 0.5, saveStep: 1 },
    );
    const r = run(m);
    expect(Array.from(r.series.t)).toEqual([0, 1, 2]);
    expect(r.series.dt[0]).toBe(0.5);
    expect(r.series.span[0]).toBe(2);
    expect(r.series.sp[0]).toBe(1);
  });
});

describe('builtins', () => {
  it('STEP, PULSE, PULSE TRAIN, RAMP', () => {
    const m = model(
      [
        { name: 's', equation: 'STEP(5, 3)' },
        { name: 'p', equation: 'PULSE(2, 3)' },
        { name: 'p0', equation: 'PULSE(4, 0)' },
        { name: 'pt', equation: 'PULSE TRAIN(1, 1, 3, 8)' },
        { name: 'r', equation: 'RAMP(2, 2, 5)' },
      ],
      { finalTime: 10 },
    );
    const r = run(m);
    expect(Array.from(r.series.s)).toEqual([0, 0, 0, 5, 5, 5, 5, 5, 5, 5, 5]);
    expect(Array.from(r.series.p)).toEqual([0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0]);
    expect(Array.from(r.series.p0)).toEqual([0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
    expect(Array.from(r.series.pt)).toEqual([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0]);
    expect(Array.from(r.series.r)).toEqual([0, 0, 0, 2, 4, 6, 6, 6, 6, 6, 6]);
  });
  it('math functions', () => {
    const m = model([
      { name: 'a', equation: 'MIN(3, 4) + MAX(1, 2) + ABS(-1)' },
      { name: 'b', equation: 'INTEGER(-2.7) + MODULO(-1, 3) + QUANTUM(7, 3)' },
      { name: 'c', equation: 'XIDZ(1, 0, 42) + ZIDZ(1, 0) + ZIDZ(6, 3)' },
      { name: 'd', equation: 'LOG(8, 2) + LN(EXP(2)) + SQRT(16) + POWER(2, 3) + 2^2' },
      { name: 'e', equation: 'IF THEN ELSE(Time > 5 :AND: Time < 8, 1, 0)' },
      { name: 'f', equation: 'IF THEN ELSE(:NOT: (Time = 3) :OR: 0, 1, 2)' },
      { name: 'g', equation: ':NA:' },
      { name: 'h', equation: 'GAME(3) + SIGN(-5)' },
    ]);
    const r = run(m);
    expect(r.series.a[0]).toBe(6);
    expect(r.series.b[0]).toBe(-2 - 1 + 6); // Vensim MODULO keeps the sign of the dividend
    expect(r.series.c[0]).toBe(44);
    expect(r.series.d[0]).toBeCloseTo(3 + 2 + 4 + 8 + 4, 12);
    expect(Array.from(r.series.e)).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0]);
    expect(Array.from(r.series.f)).toEqual([1, 1, 1, 2, 1, 1, 1, 1, 1, 1, 1]);
    expect(r.series.g[0]).toBe(-1e38);
    expect(r.series.h[0]).toBe(2);
  });
  it('SMOOTH responds exponentially', () => {
    const m = model(
      [
        { name: 'x', equation: 'STEP(1, 0)' },
        { name: 'y', equation: 'SMOOTHI(x, 4, 0)' },
        { name: 'z', equation: 'SMOOTH(10, 4)' },
        { name: 'y3', equation: 'SMOOTH3I(x, 6, 0)' },
      ],
      { finalTime: 20, timeStep: 0.0625, method: 'rk4' },
    );
    const r = run(m);
    for (const t of [0, 4, 8, 20]) expect(r.series.y[t]).toBeCloseTo(1 - Math.exp(-t / 4), 5);
    expect(r.series.z[20]).toBe(10);
    // third-order: Erlang-3 CDF with mean 6
    const k = 3 / 6;
    const erlang = (t: number) => 1 - Math.exp(-k * t) * (1 + k * t + (k * t) ** 2 / 2);
    for (const t of [3, 6, 12]) expect(r.series.y3[t]).toBeCloseTo(erlang(t), 5);
  });
  it('DELAY1/DELAY3/DELAY N conserve material and reach steady state', () => {
    const m = model(
      [
        { name: 'input', equation: '10 + STEP(10, 5)' },
        { name: 'd1', equation: 'DELAY1(input, 4)' },
        { name: 'd3', equation: 'DELAY3(input, 4)' },
        { name: 'dn', equation: 'DELAY N(input, 4, input, 3)' },
        { name: 'd1i', equation: 'DELAY1I(input, 4, 0)' },
        { name: 'in total', kind: 'stock', equation: 'input', initial: '0' },
        { name: 'out total', kind: 'stock', equation: 'd3', initial: '0' },
      ],
      { finalTime: 80, timeStep: 0.25 },
    );
    const r = run(m);
    expect(r.series.d3[0]).toBe(10);
    expect(r.series.d3[4]).toBeCloseTo(10, 9);
    expect(r.series.d3[80]).toBeCloseTo(20, 4);
    expect(r.series.d1[80]).toBeCloseTo(20, 4);
    expect(Array.from(r.series.dn)).toEqual(Array.from(r.series.d3));
    expect(r.series.d1i[0]).toBe(0);
    // material in transit = (in total - out total) + initial transit (10*4) -> 20*4 at steady state
    expect(r.series['in total'][80] - r.series['out total'][80] + 40).toBeCloseTo(80, 3);
  });
  it('DELAY1I analytic response', () => {
    const m = model([{ name: 'o', equation: 'DELAY1I(1, 5, 0)' }], { finalTime: 10, timeStep: 1 / 64, method: 'rk4' });
    const r = run(m);
    expect(r.series.o[5]).toBeCloseTo(1 - Math.exp(-1), 5);
  });
  it('DELAY FIXED shifts the input', () => {
    const m = model([{ name: 'o', equation: 'DELAY FIXED(Time, 3, -1)' }], { finalTime: 8, timeStep: 0.5 });
    const r = run(m);
    expect(Array.from(r.series.o)).toEqual([-1, -1, -1, 0, 1, 2, 3, 4, 5]);
  });
  it('SAMPLE IF TRUE holds values', () => {
    const m = model([{ name: 's', equation: 'SAMPLE IF TRUE(MODULO(Time, 3) = 0, Time * 10, -5)' }], { finalTime: 7 });
    expect(Array.from(run(m).series.s)).toEqual([0, 0, 0, 30, 30, 30, 60, 60]);
    const m2 = model([{ name: 's', equation: 'SAMPLE IF TRUE(Time > 2, Time, -5)' }], { finalTime: 4 });
    expect(Array.from(run(m2).series.s)).toEqual([-5, -5, -5, 3, 4]);
  });
  it('INITIAL and ACTIVE INITIAL', () => {
    const m = model([
      { name: 'i', equation: 'INITIAL(Time + 5)' },
      { name: 'S', kind: 'stock', equation: 'flow', initial: 'a' },
      { name: 'flow', equation: '1' },
      // a depends on S, S's initial depends on a -> ACTIVE INITIAL breaks the loop
      { name: 'a', equation: 'ACTIVE INITIAL(S * 2, 7)' },
    ]);
    const r = run(m);
    expect(Array.from(r.series.i)).toEqual(new Array(11).fill(5));
    expect(r.series.S[0]).toBe(7);
    expect(r.series.a[0]).toBe(14);
    expect(r.series.a[1]).toBe(16);
  });
  it('TREND and FORECAST', () => {
    const m = model(
      [
        { name: 'input', kind: 'stock', equation: 'input * 0.05', initial: '100' },
        { name: 'tr', equation: 'TREND(input, 5, 0.05)' },
        { name: 'fc', equation: 'FORECAST(input, 5, 10)' },
      ],
      { finalTime: 30, timeStep: 1 / 32, method: 'rk4' },
    );
    const r = run(m);
    expect(r.series.tr[0]).toBeCloseTo(0.05, 6);
    expect(r.series.tr[30]).toBeCloseTo(0.05, 4);
    expect(r.series.fc[0]).toBeCloseTo(r.series.input[0], 9);
    expect(r.series.fc[30] / r.series.input[30]).toBeCloseTo(1.5, 2);
  });
  it('NPV', () => {
    const m = model([{ name: 'npv', equation: 'NPV(100, 0, 0, 1)' }], { finalTime: 10 });
    expect(run(m).series.npv[10]).toBeCloseTo(1100, 9);
    const m2 = model([{ name: 'npv', equation: 'NPV(100, 0.1, 0, 1)' }], { finalTime: 200 });
    // perpetuity: sum_{k>=0} 100/1.1^k = 1100
    expect(run(m2).series.npv[200]).toBeCloseTo(1100, 3);
  });
  it('random functions are seeded', () => {
    const m = model([
      { name: 'u', equation: 'RANDOM UNIFORM(0, 10, 0)' },
      { name: 'n', equation: 'RANDOM NORMAL(-1, 1, 0, 10, 0)' },
      { name: 'p', equation: 'RANDOM POISSON(0, 1000, 4, 0, 1, 0)' },
      { name: 'z', equation: 'RANDOM 0 1()' },
    ], { finalTime: 200 });
    const p = program(m);
    const a = p.run({ seed: 1 });
    const b = p.run({ seed: 1 });
    const c = p.run({ seed: 2 });
    expect(Array.from(a.series.u)).toEqual(Array.from(b.series.u));
    expect(Array.from(a.series.u)).not.toEqual(Array.from(c.series.u));
    expect(Math.min(...a.series.u)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...a.series.u)).toBeLessThanOrEqual(10);
    expect(Math.max(...a.series.n)).toBeLessThanOrEqual(1);
    expect(Math.min(...a.series.n)).toBeGreaterThanOrEqual(-1);
    const mean = a.series.p.reduce((s, x) => s + x, 0) / a.series.p.length;
    expect(mean).toBeGreaterThan(3);
    expect(mean).toBeLessThan(5);
  });
  it('plugin functions', () => {
    registerFunction({ name: 'TRIPLE', impl: (x) => 3 * x, minArgs: 1, maxArgs: 1 });
    registerFunction({ name: 'TIMES TIME', impl: (x, t) => x * t, usesTime: true, minArgs: 1, maxArgs: 1 });
    const r = run(model([{ name: 'x', equation: 'TRIPLE(2) + TIMES TIME(1)' }], { finalTime: 2 }));
    expect(Array.from(r.series.x)).toEqual([6, 7, 8]);
  });
  it('unregistered plugin functions', () => {
    registerFunction({ name: 'QUADRUPLE', impl: (x) => 4 * x, minArgs: 1, maxArgs: 1 });
    const m = model([{ name: 'x', equation: 'QUADRUPLE(2)' }], { finalTime: 1 });
    const before = compile(m);
    expect(Array.from(before.program!.run().series.x)).toEqual([8, 8]);
    unregisterFunction('quadruple');
    const after = compile(m);
    expect(after.program).toBeFalsy();
    expect(after.diagnostics.map((d) => d.code)).toContain('eq.unknownFunction');
  });
});

describe('lookups', () => {
  it('lookup variables, WITH LOOKUP and lookup functions', () => {
    const tbl = { points: [[0, 0], [1, 2], [2, 3]] as [number, number][] };
    const m = model([
      { name: 'tbl', kind: 'lookup', lookup: tbl },
      { name: 'a', equation: 'tbl(0.5) + tbl(5) + tbl(-1)' },
      { name: 'b', equation: 'WITH LOOKUP(Time, ([(0,0)-(10,10)], (0,0), (10,5)))' },
      { name: 'c', equation: 'Time', lookup: { points: [[0, 1], [10, 2]] } },
      { name: 'd', equation: 'LOOKUP INVERT(tbl, 2.5) + LOOKUP FORWARD(tbl, 0.5) * 100 + LOOKUP BACKWARD(tbl, 1.5) * 1000' },
      { name: 'e', equation: 'LOOKUP EXTRAPOLATE(tbl, 3) + LOOKUP AREA(tbl, 0, 2)' },
      { name: 'f', kind: 'lookup', lookup: { points: [[0, 0], [1, 1]], extrapolate: true } },
      { name: 'g', equation: 'f(3)' },
    ]);
    const r = run(m);
    expect(r.series.a[0]).toBe(1 + 3 + 0);
    expect(r.series.b[4]).toBe(2);
    expect(r.series.c[5]).toBe(1.5);
    expect(r.series.d[0]).toBeCloseTo(1.5 + 200 + 2000, 12);
    expect(r.series.e[0]).toBeCloseTo(4 + (1 + 2.5), 12);
    expect(r.series.g[0]).toBe(3);
  });
  it('data variables interpolate over time', () => {
    const m = model([
      { name: 'obs', kind: 'data', lookup: { points: [[0, 0], [10, 100]] } },
      { name: 'held', kind: 'data', lookup: { points: [[0, 0], [5, 50], [10, 100]], interpolation: 'hold-backward' } },
    ]);
    const r = run(m);
    expect(r.series.obs[3]).toBe(30);
    expect(r.series.held[7]).toBe(50);
  });
});

describe('diagnostics', () => {
  it('reports unknown variables/functions with spans', () => {
    const d = errorsOf(model([{ name: 'x', equation: '1 + foo + BAR(2)' }]));
    const unk = d.find((x) => x.code === 'eq.unknownVariable')!;
    expect(unk.params?.name).toBe('foo');
    expect([unk.start, unk.end]).toEqual([4, 7]);
    expect(d.some((x) => x.code === 'eq.unknownFunction' && x.start === 10 && x.end === 13)).toBe(true);
  });
  it('reports syntax errors per field', () => {
    const d = errorsOf(model([{ name: 'S', kind: 'stock', equation: '1', initial: '(2' }]));
    expect(d[0].code).toBe('eq.syntax');
    expect(d[0].field).toBe('initial');
  });
  it('reports circular references', () => {
    const d = errorsOf(model([
      { name: 'a', equation: 'b + 1' },
      { name: 'b', equation: 'a * 2' },
      { name: 'c', equation: 'c' },
    ]));
    expect(d.filter((x) => x.code === 'eq.circular').map((x) => x.varName).sort()).toEqual(['a', 'b', 'c']);
  });
  it('reports circular initialization', () => {
    const d = errorsOf(model([
      { name: 'S', kind: 'stock', equation: '0', initial: 'a' },
      { name: 'a', equation: 'S' },
    ]));
    expect(d.some((x) => x.code === 'eq.circularInit')).toBe(true);
  });
  it('reports misc errors', () => {
    const codes = (vars: Parameters<typeof model>[0]) => errorsOf(model(vars)).map((d) => d.code);
    expect(codes([{ name: 'x', equation: '' }])).toEqual(['eq.empty']);
    expect(codes([{ name: 'S', kind: 'stock', equation: '1' }])).toEqual(['eq.stockNoInitial']);
    expect(codes([{ name: 'x', equation: 'MIN(1)' }])).toEqual(['eq.argCount']);
    expect(codes([{ name: 'x', equation: 'GET XLS DATA(\'a.xlsx\', \'s\', \'1\', \'B2\')' }])).toEqual(['eq.unsupportedFunction']);
    expect(codes([{ name: 't', kind: 'lookup', lookup: { points: [[0, 0]] } }, { name: 'x', equation: 't + 1' }])).toEqual(['eq.lookupNotCalled']);
    expect(codes([{ name: 'y', equation: '2' }, { name: 'x', equation: 'y(1)' }])).toEqual(['eq.notLookup']);
    expect(codes([{ name: 'x', equation: '1' }, { name: 'X', equation: '2' }])).toEqual(['eq.duplicateName']);
    expect(codes([{ name: 't', kind: 'lookup' }, { name: 'x', equation: 't(1)' }])).toContain('eq.lookupMissing');
    expect(codes([{ name: 'x', equation: 'DELAY N(1, 2, 0, Time)' }])).toEqual(['eq.constantRequired']);
  });
  it('warns about unused variables and control variables', () => {
    const r = compile(model([{ name: 'lonely', equation: '3' }, { name: 'FINAL TIME', equation: '10' }]), { units: false });
    expect(r.diagnostics.map((d) => d.code).sort()).toEqual(['model.controlVariable', 'model.unusedVariable']);
    expect(r.program).not.toBeNull();
  });
  it('stops on NaN/Infinity and returns partial results', () => {
    const r = program(model([{ name: 'x', equation: '1 / (Time - 5)' }])).run();
    expect(r.error?.code).toBe('sim.infinite');
    expect(r.error?.time).toBe(5);
    expect(r.time.length).toBe(6);
  });
  it('treats an empty stock rate as zero', () => {
    expect(run(model([{ name: 'S', kind: 'stock', equation: '', initial: '4' }])).series.S[10]).toBe(4);
  });
});
