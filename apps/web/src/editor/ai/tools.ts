import { analyze, compile, listFunctions } from '@sysdynlab/engine';
import { EditError, applyOps, describeModel, diagnose, diffModels, type OpResult } from '@sysdynlab/edit';
import { canonicalName, type Model } from '@sysdynlab/model';
import type { EditorContextValue } from '../session/hooks';
import { useUI } from '../state/uiStore';

/**
 * The assistant's tools (see `assistantTools` of @sysdynlab/edit), run on the model the user
 * has open. An edit is written as one undo step of the user, exactly like the notebooks'
 * `sdl.edit()`; the result goes back to the language model as text.
 */

export interface EditRecord {
  /** what the operations did, one line each */
  lines: string[];
  /** undoes the edit (as long as it is the user's last undo step; otherwise reverses its fields) */
  undo: () => void;
}

export interface ToolOutcome {
  /** the result the language model reads */
  result: unknown;
  ok: boolean;
  /** what the chat shows in one line */
  summary: string;
  edit?: EditRecord;
}

const MAX_SIM_STEPS = 200_000;

function round(v: number): number | null {
  if (!Number.isFinite(v)) return null;
  return v === 0 ? 0 : Number(v.toPrecision(5));
}

function sample<T>(values: ArrayLike<T>, points: number): T[] {
  const n = values.length;
  if (n <= points) return Array.from(values);
  const out: T[] = [];
  for (let i = 0; i < points; i++) out.push(values[Math.round((i * (n - 1)) / (points - 1))]!);
  return out;
}

function opLine(r: OpResult): string {
  return r.name ? `${r.op} ${r.name}` : r.op;
}

function parseArgs(json: string): Record<string, unknown> {
  if (!json.trim()) return {};
  const v = JSON.parse(json) as unknown;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('The arguments must be a JSON object');
  return v as Record<string, unknown>;
}

function stringList(v: unknown, max: number): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, max) : [];
}

export function runTool(name: string, argsJson: string, ctx: EditorContextValue): ToolOutcome {
  let args: Record<string, unknown>;
  try {
    args = parseArgs(argsJson);
  } catch (e) {
    return { ok: false, summary: name, result: { error: `Invalid JSON arguments: ${(e as Error).message}` } };
  }
  try {
    switch (name) {
      case 'get_variables':
        return getVariables(ctx.session.store.getModel(), stringList(args.names, 50));
      case 'edit_model':
        return editModel(ctx, args.ops);
      case 'simulate':
        return simulate(ctx.session.store.getModel(), args);
      case 'analyze_loops':
        return loops(ctx.session.store.getModel(), args);
      case 'list_functions': {
        const cat = typeof args.category === 'string' ? args.category : undefined;
        const fns = listFunctions().filter((f) => !cat || f.category === cat);
        return { ok: true, summary: name, result: { functions: fns.map((f) => ({ name: f.name, signature: f.signature, description: f.description.en })) } };
      }
      default:
        return { ok: false, summary: name, result: { error: `Unknown tool ${name}` } };
    }
  } catch (e) {
    return { ok: false, summary: name, result: { error: e instanceof Error ? e.message : String(e) } };
  }
}

function getVariables(model: Model, names: string[]): ToolOutcome {
  const all = describeModel(model).variables;
  const byName = new Map(all.map((v) => [canonicalName(v.name), v]));
  const found = names.map((n) => byName.get(canonicalName(n))).filter((v) => !!v);
  const missing = names.filter((n) => !byName.has(canonicalName(n)));
  return {
    ok: true,
    summary: found.map((v) => v.name).join(', '),
    result: { variables: found, ...(missing.length ? { unknown: missing } : {}) },
  };
}

function editModel(ctx: EditorContextValue, ops: unknown): ToolOutcome {
  if (ctx.session.readOnly) return { ok: false, summary: 'edit_model', result: { error: 'The user may only view this model.' } };
  const before = ctx.session.store.getModel();
  let res: ReturnType<typeof applyOps>;
  try {
    res = applyOps(before, ops, { defaultView: useUI.getState().viewId ?? undefined });
  } catch (e) {
    if (e instanceof EditError) return { ok: false, summary: 'edit_model', result: { error: e.message, changed: false } };
    throw e;
  }
  const lines = res.results.map(opLine);
  let edit: EditRecord | undefined;
  if (res.changed) {
    const { actions, session } = ctx;
    actions.applyPatch(res.patch);
    // later changes of the user are steps of their own, never merged into this one
    actions.undoManager.stopCapturing();
    const item = actions.undoManager.undoStack.at(-1);
    const after = session.store.getModel();
    edit = {
      lines,
      undo: () => {
        if (item && actions.undoManager.undoStack.at(-1) === item) actions.undo();
        // the user changed something since: put back only the fields this edit changed
        else actions.applyPatch(diffModels(after, before));
      },
    };
  }
  const diagnosis = diagnose(res.model, { max: 30 });
  return {
    ok: true,
    summary: lines.join(', '),
    edit,
    result: {
      changed: res.changed,
      results: res.results.map((r) => ({ op: r.op, ...(r.name ? { name: r.name } : {}), ...(r.warnings?.length ? { warnings: r.warnings } : {}) })),
      ...(res.warnings.length ? { warnings: res.warnings.slice(0, 20) } : {}),
      diagnosis,
    },
  };
}

function simulate(model: Model, args: Record<string, unknown>): ToolOutcome {
  const s = model.settings;
  if ((s.finalTime - s.initialTime) / s.timeStep > MAX_SIM_STEPS) return { ok: false, summary: 'simulate', result: { error: 'The simulation is too long' } };
  const compiled = compile(model);
  if (!compiled.program) {
    const errors = compiled.diagnostics.filter((d) => d.severity === 'error').slice(0, 20);
    return { ok: false, summary: 'simulate', result: { error: 'The model has errors and cannot be simulated', problems: errors.map((d) => `${d.varName ? `${d.varName}: ` : ''}${d.message}`) } };
  }
  const overrides = typeof args.overrides === 'object' && args.overrides && !Array.isArray(args.overrides) ? (args.overrides as Record<string, number>) : undefined;
  const run = compiled.program.run({ overrides });
  let names = stringList(args.variables, 20);
  let note: string | undefined;
  if (!names.length) {
    const stocks = Object.values(model.variables).filter((v) => v.kind === 'stock');
    const pool = stocks.length ? stocks : Object.values(model.variables).filter((v) => v.kind === 'aux' || v.kind === 'flow');
    names = pool.map((v) => v.name).slice(0, 12);
    if (pool.length > 12) note = `Showing 12 of ${pool.length}; ask for others with "variables".`;
  }
  const wanted = new Set(names.map(canonicalName));
  const keys = Object.keys(run.series).filter((k) => wanted.has(canonicalName(k.replace(/\[.*$/, ''))) || wanted.has(canonicalName(k)));
  const unknown = names.filter((n) => !keys.some((k) => canonicalName(k.replace(/\[.*$/, '')) === canonicalName(n) || canonicalName(k) === canonicalName(n)));
  const points = typeof args.points === 'number' ? Math.min(101, Math.max(2, Math.round(args.points))) : 11;
  const series: Record<string, (number | null)[]> = {};
  const summary: Record<string, { initial: number | null; final: number | null; min: number | null; max: number | null }> = {};
  for (const k of keys.slice(0, 40)) {
    const values = run.series[k]!;
    let min = Infinity;
    let max = -Infinity;
    for (const v of values) {
      if (!Number.isFinite(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    series[k] = sample(values, points).map(round);
    summary[k] = { initial: round(values[0] ?? NaN), final: round(values.at(-1) ?? NaN), min: round(min), max: round(max) };
  }
  return {
    ok: !run.error,
    summary: keys.slice(0, 6).join(', ') + (keys.length > 6 ? ', …' : ''),
    result: {
      time: sample(run.time, points).map(round),
      timeUnits: model.settings.timeUnits,
      series,
      summary,
      ...(run.error ? { error: run.error } : {}),
      ...(unknown.length ? { unknownVariables: unknown } : {}),
      ...(run.unknownOverrides?.length ? { unknownOverrides: run.unknownOverrides } : {}),
      ...(note ? { note } : {}),
    },
  };
}

function loops(model: Model, args: Record<string, unknown>): ToolOutcome {
  const a = analyze(model);
  let through: string | undefined;
  if (typeof args.through === 'string' && args.through.trim()) {
    through = a.idOf(canonicalName(args.through));
    if (!through) return { ok: false, summary: 'analyze_loops', result: { error: `Unknown variable "${args.through}"` } };
  }
  const max = typeof args.max === 'number' ? Math.min(100, Math.max(1, Math.round(args.max))) : 20;
  const found = a.loops({ maxLoops: max, through });
  return {
    ok: true,
    summary: String(found.length),
    result: {
      loops: found.map((l) => ({ polarity: l.polarity, variables: l.names })),
      ...(a.lastLoopsTruncated ? { truncated: true } : {}),
    },
  };
}
