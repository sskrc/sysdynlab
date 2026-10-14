import { describe, expect, it } from 'vitest';
import { checkUnits, formatUnits, normalizeUnits, parseUnits } from '../src';
import { model } from './helpers';

describe('units parsing', () => {
  it('parses and formats', () => {
    const f = (s: string) => {
      const d = new Map<string, string>();
      const p = parseUnits(s, d);
      return p.ok ? formatUnits(p.units, d) : `ERR ${p.error}`;
    };
    expect(f('people/Year')).toBe('people/Year');
    expect(f('people/Years')).toBe('people/Years');
    expect(f('people/(Year*Years)')).toBe('people/Year^2');
    expect(f('people/Year*Years')).toBe('people');
    expect(f('1/Month')).toBe('1/Month');
    expect(f('Dmnl')).toBe('Dmnl');
    expect(f('widgets/(person*day)')).toBe('widgets/(day*person)');
    expect(f('m^2/s')).toBe('m^2/s');
    expect(f('m*m')).toBe('m^2');
    expect(f('$/widget')).toBe('$/widget');
    expect(f('kg [0,100]')).toBe('kg');
    expect(f('人/年')).toBe('人/年');
    expect(f('(a')).toMatch(/^ERR/);
    expect(normalizeUnits('people / years')).toBe('people/years');
  });
});

describe('units check', () => {
  const settings = { timeUnits: 'Year' };
  it('accepts consistent models', () => {
    const m = model(
      [
        { name: 'Population', kind: 'stock', equation: 'births - deaths', initial: 'initial population', units: 'people' },
        { name: 'initial population', equation: '100', units: 'people' },
        { name: 'births', equation: 'Population * birth rate', units: 'people/Year' },
        { name: 'deaths', equation: 'SMOOTH(Population / lifetime, 2)', units: 'people/Years' },
        { name: 'birth rate', equation: '0.1', units: '1/Year' },
        { name: 'lifetime', equation: '70', units: 'Years' },
        { name: 'ratio', equation: 'births / deaths * 2 + 1', units: 'Dmnl' },
        { name: 'flag', equation: 'IF THEN ELSE(Population > initial population, 1, 0)', units: 'Dmnl' },
      ],
      settings,
    );
    expect(checkUnits(m)).toEqual([]);
  });
  it('reports mismatches', () => {
    const m = model(
      [
        { id: 'p', name: 'Population', kind: 'stock', equation: 'births', initial: '100', units: 'people' },
        { id: 'b', name: 'births', equation: 'Population * birth rate', units: 'people' },
        { id: 'r', name: 'birth rate', equation: '0.1', units: '1/Year' },
        { id: 'x', name: 'x', equation: 'Population + birth rate', units: 'people' },
        { id: 'y', name: 'y', equation: 'EXP(Population)', units: 'Dmnl' },
        { id: 'z', name: 'z', equation: 'SMOOTH(births, Population)', units: 'people' },
        { id: 'u', name: 'u', equation: '1', units: 'foo/(bar' },
      ],
      settings,
    );
    const d = checkUnits(m).map((x) => `${x.varId}:${x.code}`).sort();
    expect(d).toEqual(['b:units.declared', 'p:units.stockRate', 'u:units.parse', 'x:units.mismatch', 'y:units.function', 'z:units.delayTime']);
    expect(checkUnits(m).every((x) => x.severity === 'warning')).toBe(true);
  });
});
