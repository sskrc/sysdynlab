/** Integration check: imported samples compile and simulate with @sysdynlab/engine (dev dependency). */
import { describe, expect, it } from 'vitest';
import * as engine from '@sysdynlab/engine';
import { SAMPLE_MODELS, parseMdl, writeMdl } from '../src';

const hasEngine = typeof (engine as { compile?: unknown }).compile === 'function';

describe.skipIf(!hasEngine)('engine integration', () => {
  it('samples compile without errors and simulate', () => {
    for (const s of SAMPLE_MODELS) {
      const { model } = parseMdl(s.mdl);
      const r = engine.compile(model);
      expect(r.diagnostics.filter((d) => d.severity === 'error'), s.id).toEqual([]);
      const res = r.program!.run();
      expect(res.error, s.id).toBeUndefined();
      expect(res.time.length, s.id).toBeGreaterThan(10);
    }
  });

  it('teacup cools towards room temperature (also after an mdl round trip)', () => {
    const { model } = parseMdl(SAMPLE_MODELS.find((s) => s.id === 'teacup')!.mdl);
    for (const m of [model, parseMdl(writeMdl(model)).model]) {
      const res = engine.compile(m).program!.run();
      const temp = res.series['Teacup Temperature'];
      expect(temp[0]).toBe(180);
      // analytic: 70 + 110 * exp(-30/10) = 75.48; Euler with dt=1/8 is slightly lower
      expect(temp[temp.length - 1]).toBeCloseTo(75.37, 1);
    }
  });
});
