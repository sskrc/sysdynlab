import { describe, expect, it } from 'vitest';
import { SAMPLE_MODELS, decodeMdlBytes, parseMdl, writeMdl } from '@sysdynlab/mdl';
import { patchEntity } from '@sysdynlab/model';
import { LocalSession } from '../src/editor/session/collab';
import { LOCAL_ORIGIN } from '../src/editor/session/origins';
import { EmbeddedFile, readMdl } from '../src/embed/EmbeddedFile';

const USER = { id: 'u', name: 'u', email: '', color: '#000', avatarUrl: null };
const POPULATION = SAMPLE_MODELS.find((m) => m.id === 'population')!.mdl;
const bytes = (text: string) => new TextEncoder().encode(text);

function open(text = POPULATION) {
  const { model, text: decoded } = readMdl(bytes(text));
  const session = new LocalSession('f', USER, { model });
  const dirty: boolean[] = [];
  const file = new EmbeddedFile(session, decoded, (d) => dirty.push(d));
  return { session, file, dirty };
}

const varId = (session: LocalSession, name: string) => Object.values(session.store.getModel().variables).find((v) => v.name === name)!.id;
const equation = (session: LocalSession, name: string) => session.store.getModel().variables[varId(session, name)].equation;

function edit(session: LocalSession, name: string, equation: string) {
  session.doc.transact(() => patchEntity(session.doc, 'variables', varId(session, name), { equation }), LOCAL_ORIGIN);
}

/** The file as another program would change it: one equation replaced. */
function changedElsewhere(name: string, from: string, to: string): string {
  const { model } = parseMdl(POPULATION);
  const v = Object.values(model.variables).find((x) => x.name === name)!;
  expect(v.equation).toBe(from);
  v.equation = to;
  return writeMdl(model);
}

describe('EmbeddedFile', () => {
  it('is clean when opened and dirty after an edit, until the edit is saved', () => {
    const { session, file, dirty } = open();
    expect(file.dirty).toBe(false);
    edit(session, 'birth rate normal', '0.05');
    expect(file.dirty).toBe(true);
    expect(dirty).toEqual([true]);
    const saved = decodeMdlBytes(file.serialize('r1'));
    expect(parseMdl(saved).model.variables).toSatisfy((vars: object) => Object.values(vars).some((v) => v.name === 'birth rate normal' && v.equation === '0.05'));
    file.saved('r1');
    expect(file.dirty).toBe(false);
    expect(dirty).toEqual([true, false]);
  });

  it('keeps an edit made while the page was storing the file unsaved', () => {
    const { session, file } = open();
    edit(session, 'birth rate normal', '0.05');
    file.serialize('r1');
    edit(session, 'birth rate normal', '0.06');
    file.saved('r1');
    expect(file.dirty).toBe(true);
  });

  it('applies a change made elsewhere as a patch, keeping the ids', () => {
    const { session, file, dirty } = open();
    const ids = Object.keys(session.store.getModel().elements).sort();
    const birthRate = equation(session, 'birth rate normal');
    expect(file.applyExternal(bytes(changedElsewhere('birth rate normal', birthRate, '0.07')))).toBe(true);
    expect(equation(session, 'birth rate normal')).toBe('0.07');
    expect(Object.keys(session.store.getModel().elements).sort()).toEqual(ids);
    expect(file.dirty).toBe(false);
    expect(dirty).toEqual([]);
  });

  it('keeps the unsaved edits of other variables', () => {
    const { session, file } = open();
    const birthRate = equation(session, 'birth rate normal');
    const other = Object.values(session.store.getModel().variables).find((v) => v.name !== 'birth rate normal' && v.kind === 'aux')!;
    edit(session, other.name, '42');
    file.applyExternal(bytes(changedElsewhere('birth rate normal', birthRate, '0.07')));
    expect(equation(session, 'birth rate normal')).toBe('0.07');
    expect(equation(session, other.name)).toBe('42');
    expect(file.dirty).toBe(true);
  });

  it('ignores the file it saved itself', () => {
    const { session, file } = open();
    edit(session, 'birth rate normal', '0.05');
    const saved = file.serialize('r1');
    file.saved('r1');
    expect(file.applyExternal(saved)).toBe(false);
    expect(file.applyExternal(bytes(POPULATION))).toBe(true);
    expect(equation(session, 'birth rate normal')).not.toBe('0.05');
  });
});
