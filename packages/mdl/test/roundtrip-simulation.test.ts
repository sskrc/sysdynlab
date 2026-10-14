import { describe, expect, it } from 'vitest';
import { compile } from '@webvensim/engine';
import { parseMdl, writeMdl, SAMPLE_MODELS } from '../src';

describe('export → import keeps simulation results', () => {
  for (const s of SAMPLE_MODELS) {
    it(s.id, () => {
      const a = parseMdl(s.mdl).model;
      const b = parseMdl(writeMdl(a)).model;
      const ra = compile(a).program!.run();
      const rb = compile(b).program!.run();
      for (const k of Object.keys(ra.series)) {
        expect(rb.series[k], k).toBeDefined();
        expect(Array.from(rb.series[k]).at(-1)).toBeCloseTo(Array.from(ra.series[k]).at(-1)!, 9);
      }
      expect(Object.keys(b.elements).length).toBe(Object.keys(a.elements).length);
      expect(Object.keys(b.connectors).length).toBe(Object.keys(a.connectors).length);
    });
  }
});
