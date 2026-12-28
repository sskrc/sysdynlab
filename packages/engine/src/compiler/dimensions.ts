import { canonicalName, type Dimension, type Model } from '@sysdynlab/model';
import type { Diagnostic } from '../diagnostics';

export interface DimInfo {
  id: string;
  name: string;
  canonical: string;
  /** canonical element names, expanded */
  elements: string[];
  /** display names of the elements */
  display: string[];
  index: Map<string, number>;
  mappings: { to: string; elements?: string[] }[];
  equivalentTo?: string;
}

export interface DimensionTable {
  dims: Map<string, DimInfo>;
  /** canonical element -> dimensions containing it (declaration order) */
  elementDims: Map<string, DimInfo[]>;
  /** canonical element -> display name */
  elementDisplay: Map<string, string>;
  ordered: DimInfo[];
}

const RANGE_RE = /^\(?\s*(.*?)(\d+)\s*-\s*(.*?)(\d+)\s*\)?$/;

/** Expands `(a1-a5)` into a1..a5. Returns undefined if `s` is not a numeric range. */
export function expandNumericRange(s: string): string[] | undefined {
  const t = s.trim();
  if (!t.startsWith('(') || !t.endsWith(')')) return undefined;
  const m = RANGE_RE.exec(t);
  if (!m) return undefined;
  const [, p1, n1, p2, n2] = m;
  if (p1.trim() !== p2.trim()) return undefined;
  const a = Number(n1);
  const b = Number(n2);
  if (!(b >= a) || b - a > 100000) return undefined;
  const width = n1.length === n2.length && n1.startsWith('0') ? n1.length : 0;
  const out: string[] = [];
  for (let i = a; i <= b; i++) out.push(p1.trim() + String(i).padStart(width, '0'));
  return out;
}

export function buildDimensions(model: Pick<Model, 'dimensions'>, diags: Diagnostic[]): DimensionTable {
  const raw = new Map<string, Dimension>();
  for (const d of Object.values(model.dimensions ?? {})) {
    const c = canonicalName(d.name);
    if (!c) continue;
    if (raw.has(c)) {
      diags.push({
        severity: 'error',
        code: 'sub.duplicateDimension',
        params: { name: d.name },
        message: `Subscript range "${d.name}" is defined more than once`,
      });
      continue;
    }
    raw.set(c, d);
  }

  const dims = new Map<string, DimInfo>();
  const expanding = new Set<string>();

  const expand = (c: string): DimInfo | undefined => {
    const done = dims.get(c);
    if (done) return done;
    const d = raw.get(c);
    if (!d) return undefined;
    if (expanding.has(c)) {
      diags.push({
        severity: 'error',
        code: 'sub.circular',
        params: { name: d.name },
        message: `Subscript range "${d.name}" is defined in terms of itself`,
      });
      return undefined;
    }
    expanding.add(c);
    const elements: string[] = [];
    const display: string[] = [];
    const add = (name: string) => {
      const ec = canonicalName(name);
      if (!ec || elements.includes(ec)) return;
      elements.push(ec);
      display.push(name.trim());
    };
    let source = d.elements ?? [];
    if (!source.length && d.equivalentTo) {
      const eq = expand(canonicalName(d.equivalentTo));
      if (eq) source = eq.display;
    }
    for (const e of source) {
      const range = expandNumericRange(e);
      if (range) {
        range.forEach(add);
        continue;
      }
      const ec = canonicalName(e);
      if (ec !== c && raw.has(ec)) {
        const sub = expand(ec);
        if (sub) sub.display.forEach(add);
        continue;
      }
      add(e);
    }
    expanding.delete(c);
    const info: DimInfo = {
      id: d.id,
      name: d.name,
      canonical: c,
      elements,
      display,
      index: new Map(elements.map((e, i) => [e, i])),
      mappings: (d.mappings ?? []).map((m) => ({
        to: canonicalName(m.to),
        elements: m.elements?.length ? m.elements.map(canonicalName) : undefined,
      })),
      equivalentTo: d.equivalentTo ? canonicalName(d.equivalentTo) : undefined,
    };
    dims.set(c, info);
    return info;
  };

  for (const c of raw.keys()) expand(c);

  const ordered = [...raw.keys()].map((c) => dims.get(c)).filter((d): d is DimInfo => !!d);
  const elementDims = new Map<string, DimInfo[]>();
  const elementDisplay = new Map<string, string>();
  for (const d of ordered) {
    if (!d.elements.length) {
      diags.push({
        severity: 'error',
        code: 'sub.empty',
        params: { name: d.name },
        message: `Subscript range "${d.name}" has no elements`,
      });
    }
    d.elements.forEach((e, i) => {
      const list = elementDims.get(e) ?? [];
      list.push(d);
      elementDims.set(e, list);
      if (!elementDisplay.has(e)) elementDisplay.set(e, d.display[i]);
    });
    for (const m of d.mappings) {
      if (!raw.has(m.to)) {
        diags.push({
          severity: 'warning',
          code: 'sub.unknownDimension',
          params: { name: m.to },
          message: `Subscript range "${d.name}" maps to unknown range "${m.to}"`,
        });
      }
    }
  }
  return { dims, elementDims, elementDisplay, ordered };
}

/**
 * Resolves a dimension name used on the right-hand side to an element, given
 * the bindings of the left-hand side (dimension -> element). Handles
 * subranges, mappings and equivalences.
 */
export function resolveDimension(table: DimensionTable, D: string, binding: Map<string, string>): string | undefined {
  const direct = binding.get(D);
  if (direct !== undefined) return direct;
  const dim = table.dims.get(D);
  if (!dim) return undefined;
  // mappings and equivalences take precedence over plain membership
  for (const [B, e] of binding) {
    const bd = table.dims.get(B);
    if (!bd) continue;
    const i = bd.index.get(e);
    if (i === undefined) continue;
    for (const m of bd.mappings) {
      if (m.to !== D) continue;
      const target = m.elements ? m.elements[i] : dim.elements[i];
      if (target !== undefined && dim.index.has(target)) return target;
    }
    for (const m of dim.mappings) {
      if (m.to !== B) continue;
      const list = m.elements ?? bd.elements;
      const j = list.indexOf(e);
      if (j >= 0 && j < dim.elements.length) return dim.elements[j];
    }
    if (bd.equivalentTo === D || dim.equivalentTo === B) {
      if (i < dim.elements.length) return dim.elements[i];
    }
  }
  // same family: a bound element that belongs to D
  for (const e of binding.values()) if (dim.index.has(e)) return e;
  return undefined;
}
