import {
  DEFAULT_SIZES,
  canonicalName,
  nameForEquation,
  sortedViews,
  type Connector,
  type Dimension,
  type ElementStyle,
  type FlowElement,
  type GraphElement,
  type LabelPosition,
  type LookupTable,
  type Model,
  type SketchElement,
  type Variable,
} from '@sysdynlab/model';
import { cssToVensim } from './colors';
import { formatLookupBody } from './lookup';
import { fmtNum } from './scan';
import { methodToCode } from './sketch';

const PLACEHOLDER = 'A FUNCTION OF( )';

/** Serializes a model as a Vensim .mdl file (UTF-8). */
export function writeMdl(model: Model): string {
  const out: string[] = ['{UTF-8}'];
  const dims = Object.values(model.dimensions).sort((a, b) => a.name.localeCompare(b.name));
  for (const d of dims) out.push(writeDimension(d));

  const vars = Object.values(model.variables);
  const groups = new Map<string, Variable[]>();
  for (const v of vars) {
    const g = v.group ?? '';
    const list = groups.get(g) ?? [];
    list.push(v);
    groups.set(g, list);
  }
  const groupNames = [...groups.keys()].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
  for (const g of groupNames) {
    if (g) out.push(groupHeader(g, ''));
    const list = groups.get(g)!.sort((a, b) => canonicalName(a.name).localeCompare(canonicalName(b.name)));
    for (const v of list) out.push(writeVariable(v));
  }
  out.push(controlSection(model));
  const outputs = customOutputNames(model);
  out.push(writeSketch(model, outputs));
  out.push(writeSettingsTail(model, outputs));
  return out.join('\n');
}

/* ------------------------------------------------------------------------ */
/* Equations                                                                 */
/* ------------------------------------------------------------------------ */

function cleanDoc(doc: string | undefined): string {
  if (!doc) return '';
  return doc.replace(/\|/g, '¦').replace(/~/g, '∼').split('\n').join('\n\t\t');
}

function cleanUnits(u: string | undefined): string {
  return (u ?? '').replace(/[|~]/g, ' ').trim();
}

function indentExpr(e: string): string {
  return e.trim().split('\n').join('\n\t\t');
}

function unitsWithRange(v: Pick<Variable, 'units' | 'range'>): string {
  const u = cleanUnits(v.units);
  const r = v.range;
  if (!r || (r.min === undefined && r.max === undefined && r.step === undefined)) return u;
  const parts = [r.min !== undefined ? fmtNum(r.min) : '?', r.max !== undefined ? fmtNum(r.max) : '?'];
  if (r.step !== undefined) parts.push(fmtNum(r.step));
  return `${u}${u ? ' ' : ''}[${parts.join(',')}]`;
}

function entry(lhs: string, body: string, units: string, doc: string, supplementary = false): string {
  let s = `${lhs}${body}\n\t~\t${units}\n\t~\t${doc}`;
  if (supplementary) s += '\n\t~\t:SUPPLEMENTARY';
  return `${s}\n\t|\n`;
}

function lhsText(name: string, subscripts: string[] | undefined): string {
  const n = nameForEquation(name);
  return subscripts && subscripts.length ? `${n}[${subscripts.join(',')}]` : n;
}

function exprOr(e: string | undefined): string {
  const t = (e ?? '').trim();
  return t === '' ? PLACEHOLDER : indentExpr(t);
}

function tableText(t: LookupTable): string {
  return `(${formatLookupBody(t)})`;
}

interface DefLike {
  equation: string;
  initial?: string;
  lookup?: LookupTable;
}

const EXTERNAL_DATA_RE = /\bGET[\s_]+(XLS|DIRECT|123|VDF)[\s_]+DATA\b|\bGET[\s_]+DATA[\s_]+AT[\s_]+TIME\b/i;

function defBody(v: Variable, d: DefLike, isMain: boolean): string {
  switch (v.kind) {
    case 'stock':
      return `= INTEG (\n\t${exprOr(d.equation)},\n\t\t${exprOr(d.initial)})`;
    case 'lookup':
      if (d.lookup && d.lookup.points.length) return `(\n\t${formatLookupBody(d.lookup)})`;
      if (d.equation.trim()) return d.lookup || isMain ? `(\n\t${indentExpr(d.equation)})` : `=\n\t${indentExpr(d.equation)}`;
      return `(\n\t${formatLookupBody(d.lookup ?? { points: [] })})`;
    case 'data': {
      const eq = d.equation.trim();
      if (eq) return isMain || EXTERNAL_DATA_RE.test(eq) ? `:=\n\t${indentExpr(eq)}` : `=\n\t${indentExpr(eq)}`;
      if (d.lookup && d.lookup.points.length) return `= WITH LOOKUP (\n\tTime,\n\t\t${tableText(d.lookup)} )`;
      return '';
    }
    default:
      if (d.lookup) return `= WITH LOOKUP (\n\t${exprOr(d.equation)},\n\t\t${tableText(d.lookup)} )`;
      return `=\n\t${exprOr(d.equation)}`;
  }
}

function writeVariable(v: Variable): string {
  const defs: { subs?: string[]; def: DefLike }[] = [{ subs: v.subscripts, def: v }];
  for (const e of v.elementEquations ?? []) defs.push({ subs: e.subscripts, def: e });
  let s = '';
  defs.forEach((d, i) => {
    const lhs = lhsText(v.name, d.subs);
    const body = defBody(v, d.def, i === 0);
    if (i < defs.length - 1) s += `${lhs}${body} ~~|\n`;
    else s += entry(lhs, body, unitsWithRange(v), cleanDoc(v.doc), !!v.supplementary);
  });
  return s;
}

function writeDimension(d: Dimension): string {
  const name = nameForEquation(d.name);
  if (d.equivalentTo) return entry(`${name} <-> `, nameForEquation(d.equivalentTo), '', cleanDoc(d.doc));
  let body = d.elements.join(', ');
  if (d.mappings && d.mappings.length) {
    const maps = d.mappings.map((m) => (m.elements && m.elements.length ? `(${m.to}: ${m.elements.join(', ')})` : m.to));
    body += ` -> ${maps.join(', ')}`;
  }
  return entry(`${name}:`, `\n\t${body}`, '', cleanDoc(d.doc));
}

function groupHeader(name: string, doc: string): string {
  const stars = '********************************************************';
  return `${stars}\n\t.${name.replace(/[|~]/g, ' ')}\n${stars}~\n\t\t${doc}\n\t|\n`;
}

function controlSection(model: Model): string {
  const st = model.settings;
  const u = cleanUnits(st.timeUnits) || 'Month';
  const saveper = st.saveStep === undefined || st.saveStep === st.timeStep ? 'TIME STEP' : fmtNum(st.saveStep);
  return [
    groupHeader('Control', 'Simulation Control Parameters'),
    entry('FINAL TIME  = ', fmtNum(st.finalTime), u, 'The final time for the simulation.'),
    entry('INITIAL TIME  = ', fmtNum(st.initialTime), u, 'The initial time for the simulation.'),
    entry('SAVEPER  = ', `\n        ${saveper}`, `${u} [0,?]`, 'The frequency with which output is stored.'),
    entry('TIME STEP  = ', fmtNum(st.timeStep), `${u} [0,?]`, 'The time step for the simulation.'),
  ].join('\n');
}

/* ------------------------------------------------------------------------ */
/* Sketch                                                                    */
/* ------------------------------------------------------------------------ */

const R = (n: number) => Math.round(n);

function tposOf(lp: LabelPosition | undefined, dflt: number): number {
  switch (lp) {
    case 'bottom':
      return 1;
    case 'left':
      return 2;
    case 'top':
      return 3;
    case 'right':
      return 4;
    case 'center':
      return 0;
    default:
      return dflt;
  }
}

/** Returns `hasf` and the trailing `,box,fill,font` fields for an element style. */
function styleFields(style: ElementStyle | undefined): { hasf: number; tail: string } {
  if (!style) return { hasf: 0, tail: '' };
  let hasf = 0;
  const color = cssToVensim(style.color);
  const fill = cssToVensim(style.fill);
  if (color) hasf |= 1 | 2;
  if (fill) hasf |= 4;
  if (style.fontSize) hasf |= 8;
  if (style.bold || style.italic) hasf |= 16;
  if (!hasf) return { hasf: 0, tail: '' };
  const attrs = `${style.bold ? 'B' : ''}${style.italic ? 'I' : ''}`;
  const font = `|${style.fontSize ? R(style.fontSize) : 12}|${attrs}|${color ?? '0-0-0'}`;
  return { hasf, tail: `,${color ?? '-1--1--1'},${fill ?? '-1--1--1'},${font}` };
}

function textHalfWidth(name: string): number {
  return Math.max(15, Math.round(name.length * 2.9));
}

function sketchName(name: string): string {
  return nameForEquation(name);
}

interface IdAlloc {
  next: number;
}

function writeSketch(model: Model, outputs: Map<string, string>): string {
  const views = sortedViews(model);
  const lines: string[] = [];
  views.forEach((view) => {
    lines.push('\\\\\\---/// Sketch information - do not modify anything except names');
    lines.push('V300  Do not put anything below this section - it will be ignored');
    lines.push(`*${view.name.replace(/[\n\r]/g, ' ')}`);
    lines.push('$192-192-192,0,Times New Roman|12||0-0-0|0-0-0|0-0-255|-1--1--1|-1--1--1|96,96,100,0');
    const els = Object.values(model.elements).filter((e) => e.view === view.id);
    const ids: IdAlloc = { next: 1 };
    /** element id -> record id used when the element is the arrow source / target */
    const srcId = new Map<string, number>();
    const dstId = new Map<string, number>();
    const byId = new Map<string, SketchElement>(els.map((e) => [e.id, e]));
    const nonFlows = els.filter((e) => e.type !== 'flow');
    const flows = els.filter((e): e is FlowElement => e.type === 'flow');
    // assign ids for non-flow elements first (pipes need stock/cloud ids)
    for (const e of nonFlows) {
      const id = ids.next++;
      srcId.set(e.id, id);
      dstId.set(e.id, id);
    }
    for (const e of nonFlows) {
      const line = writeObject(model, e, srcId.get(e.id)!, outputs);
      if (line) lines.push(line);
    }
    for (const f of flows) {
      const variable = model.variables[f.varId];
      if (!variable) continue;
      const toArrow = ids.next++;
      const fromArrow = ids.next++;
      const valveId = ids.next++;
      const varId = ids.next++;
      srcId.set(f.id, varId);
      dstId.set(f.id, valveId);
      const fromEl = byId.get(f.from);
      const toEl = byId.get(f.to);
      const { fromSide, toSide } = splitBends(f, fromEl, toEl);
      const pts = (side: [number, number][], end: SketchElement | undefined) => {
        const list = side.length ? side : end ? [[(f.x + end.x) / 2, (f.y + end.y) / 2] as [number, number]] : [[f.x, f.y] as [number, number]];
        return `${list.length}|${list.map(([x, y]) => `(${R(x)},${R(y)})`).join('|')}|`;
      };
      const toRec = toEl ? dstId.get(toEl.id) : undefined;
      const fromRec = fromEl ? dstId.get(fromEl.id) : undefined;
      if (toRec !== undefined) lines.push(`1,${toArrow},${valveId},${toRec},4,0,0,22,0,0,0,-1--1--1,,${pts(toSide, toEl)}`);
      if (fromRec !== undefined) lines.push(`1,${fromArrow},${valveId},${fromRec},100,0,0,22,0,0,0,-1--1--1,,${pts(fromSide, fromEl)}`);
      const vertical = isVertical(f, fromEl, toEl);
      lines.push(`11,${valveId},0,${R(f.x)},${R(f.y)},6,8,${vertical ? 33 : 34},3,0,0,${vertical ? 4 : 1},0,0,0`);
      const name = sketchName(variable.name);
      const hw = textHalfWidth(variable.name);
      const lp = f.labelPos ?? 'bottom';
      let lx = f.x;
      let ly = f.y;
      if (lp === 'bottom') ly += 16;
      else if (lp === 'top') ly -= 16;
      else if (lp === 'right') lx += hw + 8;
      else if (lp === 'left') lx -= hw + 8;
      const sf = styleFields(f.style);
      lines.push(`10,${varId},${name},${R(lx)},${R(ly)},${hw},8,40,3,0,${sf.hasf},-1,0,0,0${sf.tail}`);
    }
    for (const c of Object.values(model.connectors)) {
      if (c.view !== view.id) continue;
      const line = writeConnector(c, ids.next, srcId, dstId, byId);
      if (line) {
        ids.next++;
        lines.push(line);
      }
    }
  });
  return lines.join('\n');
}

function writeObject(model: Model, e: SketchElement, id: number, outputs: Map<string, string>): string | null {
  const sf = styleFields(e.style);
  switch (e.type) {
    case 'stock': {
      const v = model.variables[e.varId];
      if (!v) return null;
      const hw = R((e.w ?? DEFAULT_SIZES.stock.w) / 2);
      const hh = R((e.h ?? DEFAULT_SIZES.stock.h) / 2);
      return `10,${id},${sketchName(v.name)},${R(e.x)},${R(e.y)},${hw},${hh},3,3,0,${sf.hasf},${tposOf(e.labelPos, 0)},0,0,0${sf.tail}`;
    }
    case 'aux': {
      const v = model.variables[e.varId];
      if (!v) return null;
      const hw = e.w ? R(e.w / 2) : textHalfWidth(v.name);
      const hh = e.h ? R(e.h / 2) : 8;
      const sh = e.shape === 'box' ? 3 : e.shape === 'circle' ? 1 : e.shape === 'diamond' ? 4 : 8;
      const tpos = e.shape && e.shape !== 'none' ? tposOf(e.labelPos, 0) : 0;
      return `10,${id},${sketchName(v.name)},${R(e.x)},${R(e.y)},${hw},${hh},${sh},3,0,${sf.hasf},${tpos},0,0,0${sf.tail}`;
    }
    case 'alias': {
      const v = model.variables[e.varId];
      if (!v) return null;
      const hw = e.w ? R(e.w / 2) : textHalfWidth(v.name);
      const hh = e.h ? R(e.h / 2) : 8;
      return `10,${id},${sketchName(v.name)},${R(e.x)},${R(e.y)},${hw},${hh},8,2,0,3,-1,0,0,0,128-128-128,0-0-0,|12||128-128-128`;
    }
    case 'cloud': {
      const hw = e.w ? R(e.w / 2) : 10;
      const hh = e.h ? R(e.h / 2) : 8;
      return `12,${id},48,${R(e.x)},${R(e.y)},${hw},${hh},0,3,0,0,-1,0,0,0`;
    }
    case 'comment': {
      let text = e.text.replace(/[\r\n]+/g, ' ');
      let sh = 8;
      if (e.shape === 'box') sh = 3;
      else if (e.shape === 'loop-cw') sh = 5;
      else if (e.shape === 'loop-ccw') {
        sh = 5;
        text = `${text} ↺`;
      }
      const hw = R((e.w ?? DEFAULT_SIZES.comment.w) / 2);
      const hh = R((e.h ?? DEFAULT_SIZES.comment.h) / 2);
      return `12,${id},0,${R(e.x)},${R(e.y)},${hw},${hh},${sh},7,0,${sf.hasf},-1,0,0,0${sf.tail}\n${text}`;
    }
    case 'graph': {
      // output object showing the custom graph/table of the same name (see writeSettingsTail)
      const name = outputs.get(e.id);
      if (!name) return null;
      const hw = R((e.w ?? DEFAULT_SIZES.graph.w) / 2);
      const hh = R((e.h ?? DEFAULT_SIZES.graph.h) / 2);
      return `12,${id},0,${R(e.x)},${R(e.y)},${hw},${hh},3,188,0,0,1,0,0,0\n${name}`;
    }
    default:
      return null;
  }
}

function writeConnector(
  c: Connector,
  id: number,
  srcId: Map<string, number>,
  dstId: Map<string, number>,
  byId: Map<string, SketchElement>,
): string | null {
  const from = srcId.get(c.from);
  const to = dstId.get(c.to);
  const fe = byId.get(c.from);
  const te = byId.get(c.to);
  if (from === undefined || to === undefined || !fe || !te) return null;
  const pt = c.curve ?? { x: (fe.x + te.x) / 2, y: (fe.y + te.y) / 2 };
  const pol = c.polarity === '+' ? 43 : c.polarity === '-' ? 45 : c.polarity === '?' ? 63 : 0;
  let hasf = 0;
  const color = cssToVensim(c.color);
  if (color) hasf |= 1;
  let font = '';
  if (pol) {
    hasf |= 2;
    font = `|12||${color ?? '0-0-0'}`;
  }
  const dtype = 64 | (c.delay ? 1 : 0);
  return `1,${id},${from},${to},${c.curve ? 1 : 0},0,${pol},0,${hasf},${dtype},0,${color ?? '-1--1--1'},${font},1|(${R(pt.x)},${R(pt.y)})|`;
}

function isVertical(f: FlowElement, a: SketchElement | undefined, b: SketchElement | undefined): boolean {
  const pts: [number, number][] = [];
  if (f.points && f.points.length) {
    // the segment containing the valve decides
    const all: [number, number][] = [a ? [a.x, a.y] : [f.x, f.y], ...f.points, b ? [b.x, b.y] : [f.x, f.y]];
    const k = closestSegment(all, [f.x, f.y]);
    pts.push(all[k], all[k + 1]);
  } else {
    if (a) pts.push([a.x, a.y]);
    if (b) pts.push([b.x, b.y]);
  }
  if (pts.length < 2) return false;
  return Math.abs(pts[1][1] - pts[0][1]) > Math.abs(pts[1][0] - pts[0][0]);
}

function closestSegment(path: [number, number][], p: [number, number]): number {
  let best = 0;
  let bestD = Infinity;
  for (let k = 0; k + 1 < path.length; k++) {
    const d = distToSegment(p, path[k], path[k + 1]);
    if (d < bestD) {
      bestD = d;
      best = k;
    }
  }
  return best;
}

function distToSegment(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Splits the pipe bend points into the part before and after the valve (both ordered from the valve outward). */
function splitBends(
  f: FlowElement,
  fromEl: SketchElement | undefined,
  toEl: SketchElement | undefined,
): { fromSide: [number, number][]; toSide: [number, number][] } {
  const bends = f.points ?? [];
  if (!bends.length) return { fromSide: [], toSide: [] };
  const path: [number, number][] = [fromEl ? [fromEl.x, fromEl.y] : [f.x, f.y], ...bends, toEl ? [toEl.x, toEl.y] : [f.x, f.y]];
  const k = closestSegment(path, [f.x, f.y]); // valve lies on segment k..k+1
  const before = bends.slice(0, k); // path[1..k]
  const after = bends.slice(k);
  return { fromSide: before.reverse(), toSide: after };
}

/* ------------------------------------------------------------------------ */
/* Settings tail                                                             */
/* ------------------------------------------------------------------------ */

/** Unique Vensim names for the saved graphs and the graphs/tables on the diagram (by id). */
function customOutputNames(model: Model): Map<string, string> {
  const names = new Map<string, string>();
  const used = new Set<string>();
  const add = (id: string, label: string) => {
    const base = label.replace(/[\s,|"]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'Graph';
    let name = base;
    for (let k = 2; used.has(name.toLowerCase()); k++) name = `${base}_${k}`;
    used.add(name.toLowerCase());
    names.set(id, name);
  };
  for (const g of Object.values(model.graphs)) if (g.series.length) add(g.id, g.name);
  for (const view of sortedViews(model)) {
    for (const e of Object.values(model.elements)) {
      if (e.view === view.id && e.type === 'graph') add(e.id, e.title || e.series.join(' '));
    }
  }
  return names;
}

/** Variable reference for `:VAR`/`:X-AXIS` (keeps an optional subscript). */
function outputRef(ref: string): string {
  const bi = ref.indexOf('[');
  return bi < 0 ? nameForEquation(ref) : nameForEquation(ref.slice(0, bi).trim()) + ref.slice(bi);
}

function graphElementDef(e: GraphElement, name: string): string[] {
  const lines = [`:${e.display === 'table' ? 'TABLE' : 'GRAPH'} ${name}`];
  if (e.title) lines.push(`:TITLE ${e.title.replace(/[\r\n]+/g, ' ')}`);
  if (e.display === 'table') {
    lines.push(':PRETTYNUM');
    for (const s of e.series) lines.push(`:VAR ${outputRef(s)}`);
    return lines;
  }
  if (e.xAxis) lines.push(`:X-AXIS ${outputRef(e.xAxis)}`);
  if (e.yMin !== undefined) lines.push(`:Y-MIN ${fmtNum(e.yMin)}`);
  if (e.yMax !== undefined) lines.push(`:Y-MAX ${fmtNum(e.yMax)}`);
  lines.push(':SCALE');
  for (const s of e.series) lines.push(`:VAR ${outputRef(s)}`);
  return lines;
}

function writeSettingsTail(model: Model, outputs: Map<string, string>): string {
  const st = model.settings;
  const lines = ['///---\\\\\\'];
  for (const g of Object.values(model.graphs)) {
    const name = outputs.get(g.id);
    if (!name) continue;
    lines.push(`:${g.kind === 'table' ? 'TABLE' : 'GRAPH'} ${name}`);
    lines.push(`:TITLE ${g.name}`);
    if (g.kind === 'table') {
      lines.push(':PRETTYNUM');
    } else {
      if (g.kind === 'scatter' && g.xVariable) lines.push(`:X-AXIS ${outputRef(g.xVariable)}`);
      if (g.yMin !== undefined) lines.push(`:Y-MIN ${fmtNum(g.yMin)}`);
      if (g.yMax !== undefined) lines.push(`:Y-MAX ${fmtNum(g.yMax)}`);
      lines.push(':SCALE');
    }
    for (const s of g.series) lines.push(`:VAR ${outputRef(s.variable)}`);
  }
  for (const e of Object.values(model.elements)) {
    const name = outputs.get(e.id);
    if (name && e.type === 'graph') lines.push(...graphElementDef(e, name));
  }
  const firstVar = Object.values(model.variables)[0]?.name ?? 'Time';
  lines.push(
    ':L<%^E!@',
    '1:Current.vdf',
    '9:Current',
    `15:${methodToCode(st.method)},0,0,0,0,0`,
    '19:100,0',
    '27:2,',
    '34:0,',
    '4:Time',
    `5:${firstVar}`,
    '35:Date',
    '36:YYYY-MM-DD',
    '37:2000',
    '38:1',
    '39:1',
    '40:2',
    '41:0',
    '42:1',
    `24:${fmtNum(st.initialTime)}`,
    `25:${fmtNum(st.finalTime)}`,
    `26:${fmtNum(st.finalTime)}`,
    '',
  );
  return lines.join('\n');
}
