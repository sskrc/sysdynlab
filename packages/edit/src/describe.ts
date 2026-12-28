import { canonicalName, sortedViews, type LookupTable, type Model } from '@sysdynlab/model';
import { checkSketch, compile, type Diagnostic } from '@sysdynlab/engine';

/** A problem of the model, in a compact form for scripts and AI assistants. */
export interface Problem {
  severity: 'error' | 'warning' | 'info';
  code: string;
  variable?: string;
  field?: string;
  message: string;
}

export interface Diagnosis {
  /** true when the model compiles (it can be simulated) */
  ok: boolean;
  errors: number;
  warnings: number;
  problems: Problem[];
}

export interface DiagnoseOptions {
  /** check units (default true) */
  units?: boolean;
  /** compare the diagram's arrows with the equations (default false) */
  sketch?: boolean;
  /** at most this many problems are listed (default 100); the counts are complete */
  max?: number;
}

function toProblem(d: Diagnostic): Problem {
  return {
    severity: d.severity,
    code: d.code,
    ...(d.varName ? { variable: d.varName } : {}),
    ...(d.field ? { field: d.field } : {}),
    message: d.message,
  };
}

/** Compiles the model and lists its problems (errors first). */
export function diagnose(model: Model, opts: DiagnoseOptions = {}): Diagnosis {
  const res = compile(model, { units: opts.units ?? true });
  const all = [...res.diagnostics, ...(opts.sketch ? checkSketch(model) : [])];
  const rank = { error: 0, warning: 1, info: 2 } as const;
  all.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return {
    ok: !!res.program,
    errors: all.filter((d) => d.severity === 'error').length,
    warnings: all.filter((d) => d.severity === 'warning').length,
    problems: all.slice(0, opts.max ?? 100).map(toProblem),
  };
}

export interface VariableSummary {
  name: string;
  kind: string;
  equation?: string;
  initial?: string;
  units?: string;
  doc?: string;
  subscripts?: string[];
  elementEquations?: { subscripts: string[]; equation: string; initial?: string }[];
  lookup?: LookupTable | { points: number; xRange: [number, number] };
  range?: { min?: number; max?: number; step?: number };
  nonNegative?: boolean;
  /** flows: the stocks at the ends of the pipe (null = cloud) */
  from?: string | null;
  to?: string | null;
  /** views the variable is drawn in (omitted: the first view only); [] = not drawn */
  views?: string[];
}

export interface ModelSummary {
  description?: string;
  settings: Model['settings'];
  views: { id: string; name: string }[];
  dimensions: { name: string; elements: string[] }[];
  variables: VariableSummary[];
  scenarios: { name: string; overrides: Record<string, number> }[];
}

const KIND_ORDER: Record<string, number> = { stock: 0, flow: 1, aux: 2, lookup: 3, data: 4 };

/**
 * The model without diagram geometry: what a script or an AI needs to
 * understand and edit it (variables by name, flows with their stocks).
 */
export function describeModel(model: Model): ModelSummary {
  const views = sortedViews(model);
  const firstView = views[0]?.id;
  const viewName = new Map(views.map((v) => [v.id, v.name]));
  const drawnIn = new Map<string, Set<string>>();
  const flowEnds = new Map<string, { from: string | null; to: string | null }>();
  for (const e of Object.values(model.elements)) {
    if (!('varId' in e) || e.type === 'alias') continue;
    if (!drawnIn.has(e.varId)) drawnIn.set(e.varId, new Set());
    drawnIn.get(e.varId)!.add(e.view);
    if (e.type === 'flow' && !flowEnds.has(e.varId)) {
      const end = (id: string) => {
        const el = model.elements[id];
        return el?.type === 'stock' ? (model.variables[el.varId]?.name ?? null) : null;
      };
      flowEnds.set(e.varId, { from: end(e.from), to: end(e.to) });
    }
  }
  const variables = Object.values(model.variables)
    .sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || canonicalName(a.name).localeCompare(canonicalName(b.name)))
    .map((v) => {
      const s: VariableSummary = { name: v.name, kind: v.kind };
      if (v.kind !== 'lookup' && v.kind !== 'data') s.equation = v.equation;
      if (v.kind === 'stock') s.initial = v.initial ?? '';
      if (v.units) s.units = v.units;
      if (v.doc) s.doc = v.doc;
      if (v.subscripts?.length) s.subscripts = v.subscripts;
      if (v.elementEquations?.length) {
        s.elementEquations = v.elementEquations.map((d) => ({ subscripts: d.subscripts, equation: d.equation, ...(d.initial ? { initial: d.initial } : {}) }));
      }
      if (v.lookup) {
        const pts = v.lookup.points;
        s.lookup = pts.length <= 50 ? v.lookup : { points: pts.length, xRange: [pts[0]?.[0] ?? 0, pts.at(-1)?.[0] ?? 0] };
      }
      if (v.range) s.range = v.range;
      if (v.nonNegative) s.nonNegative = true;
      const ends = flowEnds.get(v.id);
      if (ends) Object.assign(s, ends);
      const vs = drawnIn.get(v.id);
      if (!vs) s.views = [];
      else if (vs.size !== 1 || !vs.has(firstView ?? '')) s.views = [...vs].map((id) => viewName.get(id) ?? id);
      return s;
    });
  return {
    ...(model.info?.description ? { description: model.info.description } : {}),
    settings: model.settings,
    views: views.map((v) => ({ id: v.id, name: v.name })),
    dimensions: Object.values(model.dimensions).map((d) => ({ name: d.name, elements: d.elements })),
    variables,
    scenarios: Object.values(model.scenarios).map((s) => ({ name: s.name, overrides: s.overrides })),
  };
}
