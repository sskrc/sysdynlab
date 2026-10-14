import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { canonicalName, type FlowElement } from '@webvensim/model';
import { SAMPLE_MODELS, parseMdl } from '../src';

const dir = fileURLToPath(new URL('../samples/', import.meta.url));

describe('sample models', () => {
  it('are mirrored in packages/mdl/samples/*.mdl', () => {
    for (const s of SAMPLE_MODELS) {
      expect(readFileSync(`${dir}${s.id}.mdl`, 'utf8'), s.id).toBe(s.mdl);
    }
  });

  it('parse without warnings and have connected flows', () => {
    for (const s of SAMPLE_MODELS) {
      const { model, warnings } = parseMdl(s.mdl);
      expect(warnings, s.id).toEqual([]);
      expect(s.name.en && s.name.ja && s.description.en && s.description.ja).toBeTruthy();
      const flows = Object.values(model.elements).filter((e): e is FlowElement => e.type === 'flow');
      expect(flows.length, s.id).toBeGreaterThan(0);
      for (const f of flows) {
        expect(['stock', 'cloud']).toContain(model.elements[f.from]?.type);
        expect(['stock', 'cloud']).toContain(model.elements[f.to]?.type);
        expect(model.variables[f.varId].kind).toBe('flow');
      }
      for (const c of Object.values(model.connectors)) {
        expect(model.elements[c.from]).toBeDefined();
        expect(model.elements[c.to]).toBeDefined();
      }
      // every variable is on the diagram
      const onDiagram = new Set(Object.values(model.elements).flatMap((e) => ('varId' in e ? [e.varId] : [])));
      for (const v of Object.values(model.variables)) expect(onDiagram.has(v.id), `${s.id}: ${v.name}`).toBe(true);
    }
  });

  it('sir-ja uses Japanese names', () => {
    const { model } = parseMdl(SAMPLE_MODELS.find((s) => s.id === 'sir-ja')!.mdl);
    const names = Object.values(model.variables).map((v) => canonicalName(v.name));
    expect(names).toContain('感受性人口');
    expect(model.settings.timeUnits).toBe('日');
  });
});
