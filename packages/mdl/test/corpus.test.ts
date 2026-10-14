/**
 * Runs the importer over the SDXorg/test-models corpus when it has been
 * downloaded to fixtures-external/test-models (gitignored):
 *   git clone --depth 1 https://github.com/SDXorg/test-models fixtures-external/test-models
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeMdlBytes, parseMdl, writeMdl } from '../src';
import { normalizeModel } from './helpers';

const root = fileURLToPath(new URL('../../../fixtures-external/test-models', import.meta.url));

function walk(d: string, out: string[] = []): string[] {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (f.endsWith('.mdl')) out.push(p);
  }
  return out;
}

const files = existsSync(root) ? walk(root).sort() : [];

describe.skipIf(files.length === 0)('test-models corpus', () => {
  it('parses every model without throwing', () => {
    let parsed = 0;
    for (const f of files) {
      const { model } = parseMdl(decodeMdlBytes(readFileSync(f)));
      expect(Object.keys(model.views).length, f).toBeGreaterThan(0);
      for (const c of Object.values(model.connectors)) {
        expect(model.elements[c.from], f).toBeDefined();
        expect(model.elements[c.to], f).toBeDefined();
      }
      for (const e of Object.values(model.elements)) {
        if ('varId' in e) expect(model.variables[e.varId], f).toBeDefined();
        if (e.type === 'flow') {
          expect(model.elements[e.from], f).toBeDefined();
          expect(model.elements[e.to], f).toBeDefined();
        }
      }
      parsed++;
    }
    expect(parsed).toBe(files.length);
  });

  it('round-trips (parse -> write -> parse) structurally', () => {
    for (const f of files) {
      const first = parseMdl(decodeMdlBytes(readFileSync(f))).model;
      const second = parseMdl(writeMdl(first)).model;
      expect(normalizeModel(second), f).toEqual(normalizeModel(first));
    }
  });
});
