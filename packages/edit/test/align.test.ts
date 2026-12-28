import { describe, expect, it } from 'vitest';
import { ENTITY_COLLECTIONS, createEmptyModel, newId, type Model, type SketchElement } from '@sysdynlab/model';
import { alignIds, applyOps, diffModels, isEmptyPatch, type EditOpInput } from '../src';

const OPS: EditOpInput[] = [
  { op: 'addVariable', name: 'Susceptible', kind: 'stock', initial: '990' },
  { op: 'addVariable', name: 'Infected', kind: 'stock', initial: '10' },
  { op: 'addVariable', name: 'infection', kind: 'flow', from: 'Susceptible', to: 'Infected', equation: 'contact rate * Susceptible * Infected / 1000' },
  { op: 'addVariable', name: 'recovery', kind: 'flow', from: 'Infected', equation: 'Infected / duration' },
  { op: 'addVariable', name: 'contact rate', equation: '0.4' },
  { op: 'addVariable', name: 'duration', equation: '5' },
  { op: 'addComment', text: 'note' },
];

function model(): Model {
  return applyOps(createEmptyModel(), OPS).model;
}

/** The same model with new ids everywhere, as a second parse of the same file gives. */
function reId(m: Model): Model {
  const map = new Map<string, string>();
  for (const coll of ENTITY_COLLECTIONS) for (const id of Object.keys(m[coll])) map.set(id, newId('x'));
  const to = (id: string) => map.get(id) ?? id;
  const out = structuredClone(m);
  for (const coll of ENTITY_COLLECTIONS) {
    const next: Record<string, unknown> = {};
    for (const [id, e] of Object.entries(out[coll]) as [string, Record<string, unknown>][]) {
      const copy: Record<string, unknown> = { ...e, id: to(id) };
      for (const k of ['view', 'varId', 'from', 'to']) if (typeof copy[k] === 'string') copy[k] = to(copy[k] as string);
      next[to(id)] = copy;
    }
    (out as unknown as Record<string, unknown>)[coll] = next;
  }
  return out;
}

function elementOf(m: Model, varName: string): SketchElement {
  const v = Object.values(m.variables).find((x) => x.name === varName)!;
  return Object.values(m.elements).find((e) => 'varId' in e && e.varId === v.id && e.type !== 'alias')!;
}

describe('alignIds', () => {
  it('finds every entity of an unchanged model again', () => {
    const before = model();
    const again = reId(before);
    expect(isEmptyPatch(diffModels(before, again))).toBe(false);
    const aligned = alignIds(before, again);
    expect(diffModels(before, aligned)).toEqual({ entities: [] });
    expect(aligned).toEqual(before);
  });

  it('turns a changed file into a patch of what changed', () => {
    const before = model();
    const again = reId(before);
    const v = Object.values(again.variables).find((x) => x.name === 'contact rate')!;
    v.equation = '0.5';
    const el = elementOf(again, 'duration');
    el.x += 40;
    const changed = applyOps(again, [{ op: 'addVariable', name: 'vaccination', equation: '0.1' }]).model;
    const patch = diffModels(before, alignIds(before, changed));
    const touched = patch.entities.map((c) => [c.coll, c.op]);
    expect(touched).toContainEqual(['variables', 'patch']);
    expect(touched.filter(([c, op]) => c === 'variables' && op === 'put')).toHaveLength(1);
    expect(patch.entities.filter((c) => c.op === 'delete')).toEqual([]);
    const varPatch = patch.entities.find((c) => c.coll === 'variables' && c.op === 'patch');
    expect(varPatch).toMatchObject({ id: Object.values(before.variables).find((x) => x.name === 'contact rate')!.id, set: { equation: '0.5' } });
    expect(patch.entities).toContainEqual({ coll: 'elements', id: elementOf(before, 'duration').id, op: 'patch', set: { x: elementOf(before, 'duration').x + 40 }, unset: [] });
  });

  it('keeps the cloud of a flow and the arrows', () => {
    const before = model();
    const recovery = elementOf(before, 'recovery') as Extract<SketchElement, { type: 'flow' }>;
    expect(before.elements[recovery.to]?.type).toBe('cloud');
    expect(Object.keys(before.connectors).length).toBeGreaterThan(0);
    const aligned = alignIds(before, reId(before));
    expect(Object.keys(aligned.connectors).sort()).toEqual(Object.keys(before.connectors).sort());
    expect(aligned.elements[recovery.to]).toEqual(before.elements[recovery.to]);
  });

  it('pairs alike elements by position', () => {
    const before = model();
    const view = Object.values(before.views)[0].id;
    const varId = Object.values(before.variables).find((x) => x.name === 'duration')!.id;
    before.elements.a1 = { id: 'a1', view, type: 'alias', varId, x: 100, y: 300 };
    before.elements.a2 = { id: 'a2', view, type: 'alias', varId, x: 400, y: 300 };
    const again = reId(before);
    const aligned = alignIds(before, again);
    expect(aligned.elements.a1).toEqual(before.elements.a1);
    expect(aligned.elements.a2).toEqual(before.elements.a2);
  });

  it('treats a renamed variable as a new one', () => {
    const before = model();
    const again = reId(before);
    Object.values(again.variables).find((x) => x.name === 'duration')!.name = 'recovery time';
    const patch = diffModels(before, alignIds(before, again));
    expect(patch.entities.filter((c) => c.coll === 'variables').map((c) => c.op).sort()).toEqual(['delete', 'put']);
  });
});
