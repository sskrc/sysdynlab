import {
  DEFAULT_SIZES,
  canonicalName,
  nameForEquation,
  newId,
  tidyName,
  validateName,
  type Dimension,
  type FlowElement,
  type GraphElement,
  type Model,
  type SketchElement,
  type Variable,
  type VariableKind,
} from '@sysdynlab/model';
import { renameInEquation } from '@sysdynlab/engine';
import { appendTerm, removeTerm } from './terms';

/**
 * Model refactorings shared by the editor (apps/web EditorActions) and the
 * editing API (./apply.ts). They change a plain, mutable copy of the model;
 * callers write the result to the Y.Doc as a patch (see ./patch.ts).
 */

export interface Result {
  ok: boolean;
  /** i18n key, e.g. names.duplicate */
  reason?: string;
}

/** Shape of a sketch element as far as the refactorings need it (the editor measures labels, others use the stored size). */
export type ShapeOf = (el: SketchElement) => { kind: 'rect'; w: number; h: number } | { kind: 'other' };

export const defaultShapeOf: ShapeOf = (el) =>
  el.type === 'stock' ? { kind: 'rect', w: el.w ?? DEFAULT_SIZES.stock.w, h: el.h ?? DEFAULT_SIZES.stock.h } : { kind: 'other' };

export function existingNames(m: Pick<Model, 'variables'>): Set<string> {
  return new Set(Object.values(m.variables).map((v) => canonicalName(v.name)));
}

export function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/** Removes `undefined` fields (they are not stored in the Y.Doc). */
export function clean<T extends object>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/* ------------------------------------------------------------- renames */

function renameRefs(v: Variable, oldName: string, newName: string, opts?: { target: 'subscript' }): Partial<Variable> {
  const re = (text: string) => renameInEquation(text, oldName, newName, opts);
  const p: Partial<Variable> = {};
  const eq = re(v.equation ?? '');
  if (eq !== (v.equation ?? '')) p.equation = eq;
  if (v.initial) {
    const ini = re(v.initial);
    if (ini !== v.initial) p.initial = ini;
  }
  return p;
}

/** Renames a variable and rewrites every reference: equations, scenarios and graphs. */
export function renameVariable(m: Model, varId: string, rawName: string): Result {
  const v = m.variables[varId];
  if (!v) return { ok: false, reason: 'names.notFound' };
  const newName = tidyName(rawName);
  if (newName === v.name) return { ok: true };
  const check = validateName(newName, existingNames(m), v.name);
  if (!check.ok) return { ok: false, reason: check.reason };
  const oldName = v.name;
  v.name = newName;
  if (canonicalName(oldName) === canonicalName(newName)) return { ok: true }; // only case/spacing changed
  for (const other of Object.values(m.variables)) {
    Object.assign(other, renameRefs(other, oldName, newName));
    if (other.elementEquations?.length) {
      let changed = false;
      const ee = other.elementEquations.map((e) => {
        const eq2 = renameInEquation(e.equation, oldName, newName);
        const in2 = e.initial ? renameInEquation(e.initial, oldName, newName) : e.initial;
        if (eq2 !== e.equation || in2 !== e.initial) changed = true;
        return { ...e, equation: eq2, ...(in2 !== undefined ? { initial: in2 } : {}) };
      });
      if (changed) other.elementEquations = ee;
    }
  }
  const oc = canonicalName(oldName);
  const swapKey = (k: string) => {
    const base = k.replace(/\[.*$/, '');
    return canonicalName(base) === oc ? newName + k.slice(base.length) : k;
  };
  for (const sc of Object.values(m.scenarios)) {
    if (!Object.keys(sc.overrides).some((k) => swapKey(k) !== k)) continue;
    sc.overrides = Object.fromEntries(Object.entries(sc.overrides).map(([k, val]) => [swapKey(k), val]));
  }
  // graphs and tables placed on the diagram
  for (const e of Object.values(m.elements)) {
    if (e.type !== 'graph') continue;
    const g = e as GraphElement;
    if (g.xAxis !== undefined && canonicalName(g.xAxis) === oc) g.xAxis = newName;
    if (g.series.some((s) => swapKey(s) !== s)) g.series = g.series.map(swapKey);
  }
  for (const g of Object.values(m.graphs)) {
    if (!g.series.some((s) => swapKey(s.variable) !== s.variable)) continue;
    g.series = g.series.map((s) => ({ ...s, variable: swapKey(s.variable) }));
  }
  return { ok: true };
}

/**
 * Renames a subscript range and every reference to it: variables' LHS subscripts,
 * equations (`x[region]`, `SUM(x[region!])`), element equations and other ranges.
 */
export function renameDimension(m: Model, id: string, rawName: string): Result {
  const d = m.dimensions[id];
  const newName = tidyName(rawName);
  if (!d) return { ok: false, reason: 'names.notFound' };
  if (!newName) return { ok: false, reason: 'names.empty' };
  if (newName === d.name) return { ok: true };
  const oldC = canonicalName(d.name);
  const taken = Object.values(m.dimensions).some((o) => o.id !== id && canonicalName(o.name) === canonicalName(newName));
  if (taken) return { ok: false, reason: 'names.duplicate' };
  const oldName = d.name;
  const swap = (list: string[] | undefined) =>
    list?.map((x) => (canonicalName(x.replace(/!$/, '')) === oldC ? newName + (x.endsWith('!') ? '!' : '') : x));
  const re = (text: string) => renameInEquation(text, oldName, newName, { target: 'subscript' });
  d.name = newName;
  for (const o of Object.values(m.dimensions)) {
    if (o.id === id) continue;
    const p: Partial<Dimension> = {};
    if (o.elements.some((e) => canonicalName(e) === oldC)) p.elements = swap(o.elements);
    if (o.equivalentTo && canonicalName(o.equivalentTo) === oldC) p.equivalentTo = newName;
    if (o.mappings?.some((mp) => canonicalName(mp.to) === oldC)) {
      p.mappings = o.mappings.map((mp) => (canonicalName(mp.to) === oldC ? { ...mp, to: newName } : mp));
    }
    Object.assign(o, p);
  }
  for (const v of Object.values(m.variables)) {
    const p = renameRefs(v, oldName, newName, { target: 'subscript' });
    if (v.subscripts?.some((x) => canonicalName(x) === oldC)) p.subscripts = swap(v.subscripts);
    if (v.elementEquations?.length) {
      const next = v.elementEquations.map((ee) => ({
        ...ee,
        subscripts: swap(ee.subscripts) ?? ee.subscripts,
        equation: re(ee.equation),
        ...(ee.initial ? { initial: re(ee.initial) } : {}),
      }));
      if (JSON.stringify(next) !== JSON.stringify(v.elementEquations)) p.elementEquations = next;
    }
    Object.assign(v, p);
  }
  return { ok: true };
}

/* --------------------------------------------------------------- kinds */

/** Changes the kind of a variable (aux <-> lookup <-> data, aux <-> stock). Flows keep their kind. */
export function setVariableKind(m: Model, varId: string, kind: VariableKind): Result {
  const v = m.variables[varId];
  if (!v || v.kind === kind) return { ok: true };
  const els = Object.values(m.elements).filter((e) => 'varId' in e && e.varId === varId);
  if (v.kind === 'flow' || kind === 'flow') return { ok: false, reason: 'kind.flowFixed' };
  if (v.kind === 'stock') {
    const hasPipes = Object.values(m.elements).some((e) => e.type === 'flow' && els.some((s) => s.id === e.from || s.id === e.to));
    if (hasPipes) return { ok: false, reason: 'kind.stockHasFlows' };
  }
  const p: Partial<Variable> = { kind };
  if (kind === 'stock') {
    p.initial = v.equation;
    p.equation = '';
    p.lookup = undefined;
  } else if (v.kind === 'stock') {
    p.equation = v.initial ?? '';
    p.initial = undefined;
  }
  if ((kind === 'lookup' || kind === 'data') && !v.lookup) {
    p.lookup = { points: kind === 'data' ? [[0, 0], [100, 1]] : [[0, 0], [1, 1]] };
  }
  if (kind === 'lookup' || kind === 'data') p.equation = '';
  m.variables[varId] = clean({ ...v, ...p });
  for (const e of els) {
    if (e.type === 'alias') continue;
    const want = kind === 'stock' ? 'stock' : 'aux';
    if (e.type !== want) {
      const { id, view, x, y, labelPos, style } = e;
      const next = { id, view, x, y, labelPos, style, type: want, varId } as SketchElement;
      if (want === 'stock') Object.assign(next, { w: DEFAULT_SIZES.stock.w, h: DEFAULT_SIZES.stock.h });
      m.elements[id] = clean(next);
    }
  }
  return { ok: true };
}

/* --------------------------------------------------------------- flows */

/** Adds `sign flowName` to a stock's net rate (once). */
export function addStockTerm(m: Model, stockVarId: string, sign: '+' | '-', flowName: string): void {
  const s = m.variables[stockVarId];
  if (!s || s.kind !== 'stock') return;
  s.equation = appendTerm(s.equation ?? '', sign, nameForEquation(flowName));
}

export function removeStockTerm(m: Model, stockVarId: string, flowName: string): void {
  const s = m.variables[stockVarId];
  if (!s || s.kind !== 'stock') return;
  s.equation = removeTerm(s.equation ?? '', flowName);
}

export function isCloudUsed(m: Model, cloudId: string, exceptFlow?: string): boolean {
  return Object.values(m.elements).some((e) => e.type === 'flow' && e.id !== exceptFlow && (e.from === cloudId || e.to === cloudId));
}

/* ------------------------------------------------------------ deletion */

/**
 * Deletes elements/connectors with Vensim-like cascading rules: a variable goes
 * with its last element, aliases and flows of deleted variables go too, flows
 * attached to deleted stocks get clouds, deleted flows leave the stocks'
 * equations, and orphaned clouds and connectors are removed.
 * Returns false when nothing was deleted.
 */
export function deleteItems(m: Model, ids: string[], shapeOf: ShapeOf = defaultShapeOf): boolean {
  const elIds = new Set(ids.filter((id) => m.elements[id]));
  const connIds = new Set(ids.filter((id) => m.connectors[id]));
  // a cloud is the end of a pipe: it is removed only together with its flow(s)
  for (const id of [...elIds]) {
    if (m.elements[id].type !== 'cloud') continue;
    const keptFlow = Object.values(m.elements).some((e) => e.type === 'flow' && !elIds.has(e.id) && (e.from === id || e.to === id));
    if (keptFlow) elIds.delete(id);
  }
  if (!elIds.size && !connIds.size) return false;
  const elements = Object.values(m.elements);
  // variables losing their last (non-alias) element
  const deletedVars = new Set<string>();
  for (const id of elIds) {
    const e = m.elements[id];
    if (!('varId' in e) || e.type === 'alias') continue;
    const remaining = elements.some((o) => o.id !== id && !elIds.has(o.id) && 'varId' in o && o.varId === e.varId && o.type !== 'alias');
    if (!remaining) deletedVars.add(e.varId);
  }
  // aliases of deleted variables
  for (const e of elements) if (e.type === 'alias' && deletedVars.has(e.varId)) elIds.add(e.id);
  // flows of deleted flow variables (in other views)
  for (const e of elements) if (e.type === 'flow' && deletedVars.has(e.varId)) elIds.add(e.id);
  // stocks deleted: attached flows get clouds
  for (const e of elements) {
    if (e.type !== 'flow' || elIds.has(e.id)) continue;
    for (const end of ['from', 'to'] as const) {
      const endEl = m.elements[e[end]];
      if (!endEl || !elIds.has(endEl.id) || endEl.type !== 'stock') continue;
      const shape = shapeOf(endEl);
      let cx = endEl.x;
      let cy = endEl.y;
      if (shape.kind === 'rect') {
        const dxv = e.x - endEl.x;
        const dyv = e.y - endEl.y;
        if (Math.abs(dxv) * shape.h >= Math.abs(dyv) * shape.w) cx = endEl.x + (Math.sign(dxv) * shape.w) / 4;
        else cy = endEl.y + (Math.sign(dyv) * shape.h) / 4;
      }
      const cloudId = newId('e');
      m.elements[cloudId] = { id: cloudId, view: e.view, type: 'cloud', x: round1(cx), y: round1(cy) };
      (m.elements[e.id] as FlowElement)[end] = cloudId;
    }
  }
  // deleted flows: remove from stock equations, orphan clouds
  for (const id of [...elIds]) {
    const e = m.elements[id];
    if (e?.type !== 'flow') continue;
    const fv = m.variables[e.varId];
    for (const end of ['from', 'to'] as const) {
      const endEl = m.elements[e[end]];
      if (!endEl) continue;
      if (endEl.type === 'stock' && fv && !elIds.has(endEl.id)) removeStockTerm(m, endEl.varId, fv.name);
      if (endEl.type === 'cloud') {
        const used = elements.some((o) => o.type === 'flow' && !elIds.has(o.id) && (o.from === endEl.id || o.to === endEl.id));
        if (!used) elIds.add(endEl.id);
      }
    }
  }
  for (const c of Object.values(m.connectors)) if (elIds.has(c.from) || elIds.has(c.to)) connIds.add(c.id);
  for (const id of connIds) delete m.connectors[id];
  for (const id of elIds) delete m.elements[id];
  for (const id of deletedVars) delete m.variables[id];
  return true;
}
