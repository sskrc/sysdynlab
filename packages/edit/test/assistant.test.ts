import { createEmptyModel, type Model } from '@webvensim/model';
import { describe, expect, it } from 'vitest';
import { applyOps } from '../src/apply';
import { ASSISTANT_WRITE_TOOLS, assistantTools } from '../src/assistant';
import { modelContextText } from '../src/modelText';

function population(): Model {
  return applyOps(createEmptyModel(), [
    { op: 'addVariable', name: 'Population', kind: 'stock', initial: '100', units: 'people', doc: 'People living here.' },
    { op: 'addVariable', name: 'birth rate', equation: '0.03', units: '1/Year' },
    { op: 'addVariable', name: 'births', kind: 'flow', to: 'Population', equation: 'Population * birth rate', units: 'people/Year' },
    { op: 'addVariable', name: 'effect', kind: 'lookup', lookup: { points: [[0, 1], [1, 0.5]] } },
  ]).model;
}

describe('assistant tools', () => {
  it('describes the tools in the OpenAI format, without the editing tool for viewers', () => {
    const tools = assistantTools({ canEdit: true });
    expect(tools.map((t) => t.function.name)).toEqual(['get_variables', 'edit_model', 'simulate', 'analyze_loops', 'list_functions']);
    for (const t of tools) {
      expect(t.type).toBe('function');
      expect(t.function.parameters.type).toBe('object');
    }
    const edit = tools.find((t) => t.function.name === 'edit_model')!;
    // the operations are the editing API's, with their JSON schema
    expect(JSON.stringify(edit.function.parameters)).toContain('addVariable');
    const viewer = assistantTools({ canEdit: false }).map((t) => t.function.name);
    for (const w of ASSISTANT_WRITE_TOOLS) expect(viewer).not.toContain(w);
  });
});

describe('model text', () => {
  it('lists settings, views and one line per variable', () => {
    const text = modelContextText(population());
    expect(text).toContain('Simulation: time 0 to 100');
    expect(text).toContain('Variables (4):');
    expect(text).toContain('- Population (stock, people) = births; initial 100 — People living here.');
    expect(text).toContain('- births (flow, people/Year) from cloud to Population = Population * birth rate');
    expect(text).toContain('- birth rate (aux, 1/Year) = 0.03');
    expect(text).toContain('- effect (lookup) table of 2 points');
    expect(modelContextText(createEmptyModel())).toContain('(none: the model is empty)');
  });

  it('shortens long equations and leaves out variables past the limit', () => {
    const ops = Array.from({ length: 300 }, (_, i) => ({ op: 'addVariable', name: `v${i}`, equation: `${'x + '.repeat(100)}1` }));
    const m = applyOps(createEmptyModel(), ops, { links: 'none' }).model;
    const text = modelContextText(m, 8000);
    expect(text.length).toBeLessThan(8500);
    expect(text).toContain('…');
    expect(text).toMatch(/… \d+ more variables not listed \(get_variables reads them\): v\d+/);
  });
});
