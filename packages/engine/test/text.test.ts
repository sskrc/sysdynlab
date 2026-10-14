import { describe, expect, it } from 'vitest';
import { listFunctions, referencedNames, registerFunction, renameInEquation, formatValue } from '../src';

describe('referencedNames', () => {
  it('lists variables, not functions/subscripts/time', () => {
    expect(referencedNames('IF THEN ELSE(Time > 5, birth rate * Population, 0)')).toEqual(['birth rate', 'population']);
    expect(referencedNames('SUM(x[region!]) + y[north] + ELMCOUNT(region)')).toEqual(['x', 'y']);
    expect(referencedNames('my table(effect) + TIME STEP')).toEqual(['my table', 'effect']);
    expect(referencedNames('a + (b')).toEqual(['a', 'b']);
  });
});

describe('renameInEquation', () => {
  it('renames only matching identifiers and keeps formatting', () => {
    expect(renameInEquation('births  -  Birth_Rate*2 + birth rate x', 'birth rate', 'Fertility')).toBe('births  -  Fertility*2 + birth rate x');
    expect(renameInEquation('a+b', 'a', 'new name')).toBe('new name+b');
    expect(renameInEquation('a+b', 'a', 'x+y')).toBe('"x+y"+b');
    expect(renameInEquation('x[a] + a', 'a', 'z')).toBe('x[a] + z');
    expect(renameInEquation('x[region!] + region', 'region', 'area', { target: 'subscript' })).toBe('x[area!] + region');
    expect(renameInEquation('tbl(tbl)', 'tbl', 't2')).toBe('t2(t2)');
    expect(renameInEquation('SMOOTH(smooth, 3)', 'smooth', 's2')).toBe('SMOOTH(s2, 3)');
  });
});

describe('functions', () => {
  it('lists builtins with bilingual docs', () => {
    const fns = listFunctions();
    expect(fns.length).toBeGreaterThan(60);
    for (const f of fns) {
      expect(f.description.en.length, f.name).toBeGreaterThan(5);
      expect(f.description.ja?.length ?? 0, f.name).toBeGreaterThan(3);
    }
    expect(fns.find((f) => f.name === 'IF THEN ELSE')?.signature).toContain('condition');
  });
  it('supports plugin functions', () => {
    registerFunction({ name: 'Logistic', impl: (x: number) => 1 / (1 + Math.exp(-x)), minArgs: 1, maxArgs: 1, description: { en: 'logistic', ja: 'ロジスティック' } });
    expect(listFunctions().some((f) => f.name === 'Logistic' && !f.builtin)).toBe(true);
  });
});

describe('formatValue', () => {
  it('formats', () => {
    expect(formatValue(0)).toBe('0');
    expect(formatValue(1234.5678)).toBe('1235');
    expect(formatValue(0.5)).toBe('0.5');
    expect(formatValue(1.5e9)).toBe('1.5e9');
    expect(formatValue(NaN)).toBe('NaN');
    expect(formatValue(-1e38)).toBe(':NA:');
  });
});
