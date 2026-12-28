/**
 * End-to-end Vensim compatibility: every model of the SDXorg test-models suite
 * is imported with our .mdl parser, simulated with our engine and compared
 * with the reference output that Vensim produced (output.tab / output.csv).
 *
 * The corpus is not committed. Fetch it with:
 *   git clone --depth 1 https://github.com/SDXorg/test-models fixtures-external/test-models
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile, normalizeKey } from '@sysdynlab/engine';
import { decodeMdlBytes, parseMdl } from '../src';

const ROOT = resolve(__dirname, '../../../fixtures-external/test-models/tests');

/**
 * Models that rely on features we do not support yet (see packages/engine/README.md).
 * Everything else must match Vensim's reference output within 0.1 %.
 */
const KNOWN_UNSUPPORTED = new Set([
  // external data (GET XLS / DIRECT DATA / CONSTANTS / LOOKUPS, GET TIME VALUE)
  'data_from_other_model',
  'get_constants_incomplete_subscript',
  'get_constants_subranges',
  'get_data_args_3d_xls',
  'get_lookups_data_3d_xls',
  'get_lookups_subscripted_args',
  'get_lookups_subset',
  'get_mixed_definitions',
  'get_subscript_3d_arrays_xls',
  'get_time_value',
  'get_values_order',
  'get_with_missing_values_xlsx',
  'get_xls_cellrange',
  'partial_range_definitions',
  'with_lookup',
  // allocation, vector and matrix functions
  'allocate_available',
  'allocate_by_priority',
  'invert_matrix',
  'vector_order',
  'vector_select',
  // macros and reality checks
  'macro_cross_reference',
  'macro_expression',
  'macro_multi_expression',
  'macro_multi_macros',
  'macro_stock',
  'macro_trailing_definition',
  'reality_checks',
  // DELAY N with a delay time that changes during the run (Vensim-specific rule)
  'delays',
]);

function colName(c: string): string {
  let s = c.trim();
  if (s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1).replace(/""/g, '"');
  const i = s.indexOf('[');
  let base = (i >= 0 ? s.slice(0, i) : s).trim();
  if (base.startsWith('"') && base.endsWith('"')) base = base.slice(1, -1).replace(/\\"/g, '"');
  return base + (i >= 0 ? s.slice(i) : '');
}

function splitCsv(l: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (const ch of l) {
    if (ch === '"') {
      q = !q;
      cur += ch;
    } else if (ch === ',' && !q) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

function readOutput(dir: string): { time: number[]; cols: Map<string, number[]> } | null {
  let file = join(dir, 'output.tab');
  let sep = '\t';
  if (!existsSync(file)) {
    file = join(dir, 'output.csv');
    sep = ',';
  }
  if (!existsSync(file)) return null;
  const bytes = readFileSync(file);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes); // some reference files are Latin-1
  }
  const rows = text
    .split(/\r\n|\r|\n/)
    .filter((l) => l.trim())
    .map((l) => (sep === ',' ? splitCsv(l) : l.split('\t')).map((x) => x.trim()));
  const header = rows[0];
  const cols = new Map<string, number[]>();
  let time: number[];
  if (colName(header[0]).toLowerCase() === 'time' && rows.length > 1 && isNaN(Number(header[1]))) {
    time = rows.slice(1).map((r) => Number(r[0]));
    header.forEach((h, j) => {
      if (j > 0) cols.set(colName(h), rows.slice(1).map((r) => (r[j] === '' || r[j] === undefined ? NaN : Number(r[j]))));
    });
  } else {
    time = header.slice(1).map(Number);
    for (const r of rows.slice(1)) cols.set(colName(r[0]), r.slice(1).map((x) => (x === '' ? NaN : Number(x))));
  }
  return { time, cols };
}

interface Outcome {
  ok: boolean;
  compared: number;
  detail: string;
}

function runCase(dir: string): Outcome | null {
  const mdlFile = readdirSync(dir).find((f) => f.toLowerCase().endsWith('.mdl'));
  if (!mdlFile) return null;
  const out = readOutput(dir);
  if (!out) return null;
  const { model } = parseMdl(decodeMdlBytes(readFileSync(join(dir, mdlFile))));
  const r = compile(model, { units: false });
  if (!r.program) {
    const errs = r.diagnostics.filter((d) => d.severity === 'error');
    return { ok: false, compared: 0, detail: `compile: ${errs.slice(0, 2).map((e) => e.message).join(' | ')}` };
  }
  const res = r.program.run();
  const keyMap = new Map(Object.keys(res.series).map((k) => [normalizeKey(k), k]));
  let compared = 0;
  for (const [col, vals] of out.cols) {
    const key = keyMap.get(normalizeKey(col));
    if (!key) continue;
    const s = res.series[key];
    for (let i = 0; i < out.time.length; i++) {
      const t = out.time[i];
      const j = Array.prototype.findIndex.call(res.time, (x: number) => Math.abs(x - t) < 1e-9);
      if (j < 0 || Number.isNaN(vals[i])) continue;
      compared++;
      const a = s[j];
      const b = vals[i];
      if (!(Math.abs(a - b) <= 1e-3 * Math.max(1, Math.abs(b)))) {
        return { ok: false, compared, detail: `${col} t=${t}: ours=${a} vensim=${b}` };
      }
    }
  }
  if (res.error) return { ok: false, compared, detail: `runtime: ${res.error.message}` };
  return { ok: compared > 0, compared, detail: compared ? '' : 'no comparable columns' };
}

const cases = existsSync(ROOT) ? readdirSync(ROOT).sort() : [];

describe.skipIf(!cases.length)('Vensim compatibility (SDXorg test-models)', () => {
  const results: { name: string; outcome: Outcome }[] = [];
  for (const name of cases) {
    const dir = join(ROOT, name);
    it.skipIf(KNOWN_UNSUPPORTED.has(name) && !process.env.SDL_COMPAT_ALL)(name, () => {
      const outcome = runCase(dir);
      if (!outcome) return; // no reference output
      results.push({ name, outcome });
      expect(outcome.detail, `${name} ${outcome.detail}`).toBe('');
      expect(outcome.ok).toBe(true);
    });
  }
});
