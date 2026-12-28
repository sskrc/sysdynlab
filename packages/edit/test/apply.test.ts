import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { compile } from '@sysdynlab/engine';
import { createEmptyModel, modelToYDoc, yDocToModel, type Model, type SketchElement } from '@sysdynlab/model';
import { EditError, applyModelPatch, applyOps, describeModel, diagnose, editOpJsonSchema, elementBox, isModelPatch, type EditOpInput } from '../src';

const SIR: EditOpInput[] = [
  { op: 'setSettings', finalTime: 60, timeStep: 0.25, timeUnits: 'Day' },
  { op: 'addVariable', name: 'Susceptible', kind: 'stock', initial: '990', units: 'people' },
  { op: 'addVariable', name: 'Infected', kind: 'stock', initial: '10', units: 'people' },
  { op: 'addVariable', name: 'Recovered', kind: 'stock', initial: '0', units: 'people' },
  { op: 'addVariable', name: 'infection', kind: 'flow', from: 'Susceptible', to: 'Infected', equation: 'contact rate * Susceptible * Infected / total population', units: 'people/Day' },
  { op: 'addVariable', name: 'recovery', from: 'Infected', to: 'Recovered', equation: 'Infected / duration', units: 'people/Day' },
  { op: 'addVariable', name: 'contact rate', equation: '0.4', units: '1/Day', range: { min: 0, max: 1, step: 0.01 } },
  { op: 'addVariable', name: 'duration', equation: '5', units: 'Day' },
  { op: 'addVariable', name: 'total population', equation: 'Susceptible + Infected + Recovered', units: 'people' },
];

function build(ops: EditOpInput[] = SIR, base: Model = createEmptyModel()) {
  return applyOps(base, ops);
}

const byName = (m: Model, name: string) => Object.values(m.variables).find((v) => v.name === name)!;
const elementOf = (m: Model, name: string) => Object.values(m.elements).find((e) => 'varId' in e && e.varId === byName(m, name).id && e.type !== 'alias')!;
const arrows = (m: Model) =>
  Object.values(m.connectors)
    .map((c) => {
      const a = m.elements[c.from] as SketchElement & { varId?: string };
      const b = m.elements[c.to] as SketchElement & { varId?: string };
      return `${m.variables[a.varId!]?.name} -> ${m.variables[b.varId!]?.name}`;
    })
    .sort();

describe('applyOps', () => {
  it('builds a working stock-and-flow model from operations', () => {
    const { model, results, changed } = build();
    expect(changed).toBe(true);
    expect(results.map((r) => r.op)).toEqual(SIR.map((o) => o.op));
    // the stocks' net rates follow the flows
    expect(byName(model, 'Susceptible').equation).toBe('-infection');
    expect(byName(model, 'Infected').equation).toBe('infection - recovery');
    expect(byName(model, 'Recovered').equation).toBe('recovery');
    expect(model.settings).toMatchObject({ finalTime: 60, timeStep: 0.25, timeUnits: 'Day' });

    const res = compile(model);
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const run = res.program!.run();
    const s = run.series['Susceptible']!;
    expect(s[0]).toBe(990);
    expect(s[s.length - 1]).toBeLessThan(990);
    expect(diagnose(model).ok).toBe(true);
  });

  it('draws pipes between the stocks and the arrows the equations need', () => {
    const { model } = build();
    const infection = elementOf(model, 'infection');
    expect(infection.type).toBe('flow');
    if (infection.type !== 'flow') return;
    expect(infection.from).toBe(elementOf(model, 'Susceptible').id);
    expect(infection.to).toBe(elementOf(model, 'Infected').id);
    expect(arrows(model)).toEqual(
      [
        'Infected -> infection',
        'Infected -> recovery',
        'Infected -> total population',
        'Recovered -> total population',
        'Susceptible -> infection',
        'Susceptible -> total population',
        'contact rate -> infection',
        'duration -> recovery',
        'total population -> infection',
      ].sort(),
    );
  });

  it('places new elements without overlaps, stocks in a row', () => {
    const { model } = build();
    const els = Object.values(model.elements);
    for (const a of els) {
      for (const b of els) {
        if (a.id >= b.id) continue;
        const A = elementBox(model, a);
        const B = elementBox(model, b);
        const overlap = A.x < B.x + B.w && B.x < A.x + A.w && A.y < B.y + B.h && B.y < A.y + A.h;
        expect(overlap, `${a.type} ${a.id} overlaps ${b.type} ${b.id}`).toBe(false);
      }
    }
    const [s, i, r] = ['Susceptible', 'Infected', 'Recovered'].map((n) => elementOf(model, n));
    expect(s!.y).toBe(i!.y);
    expect(i!.y).toBe(r!.y);
    expect(s!.x).toBeLessThan(i!.x);
    expect(i!.x).toBeLessThan(r!.x);
  });

  it('routes a pipe around a stock that is in the way', () => {
    const { model } = build([...SIR, { op: 'addVariable', name: 'vaccination', from: 'Susceptible', to: 'Recovered', equation: 'Susceptible * 0.01' }]);
    const v = elementOf(model, 'vaccination');
    const infected = elementBox(model, elementOf(model, 'Infected'));
    const valve = elementBox(model, v);
    expect(valve.x < infected.x + infected.w && infected.x < valve.x + valve.w && valve.y < infected.y + infected.h && infected.y < valve.y + valve.h).toBe(false);
    expect(v.y).not.toBe(elementOf(model, 'Infected').y);
    for (const e of Object.values(model.elements)) {
      if (e.id === v.id) continue;
      const b = elementBox(model, e);
      expect(valve.x < b.x + b.w && b.x < valve.x + valve.w && valve.y < b.y + b.h && b.y < valve.y + valve.h, `valve overlaps ${e.type}`).toBe(false);
    }
  });

  it('places hundreds of new variables quickly', () => {
    const ops: EditOpInput[] = [{ op: 'addVariable', name: 'Hub', kind: 'stock', initial: '1' }];
    for (let i = 0; i < 300; i++) ops.push({ op: 'addVariable', name: `v${i}`, equation: i % 2 ? 'Hub * 2' : '1' });
    const t0 = performance.now();
    const { model } = build(ops);
    expect(performance.now() - t0).toBeLessThan(5000);
    const boxes = Object.values(model.elements).map((e) => elementBox(model, e));
    const overlapping = boxes.filter((a, i) => boxes.some((b, j) => j > i && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h));
    expect(overlapping).toHaveLength(0);
  });

  it('flows to and from clouds', () => {
    const { model } = build([
      { op: 'addVariable', name: 'Population', kind: 'stock', initial: '100' },
      { op: 'addVariable', name: 'births', kind: 'flow', to: 'Population', equation: 'Population * 0.03' },
      { op: 'addVariable', name: 'deaths', kind: 'flow', from: 'Population', equation: 'Population / 70' },
    ]);
    expect(byName(model, 'Population').equation).toBe('births - deaths');
    const births = elementOf(model, 'births');
    const deaths = elementOf(model, 'deaths');
    if (births.type !== 'flow' || deaths.type !== 'flow') throw new Error('not flows');
    expect(model.elements[births.from]!.type).toBe('cloud');
    expect(model.elements[deaths.to]!.type).toBe('cloud');
    // inflow from the left, outflow to the right
    expect(model.elements[births.from]!.x).toBeLessThan(elementOf(model, 'Population').x);
    expect(model.elements[deaths.to]!.x).toBeGreaterThan(elementOf(model, 'Population').x);
  });

  it('updates, renames and deletes variables with their references', () => {
    const first = build();
    const { model, warnings } = applyOps(first.model, [
      { op: 'renameVariable', name: 'contact rate', newName: 'Contact Rate' },
      { op: 'renameVariable', name: 'infection', newName: 'new infections' },
      { op: 'updateVariable', name: 'duration', equation: '7', units: null, doc: 'Average duration of the illness' },
      { op: 'updateVariable', name: 'recovery', equation: 'Infected / 7' },
    ]);
    // a change of case only keeps the references as they are (like the editor)
    expect(byName(model, 'new infections').equation).toBe('contact rate * Susceptible * Infected / total population');
    expect(byName(model, 'Susceptible').equation).toBe('-new infections');
    expect(byName(model, 'duration')).toMatchObject({ equation: '7', doc: 'Average duration of the illness' });
    expect(byName(model, 'duration').units).toBeUndefined();
    // recovery no longer uses duration: its arrow is gone
    expect(arrows(model)).not.toContain('duration -> recovery');
    expect(warnings).toEqual([]);

    const del = applyOps(model, [{ op: 'deleteVariable', name: 'recovery' }]);
    expect(byName(del.model, 'Infected').equation).toBe('new infections');
    expect(Object.values(del.model.elements).filter((e) => e.type === 'flow')).toHaveLength(1);
    expect(del.warnings).toEqual([]);

    const del2 = applyOps(model, [{ op: 'deleteVariable', name: 'Contact Rate' }]);
    expect(del2.warnings[0]).toContain('still used by "new infections"');
  });

  it('reconnects flows', () => {
    const { model } = build();
    const out = applyOps(model, [{ op: 'connectFlow', name: 'recovery', to: null }]);
    expect(byName(out.model, 'Recovered').equation).toBe('');
    const rec = elementOf(out.model, 'recovery');
    if (rec.type !== 'flow') throw new Error('not a flow');
    expect(out.model.elements[rec.to]!.type).toBe('cloud');
    const back = applyOps(out.model, [{ op: 'connectFlow', name: 'recovery', to: 'Recovered' }]);
    expect(byName(back.model, 'Recovered').equation).toBe('recovery');
    expect(Object.values(back.model.elements).filter((e) => e.type === 'cloud')).toHaveLength(0);
  });

  it('keeps explicit arrows and sets polarities', () => {
    const { model } = build();
    const out = applyOps(model, [
      { op: 'addLink', from: 'contact rate', to: 'infection', polarity: '+' },
      { op: 'addLink', from: 'duration', to: 'total population' },
      { op: 'updateVariable', name: 'total population', equation: '1000' },
    ]);
    const c = Object.values(out.model.connectors).find((x) => out.model.elements[x.to] === elementOf(out.model, 'infection') && x.polarity);
    expect(c?.polarity).toBe('+');
    expect(arrows(out.model)).toContain('duration -> total population');
    expect(arrows(out.model)).not.toContain('Susceptible -> total population');
  });

  it('rejects invalid operations without changing anything', () => {
    const { model } = build();
    const attempt = (ops: unknown) => {
      try {
        applyOps(model, ops);
      } catch (e) {
        expect(e).toBeInstanceOf(EditError);
        return (e as EditError).message;
      }
      throw new Error('no error');
    };
    expect(attempt([{ op: 'updateVariable', name: 'Infectd', equation: '1' }])).toBe('ops[0] (updateVariable): Unknown variable "Infectd". Did you mean "Infected"?');
    expect(attempt([{ op: 'addVariable', name: 'Infected' }])).toContain('already has this name');
    expect(attempt([{ op: 'addVariable', name: 'x', initialValue: 3 }])).toContain('initialValue');
    expect(attempt([{ op: 'frobnicate' }])).toContain('Unknown operation "frobnicate"');
    expect(attempt([{ op: 'addVariable', name: 'y', equation: '1' }, { op: 'deleteVariable', name: 'nope' }])).toContain('ops[1]');
    expect(attempt([{ op: 'addVariable', name: 'z', kind: 'flow', from: 'contact rate' }])).toContain('not a stock');
    expect(attempt([{ op: 'addVariable', name: 'w', x: 3 }])).toContain('both x and y');
    expect(attempt('nope')).toContain('array');
  });

  it('produces a patch that turns the document into the edited model', () => {
    const base = build().model;
    const doc = modelToYDoc(base);
    const { model, patch } = applyOps(yDocToModel(doc), [
      { op: 'renameVariable', name: 'duration', newName: 'illness duration' },
      { op: 'deleteVariable', name: 'total population' },
      { op: 'addVariable', name: 'total population', equation: '1000' },
      { op: 'updateVariable', name: 'Susceptible', kind: 'stock', nonNegative: true },
      { op: 'addView', name: 'Details' },
      { op: 'addComment', text: 'R', shape: 'loop-ccw' },
    ]);
    expect(isModelPatch(JSON.parse(JSON.stringify(patch)))).toBe(true);
    doc.transact(() => applyModelPatch(doc, patch));
    expect(yDocToModel(doc)).toEqual(model);
    expect(isModelPatch({ entities: [{ coll: 'users', id: 'x', op: 'delete' }] })).toBe(false);
  });

  it('applies a patch next to concurrent edits of other fields', () => {
    const base = build().model;
    const a = modelToYDoc(base);
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const { patch } = applyOps(yDocToModel(a), [{ op: 'updateVariable', name: 'duration', equation: '9' }]);
    // somebody else changes the units of the same variable meanwhile
    const id = byName(base, 'duration').id;
    (b.getMap('variables').get(id) as Y.Map<unknown>).set('units', 'Week');
    a.transact(() => applyModelPatch(a, patch));
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    expect(yDocToModel(a).variables[id]).toMatchObject({ equation: '9', units: 'Week' });
  });

  it('draws in the default view (the one the user looks at) unless told otherwise', () => {
    const base = build([...SIR, { op: 'addView', name: 'Policy' }]).model;
    const policy = Object.values(base.views).find((v) => v.name === 'Policy')!.id;
    const first = elementOf(base, 'Susceptible').view;
    const { model, results } = applyOps(
      base,
      [
        { op: 'addVariable', name: 'vaccine stock', kind: 'stock', initial: '0' },
        { op: 'addVariable', name: 'deliveries', to: 'vaccine stock', equation: '1' },
        // its stocks are drawn in the first view only: the pipe goes there
        { op: 'addVariable', name: 'vaccination', from: 'Susceptible', to: 'Recovered', equation: '0' },
        { op: 'addVariable', name: 'note', view: 'View 1' },
        { op: 'addLink', from: 'vaccine stock', to: 'vaccination' },
      ],
      { defaultView: policy },
    );
    expect(results.map((r) => r.viewId)).toEqual([policy, policy, first, first, undefined]);
    // the arrow ends at the flow's only element, an alias of the stock brings it to the first view
    expect(arrows(model)).toContain('vaccine stock -> vaccination');
    // a default view that is gone (deleted in the same batch, or never existed) falls back to the first view
    const gone = applyOps(base, [{ op: 'deleteView', view: 'Policy' }, { op: 'addVariable', name: 'x', equation: '1' }], { defaultView: policy });
    expect(gone.results[1]!.viewId).toBe(first);
    expect(applyOps(base, [{ op: 'addVariable', name: 'x', equation: '1' }], { defaultView: 'v-nope' }).results[0]!.viewId).toBe(first);
  });

  it('describes models for scripts and assistants', () => {
    const s = describeModel(build().model);
    expect(s.variables.map((v) => v.name).slice(0, 3)).toEqual(['Infected', 'Recovered', 'Susceptible']);
    expect(s.variables.find((v) => v.name === 'infection')).toMatchObject({ kind: 'flow', from: 'Susceptible', to: 'Infected' });
    expect(s.variables.find((v) => v.name === 'contact rate')).toMatchObject({ equation: '0.4', range: { min: 0, max: 1, step: 0.01 } });
    expect(s.variables.every((v) => v.views === undefined)).toBe(true);
  });

  it('reports equation problems', () => {
    const { model } = build([{ op: 'addVariable', name: 'a', equation: 'b * 2' }]);
    const d = diagnose(model);
    expect(d.ok).toBe(false);
    expect(d.problems[0]).toMatchObject({ severity: 'error', variable: 'a' });
  });

  it('has a JSON schema for every operation', () => {
    const schema = editOpJsonSchema() as { oneOf: { properties: { op: { const: string } } }[] };
    expect(schema.oneOf.map((s) => s.properties.op.const)).toContain('addVariable');
    expect(JSON.stringify(schema)).toContain('additionalProperties');
  });

  it('writes tuples without "items": false, which some model servers refuse (a lookup point is a plain [x, y] array)', () => {
    const text = JSON.stringify(editOpJsonSchema());
    expect(text).not.toContain('"items":false');
    expect(text).not.toContain('prefixItems');
    expect(text).toContain('{"type":"array","minItems":2,"maxItems":2,"items":{"type":"number"}}');
  });
});
