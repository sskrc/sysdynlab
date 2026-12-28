import { describe, expect, it } from 'vitest';
import type { Model } from '@sysdynlab/model';
import { analyze, checkSketch } from '../src';
import { model } from './helpers';

function population(): Model {
  const m = model([
    { id: 'P', name: 'Population', kind: 'stock', equation: 'births - deaths', initial: '100' },
    { id: 'B', name: 'births', kind: 'flow', equation: 'Population * birth rate' },
    { id: 'D', name: 'deaths', kind: 'flow', equation: 'Population / lifetime' },
    { id: 'BR', name: 'birth rate', equation: 'normal birth rate * effect of crowding(Population / capacity)' },
    { id: 'NBR', name: 'normal birth rate', equation: '0.1' },
    { id: 'L', name: 'lifetime', equation: '70' },
    { id: 'C', name: 'capacity', equation: '1000' },
    { id: 'E', name: 'effect of crowding', kind: 'lookup', lookup: { points: [[0, 1], [1, 0.5], [2, 0]] } },
  ]);
  return m;
}

describe('analyze', () => {
  it('computes causes and uses', () => {
    const a = analyze(population());
    expect(a.causes('B').sort()).toEqual(['BR', 'P']);
    expect(a.causes('BR').sort()).toEqual(['C', 'E', 'NBR', 'P']);
    expect(a.uses('P').sort()).toEqual(['B', 'BR', 'D']);
    expect(a.idOf('Birth_Rate')).toBe('BR');
  });

  it('finds feedback loops with polarity', () => {
    const a = analyze(population());
    const loops = a.loops();
    const desc = loops.map((l) => `${l.polarity}${[...l.names].sort().join(',')}`).sort();
    expect(desc).toEqual(['+Population,births', '-Population,birth rate,births', '-Population,deaths']);
    expect(a.linkPolarity('D', 'P')).toBe('-');
    expect(a.linkPolarity('P', 'D')).toBe('+');
    expect(a.linkPolarity('P', 'BR')).toBe('-'); // through a decreasing lookup
    expect(a.loops({ through: 'D' }).length).toBe(1);
  });

  it('uses sketch polarity annotations', () => {
    const m = model([
      { id: 'a', name: 'a', equation: 'IF THEN ELSE(b > 0, 1, 2)' },
      { id: 'b', name: 'b', kind: 'stock', equation: 'a', initial: '0' },
    ]);
    const view = Object.keys(m.views)[0];
    m.elements = {
      ea: { id: 'ea', view, type: 'aux', varId: 'a', x: 0, y: 0 },
      eb: { id: 'eb', view, type: 'stock', varId: 'b', x: 100, y: 0 },
    };
    expect(analyze(m).loops()[0].polarity).toBe('?');
    m.connectors = { c1: { id: 'c1', view, from: 'eb', to: 'ea', polarity: '-' } };
    expect(analyze(m).loops()[0].polarity).toBe('-');
  });

  it('caps the number of loops', () => {
    // complete graph on 7 nodes has many cycles
    const n = 7;
    const vars = Array.from({ length: n }, (_, i) => ({
      id: `x${i}`,
      name: `x${i}`,
      kind: 'stock' as const,
      initial: '1',
      equation: Array.from({ length: n }, (_, j) => (j === i ? null : `x${j}`)).filter(Boolean).join(' + '),
    }));
    const a = analyze(model(vars));
    const all = a.loops({ maxLoops: 100000 });
    // elementary cycles of the complete digraph K7: sum_k C(7,k) (k-1)!
    expect(all.length).toBe(21 + 70 + 210 + 504 + 840 + 720);
    expect(new Set(all.map((l) => l.id)).size).toBe(all.length);
    expect(a.lastLoopsTruncated).toBe(false);
    expect(a.loops({ maxLoops: 100 }).length).toBe(100);
    expect(a.lastLoopsTruncated).toBe(true);
  });

  it('builds causes/uses trees with cycle markers', () => {
    const a = analyze(population());
    const t = a.tree('B', 'causes', 2);
    expect(t.children.map((c) => c.name)).toEqual(['birth rate', 'Population']);
    const pop = t.children[1];
    expect(pop.children.map((c) => c.name)).toEqual(['births', 'deaths']);
    expect(pop.children[0].cycle).toBe(true);
    const u = a.tree('L', 'uses', 1);
    expect(u.children[0].name).toBe('deaths');
    expect(u.children[0].truncated).toBe(true);
  });

  it('checks the sketch against equations', () => {
    const m = model([
      { id: 'a', name: 'a', equation: '1' },
      { id: 'b', name: 'b', equation: 'a * 2' },
      { id: 'c', name: 'c', equation: '3' },
    ]);
    const view = Object.keys(m.views)[0];
    m.elements = {
      ea: { id: 'ea', view, type: 'aux', varId: 'a', x: 0, y: 0 },
      eb: { id: 'eb', view, type: 'aux', varId: 'b', x: 0, y: 0 },
      ec: { id: 'ec', view, type: 'aux', varId: 'c', x: 0, y: 0 },
    };
    m.connectors = { k: { id: 'k', view, from: 'ec', to: 'eb' } };
    const d = checkSketch(m).map((x) => `${x.code}:${x.params?.from}>${x.params?.to}`).sort();
    expect(d).toEqual(['sketch.missingLink:a>b', 'sketch.unusedLink:c>b']);
  });
});
