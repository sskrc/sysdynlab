import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  canonicalName,
  createEmptyModel,
  decodeModel,
  encodeModel,
  modelToYDoc,
  nameForEquation,
  patchEntity,
  putEntity,
  replaceDocContent,
  uniqueName,
  validateName,
  yDocToModel,
} from '../src';

describe('names', () => {
  it('canonicalizes', () => {
    expect(canonicalName('  Birth_Rate ')).toBe('birth rate');
    expect(canonicalName('"Birth   rate"')).toBe('birth rate');
    expect(canonicalName('出生　率')).toBe('出生 率');
    expect(canonicalName('ＡＢＣ')).toBe('abc');
  });
  it('quotes when needed', () => {
    expect(nameForEquation('birth rate')).toBe('birth rate');
    expect(nameForEquation('a+b')).toBe('"a+b"');
  });
  it('validates', () => {
    expect(validateName('Time').ok).toBe(false);
    expect(validateName('x', ['x']).ok).toBe(false);
    expect(validateName('x', ['x'], 'X').ok).toBe(true);
    expect(uniqueName('Stock', new Set(['stock', 'stock 2']))).toBe('Stock 3');
  });
});

describe('ydoc mapping', () => {
  it('round-trips a model', () => {
    const m = createEmptyModel();
    m.variables.a = { id: 'a', name: 'Population', kind: 'stock', equation: 'births', initial: '100', units: 'people' };
    m.variables.b = {
      id: 'b',
      name: 'effect',
      kind: 'aux',
      equation: 'Population/1000',
      lookup: { points: [[0, 0], [1, 1]] },
    };
    const back = decodeModel(encodeModel(m));
    expect(back.variables).toEqual(m.variables);
    expect(back.views).toEqual(m.views);
    expect(back.settings).toEqual(m.settings);
  });

  it('merges concurrent field edits', () => {
    const m = createEmptyModel();
    m.variables.a = { id: 'a', name: 'x', kind: 'aux', equation: '1' };
    const d1 = modelToYDoc(m);
    const d2 = new Y.Doc();
    Y.applyUpdate(d2, Y.encodeStateAsUpdate(d1));
    patchEntity(d1, 'variables', 'a', { equation: '2' });
    patchEntity(d2, 'variables', 'a', { units: 'kg' });
    Y.applyUpdate(d1, Y.encodeStateAsUpdate(d2));
    Y.applyUpdate(d2, Y.encodeStateAsUpdate(d1));
    expect(yDocToModel(d1).variables.a).toEqual({ id: 'a', name: 'x', kind: 'aux', equation: '2', units: 'kg' });
    expect(yDocToModel(d2)).toEqual(yDocToModel(d1));
  });

  it('replaces content', () => {
    const d = modelToYDoc(createEmptyModel());
    putEntity(d, 'variables', { id: 'z', name: 'z', kind: 'aux', equation: '' });
    const m2 = createEmptyModel();
    replaceDocContent(d, m2);
    expect(yDocToModel(d).variables).toEqual({});
    expect(Object.keys(yDocToModel(d).views)).toEqual(Object.keys(m2.views));
  });
});
