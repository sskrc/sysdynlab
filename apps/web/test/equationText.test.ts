import { describe, expect, it } from 'vitest';
import { appendTerm, removeTerm, splitTerms } from '../src/editor/session/equationText';

describe('equation term helpers', () => {
  it('appends', () => {
    expect(appendTerm('', '+', 'births')).toBe('births');
    expect(appendTerm('', '-', 'deaths')).toBe('-deaths');
    expect(appendTerm('births', '-', 'deaths')).toBe('births - deaths');
  });
  it('splits', () => {
    expect(splitTerms('a - b*c + MAX(d - e, 0)')).toEqual([
      { sign: '+', text: 'a' },
      { sign: '-', text: 'b*c' },
      { sign: '+', text: 'MAX(d - e, 0)' },
    ]);
    expect(splitTerms('1e-3 + x')).toEqual([
      { sign: '+', text: '1e-3' },
      { sign: '+', text: 'x' },
    ]);
    expect(splitTerms('a > b')).toBeNull();
  });
  it('removes', () => {
    expect(removeTerm('births - deaths', 'deaths')).toBe('births');
    expect(removeTerm('births - deaths', 'Births')).toBe('-deaths');
    expect(removeTerm('-deaths', 'deaths')).toBe('');
    expect(removeTerm('a + "x y" - z', 'x_y')).toBe('a - z');
    expect(removeTerm('a*b', 'a')).toBe('a*b');
  });
});
