import { describe, expect, it, vi } from 'vitest';
import { SAMPLE_MODELS, parseMdl } from '@webvensim/mdl';
import { patchEntity } from '@webvensim/model';
import { LocalSession } from '../src/editor/session/collab';
import { LOCAL_ORIGIN } from '../src/editor/session/origins';
import type { EditorContextValue } from '../src/editor/session/hooks';

// the editor's modules expect a page (i18n sets the document's language)
vi.stubGlobal('document', { documentElement: {}, cookie: '' });
vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
const { EditorActions } = await import('../src/editor/session/actions');
const { runTool } = await import('../src/editor/ai/tools');
const { ghostFor, inputNames } = await import('../src/editor/ai/suggest');

const USER = { id: 'u', name: 'u', email: '', color: '#000', avatarUrl: null };
const POPULATION = SAMPLE_MODELS.find((m) => m.id === 'population')!.mdl;

function editor(readOnly = false) {
  const session = new LocalSession('p', USER, { model: parseMdl(POPULATION).model, readOnly });
  const actions = new EditorActions(session);
  const ctx = { session, actions, project: { id: 'p', name: 'P', role: readOnly ? 'viewer' : 'owner' } } as unknown as EditorContextValue;
  return { session, actions, ctx };
}

const names = (s: LocalSession) => Object.values(s.store.getModel().variables).map((v) => v.name);
const varId = (s: LocalSession, name: string) => Object.values(s.store.getModel().variables).find((v) => v.name === name)!.id;

describe('assistant tools in the editor', () => {
  it('edits the open model as one undo step of the user', () => {
    const { session, actions, ctx } = editor();
    const out = runTool('edit_model', JSON.stringify({ ops: [{ op: 'addVariable', name: 'immigration', kind: 'flow', to: 'Population', equation: '5' }] }), ctx);
    expect(out.ok).toBe(true);
    expect(out.edit?.lines).toEqual(['addVariable immigration']);
    expect(out.result).toMatchObject({ changed: true, diagnosis: { ok: true } });
    expect(names(session)).toContain('immigration');
    expect(session.store.getModel().variables[varId(session, 'Population')]!.equation).toContain('immigration');
    actions.undo();
    expect(names(session)).not.toContain('immigration');
  });

  it('undoes only its own fields when the user changed something since', () => {
    const { session, ctx } = editor();
    const out = runTool('edit_model', JSON.stringify({ ops: [{ op: 'updateVariable', name: 'average lifetime', equation: '80' }] }), ctx);
    // the user changes another variable afterwards
    session.doc.transact(() => patchEntity(session.doc, 'variables', varId(session, 'carrying capacity'), { equation: '5000' }), LOCAL_ORIGIN);
    out.edit!.undo();
    const m = session.store.getModel();
    expect(m.variables[varId(session, 'average lifetime')]!.equation).not.toBe('80');
    expect(m.variables[varId(session, 'carrying capacity')]!.equation).toBe('5000');
  });

  it('does nothing when the user already undid the change', () => {
    const { session, actions, ctx } = editor();
    const out = runTool('edit_model', JSON.stringify({ ops: [{ op: 'addVariable', name: 'immigration', kind: 'flow', to: 'Population', equation: '5' }] }), ctx);
    actions.undo();
    session.doc.transact(() => patchEntity(session.doc, 'variables', varId(session, 'carrying capacity'), { equation: '5000' }), LOCAL_ORIGIN);
    expect(() => out.edit!.undo()).not.toThrow();
    expect(names(session)).not.toContain('immigration');
    expect(session.store.getModel().variables[varId(session, 'carrying capacity')]!.equation).toBe('5000');
  });

  it('reports invalid operations to the assistant and changes nothing', () => {
    const { session, ctx } = editor();
    const before = names(session).length;
    const out = runTool('edit_model', JSON.stringify({ ops: [{ op: 'deleteVariable', name: 'no such' }] }), ctx);
    expect(out.ok).toBe(false);
    expect(JSON.stringify(out.result)).toContain('ops[0]');
    expect(names(session)).toHaveLength(before);
    expect(runTool('edit_model', '{not json', ctx).ok).toBe(false);
  });

  it('does not edit a model the user may only view', () => {
    const { session, ctx } = editor(true);
    const out = runTool('edit_model', JSON.stringify({ ops: [{ op: 'addVariable', name: 'x', equation: '1' }] }), ctx);
    expect(out.ok).toBe(false);
    expect(names(session)).not.toContain('x');
  });

  it('reads variables, simulates and lists loops of the open model', () => {
    const { ctx } = editor();
    const vars = runTool('get_variables', JSON.stringify({ names: ['births', 'nope'] }), ctx).result as { variables: { name: string; equation: string }[]; unknown: string[] };
    expect(vars.variables[0]).toMatchObject({ name: 'births', equation: 'Population * birth rate normal * effect of crowding on births' });
    expect(vars.unknown).toEqual(['nope']);

    const sim = runTool('simulate', JSON.stringify({ points: 5, overrides: { 'average lifetime': 50 } }), ctx);
    expect(sim.ok).toBe(true);
    const r = sim.result as { time: number[]; series: Record<string, number[]>; summary: Record<string, { initial: number }> };
    expect(r.time).toHaveLength(5);
    expect(Object.keys(r.series)).toEqual(['Population']);

    const loops = runTool('analyze_loops', '{}', ctx).result as { loops: { polarity: string; variables: string[] }[] };
    expect(loops.loops.length).toBeGreaterThan(1);
    expect(runTool('analyze_loops', JSON.stringify({ through: 'nope' }), ctx).ok).toBe(false);
    expect(runTool('unknown_tool', '{}', ctx).ok).toBe(false);
  });
});

describe('equation predictions', () => {
  const model = parseMdl(POPULATION).model;

  it('shows the part that follows what was typed', () => {
    expect(ghostFor('', 'Population / average lifetime', model)).toBe('Population / average lifetime');
    expect(ghostFor('Population /', 'Population / average lifetime', model)).toBe(' average lifetime');
    expect(ghostFor('population / ', 'Population / average lifetime', model)).toBe('average lifetime');
    expect(ghostFor('Population /', 'Population / average lifetime', model)).toBe(' average lifetime');
  });

  it('hides predictions that do not continue the text, do not parse or invent names', () => {
    expect(ghostFor('births', 'Population / average lifetime', model)).toBeNull();
    expect(ghostFor('', 'Population / (average lifetime', model)).toBeNull();
    expect(ghostFor('', 'Population / life expectancy', model)).toBeNull();
    expect(ghostFor('', 'FOO(Population)', model)).toBeNull();
    expect(ghostFor('Population / average lifetime', 'Population / average lifetime', model)).toBeNull();
    // functions and Time are fine
    expect(ghostFor('', 'MAX(0, Population - Time)', model)).toBe('MAX(0, Population - Time)');
  });

  it('knows the variables with arrows into a variable', () => {
    const id = Object.values(model.variables).find((v) => v.name === 'deaths')!.id;
    expect(inputNames(model, id)).toEqual(['average lifetime', 'Population']);
  });
});
