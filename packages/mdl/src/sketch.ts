import {
  DEFAULT_SIZES,
  canonicalName,
  newId,
  type AliasElement,
  type AuxElement,
  type CloudElement,
  type CommentElement,
  type Connector,
  type ElementStyle,
  type FlowElement,
  type GraphDef,
  type GraphElement,
  type IntegrationMethod,
  type LabelPosition,
  type Model,
  type Polarity,
  type SketchElement,
  type StockElement,
  type Variable,
  type View,
} from '@webvensim/model';
import { parseNum, splitSketchFields, unquote } from './scan';
import { vensimToCss } from './colors';
import type { MdlWarning } from './types';

export interface ObjRecord {
  type: 10 | 11 | 12 | 30 | 31;
  id: number;
  name: string;
  x: number;
  y: number;
  /** Vensim half width/height */
  w: number;
  h: number;
  sh: number;
  bits: number;
  hid: number;
  hasf: number;
  tpos: number;
  box?: string;
  fill?: string;
  font?: string;
  /** Text from the following line (comments, IO objects, bitmaps) */
  text?: string;
  line: number;
}

export interface ArrowRecord {
  type: 1;
  id: number;
  from: number;
  to: number;
  shape: number;
  hid: number;
  pol: number;
  thick: number;
  hasf: number;
  dtype: number;
  res: number;
  color: string;
  font: string;
  points: [number, number][];
  line: number;
}

export interface SketchViewRaw {
  name: string;
  objects: ObjRecord[];
  arrows: ArrowRecord[];
  /** objects and arrows in file order */
  order: (ObjRecord | ArrowRecord)[];
}

/** A custom graph (`:GRAPH`) or table (`:TABLE`) definition from the settings tail. */
export interface CustomOutputDef {
  name: string;
  kind: 'graph' | 'table';
  title?: string;
  xAxis?: string;
  /** variable references with labels (`name|label`) removed */
  vars: string[];
  yMin?: number;
  yMax?: number;
  /** shown on a sketch as an output object (then it is not added to the saved graphs) */
  placed?: boolean;
}

export interface SketchParse {
  views: SketchViewRaw[];
  method?: IntegrationMethod;
  graphs: CustomOutputDef[];
}

const SKETCH_START_RE = /^\\{2,3}---\/\/\//;
const SKETCH_END = '///---\\\\\\';

/** Parses everything from the first `\\\---///` marker to the end of the file. */
export function parseSketchSection(text: string, firstLine: number, warnings: MdlWarning[]): SketchParse {
  const lines = text.split('\n');
  const out: SketchParse = { views: [], graphs: [] };
  let view: SketchViewRaw | null = null;
  let i = 0;
  const newView = (name: string) => {
    view = { name, objects: [], arrows: [], order: [] };
    out.views.push(view);
    return view;
  };
  for (; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();
    const lineNo = firstLine + i;
    if (line.startsWith(SKETCH_END)) {
      i++;
      break;
    }
    if (line === '' || SKETCH_START_RE.test(line) || /^V\d+/.test(line)) continue;
    if (line.startsWith('*')) {
      newView(line.slice(1).trim());
      continue;
    }
    if (line.startsWith('$')) continue;
    const m = /^(\d+),/.exec(line);
    if (!m) continue;
    const type = Number(m[1]);
    const v: SketchViewRaw = view ?? newView('');
    if (type === 1) {
      const a = parseArrow(line, lineNo);
      if (a) {
        v.arrows.push(a);
        v.order.push(a);
      }
      continue;
    }
    if (type === 10 || type === 11 || type === 12 || type === 30 || type === 31) {
      const o = parseObject(line, type, lineNo);
      if (!o) continue;
      // comment text / IO object definition / bitmap file name is on the following line
      const hasNextLine = (type === 12 && (o.bits & 12) !== 0) || type === 30 || type === 31;
      if (hasNextLine && i + 1 < lines.length) {
        const next = lines[i + 1];
        const nt = next.trim();
        if (!SKETCH_START_RE.test(nt) && !nt.startsWith(SKETCH_END)) {
          o.text = next.replace(/\s+$/, '');
          i++;
        }
      }
      v.objects.push(o);
      v.order.push(o);
      continue;
    }
  }
  // settings tail: custom graphs/tables, then the `:L<%^E!@` settings
  let graph: CustomOutputDef | null = null;
  for (; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const head = /^:(GRAPH|TABLE)\b\s*(.*)$/i.exec(line);
    if (head) {
      graph = { name: head[2].trim(), kind: head[1].toUpperCase() === 'TABLE' ? 'table' : 'graph', vars: [] };
      out.graphs.push(graph);
      continue;
    }
    if (graph) {
      const gm = /^:([A-Z-]+)\s*(.*)$/i.exec(line);
      if (gm && !line.startsWith(':L<')) {
        const key = gm[1].toUpperCase();
        const val = gm[2].trim();
        if (key === 'TITLE') graph.title = val || undefined;
        else if (key === 'X-AXIS') graph.xAxis = val || undefined;
        else if (key === 'VAR') graph.vars.push(...splitVarList(val));
        else if (key === 'Y-MIN' || key === 'Y-MAX') {
          // one shared axis: the union of the graph/scale/variable level limits
          const n = parseNum(val);
          if (n !== undefined && key === 'Y-MIN') graph.yMin = graph.yMin === undefined ? n : Math.min(graph.yMin, n);
          if (n !== undefined && key === 'Y-MAX') graph.yMax = graph.yMax === undefined ? n : Math.max(graph.yMax, n);
        }
        continue;
      }
      graph = null;
    }
    const sm = /^(\d+):(.*)$/.exec(line);
    if (sm && sm[1] === '15') {
      const first = Number(sm[2].split(',')[0]);
      out.method = methodFromCode(first);
    }
  }
  if (out.views.length === 0 && text.trim() !== '') {
    warnings.push({ code: 'mdl.noViews', message: 'Sketch section contains no views' });
  }
  return out;
}

/**
 * Vensim stores the integration type as the first value of the `15:` settings line.
 * Order follows Vensim's dialog: Euler, RK4 (auto), Difference, RK2 (fixed), RK2 (auto), RK4 (fixed).
 */
export function methodFromCode(code: number): IntegrationMethod {
  switch (code) {
    case 1:
    case 5:
      return 'rk4';
    case 3:
    case 4:
      return 'rk2';
    default:
      return 'euler';
  }
}

export function methodToCode(m: IntegrationMethod): number {
  return m === 'rk4' ? 5 : m === 'rk2' ? 3 : 0;
}

/** Splits `:VAR a|Label A,b[x,y],"c"` into variable references without their labels. */
export function splitVarList(s: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let depth = 0;
  let quoted = false;
  for (const c of s) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === '[') depth++;
    else if (!quoted && c === ']') depth = Math.max(0, depth - 1);
    else if (!quoted && depth === 0 && c === ',') {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  parts.push(cur);
  return parts
    .map((p) => {
      let q = false;
      for (let k = 0; k < p.length; k++) {
        if (p[k] === '"') q = !q;
        else if (p[k] === '|' && !q) return p.slice(0, k);
      }
      return p;
    })
    .map((p) => p.trim())
    .filter(Boolean);
}

function parseObject(line: string, type: ObjRecord['type'], lineNo: number): ObjRecord | null {
  const f = splitSketchFields(line);
  if (f.length < 9) return null;
  const n = (k: number, d = 0) => {
    const v = Number(f[k]);
    return Number.isFinite(v) ? v : d;
  };
  return {
    type,
    id: n(1),
    name: f[2] ?? '',
    x: n(3),
    y: n(4),
    w: n(5),
    h: n(6),
    sh: n(7),
    bits: n(8),
    hid: n(9),
    hasf: n(10),
    tpos: n(11, -1),
    box: f[15],
    fill: f[16],
    font: f[17],
    line: lineNo,
  };
}

function parseArrow(line: string, lineNo: number): ArrowRecord | null {
  const pIdx = line.indexOf('|(');
  const head = pIdx >= 0 ? line.slice(0, pIdx) : line;
  const tail = pIdx >= 0 ? line.slice(pIdx + 1) : '';
  const f = head.split(',');
  if (f.length < 4) return null;
  const n = (k: number) => {
    const v = Number(f[k]);
    return Number.isFinite(v) ? v : 0;
  };
  const points: [number, number][] = [];
  const re = /\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tail))) points.push([Number(m[1]), Number(m[2])]);
  return {
    type: 1,
    id: n(1),
    from: n(2),
    to: n(3),
    shape: n(4),
    hid: n(5),
    pol: n(6),
    thick: n(7),
    hasf: n(8),
    dtype: n(9),
    res: n(10),
    color: f[11] ?? '',
    font: f.slice(12, f.length - 1).join(','),
    points,
    line: lineNo,
  };
}

/* ------------------------------------------------------------------------ */
/* Building model elements                                                   */
/* ------------------------------------------------------------------------ */

export interface BuildContext {
  model: Model;
  /** canonical name -> variable */
  vars: Map<string, Variable>;
  /** canonical names that should be silently skipped (Time, control variables) */
  skip: Set<string>;
  warnings: MdlWarning[];
  viewNameFallback: string;
}

const isValve = (o: ObjRecord | undefined): boolean => !!o && o.type === 11;

function isPipe(a: ArrowRecord, objs: Map<number, ObjRecord>): boolean {
  const from = objs.get(a.from);
  const to = objs.get(a.to);
  if (!isValve(from) && !isValve(to)) return false;
  return a.thick >= 20 || a.shape === 4 || a.shape === 100;
}

/** Source end of a pipe (the stock/cloud the flow comes from) has no arrow head. */
function isSourceEnd(a: ArrowRecord): boolean {
  return a.shape === 100 || (a.shape & 64) !== 0;
}

function labelPosFromTpos(tpos: number): LabelPosition | undefined {
  switch (tpos) {
    case 1:
      return 'bottom';
    case 2:
      return 'left';
    case 3:
      return 'top';
    case 4:
      return 'right';
    default:
      return undefined;
  }
}

function auxShape(sh: number): AuxElement['shape'] {
  switch (sh & 31) {
    case 1:
    case 5:
      return 'circle';
    case 3:
      return 'box';
    case 4:
      return 'diamond';
    default:
      return undefined;
  }
}

/** Splits Vensim font spec `face|size|attrs|color`. */
function parseFont(font: string | undefined): { face?: string; size?: number; attrs: string; color?: string } {
  if (!font) return { attrs: '' };
  const p = font.split('|');
  return { face: p[0] || undefined, size: parseNum(p[1]), attrs: p[2] ?? '', color: p[3] };
}

const isBlack = (c: string | undefined) => c === '#000000';
const isWhite = (c: string | undefined) => c === '#ffffff';
const isGrey = (c: string | undefined) => c === '#808080';

function objStyle(o: ObjRecord, alias = false): ElementStyle | undefined {
  if (!o.hasf) return undefined;
  const s: ElementStyle = {};
  const font = parseFont(o.font);
  if (o.hasf & 2) {
    const c = vensimToCss(font.color);
    if (c && !isBlack(c) && !(alias && isGrey(c))) s.color = c;
  }
  if (!s.color && o.hasf & 1) {
    const c = vensimToCss(o.box);
    if (c && !isBlack(c) && !(alias && isGrey(c))) s.color = c;
  }
  if (o.hasf & 4) {
    const c = vensimToCss(o.fill);
    if (c && !isWhite(c)) s.fill = c;
  }
  if (o.hasf & 8 && font.size && font.size !== 12) s.fontSize = font.size;
  if (o.hasf & 16) {
    if (font.attrs.includes('B')) s.bold = true;
    if (font.attrs.includes('I')) s.italic = true;
  }
  return Object.keys(s).length ? s : undefined;
}

function polarityFromCode(code: number): Polarity | undefined {
  switch (code) {
    case 43:
    case 83: // 'S'
      return '+';
    case 45:
    case 79: // 'O'
      return '-';
    case 63:
      return '?';
    default:
      return undefined;
  }
}

function collinear(a: [number, number], b: [number, number], p: [number, number], tol = 2.5): boolean {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return Math.hypot(p[0] - a[0], p[1] - a[1]) < tol;
  const cross = Math.abs(dx * (p[1] - a[1]) - dy * (p[0] - a[0]));
  return cross / len < tol;
}

/** Removes points that lie on the straight line between their neighbours. */
function significantBends(start: [number, number], pts: [number, number][], end: [number, number]): [number, number][] {
  const out: [number, number][] = [];
  let prev = start;
  for (let k = 0; k < pts.length; k++) {
    const next = k + 1 < pts.length ? pts[k + 1] : end;
    if (!collinear(prev, next, pts[k], 1.5)) {
      out.push(pts[k]);
      prev = pts[k];
    }
  }
  return out;
}

/** Builds views, elements and connectors from the parsed sketch. */
export function buildSketch(sk: SketchParse, ctx: BuildContext): void {
  const { model, vars, warnings } = ctx;
  const primaryDone = new Set<string>(); // var ids that already have a primary (non-alias) element

  // Pre-pass: variables attached to a valve anywhere become flows; such vars never get a plain primary.
  const valveVars = new Set<string>();
  const pairings: Map<number, ObjRecord>[] = [];
  for (const v of sk.views) {
    const pair = pairValves(v);
    pairings.push(pair);
    for (const rec of pair.values()) {
      const variable = vars.get(canonicalName(unquote(rec.name)));
      if (variable && variable.kind !== 'stock') valveVars.add(variable.id);
    }
  }
  for (const id of valveVars) {
    const variable = model.variables[id];
    if (variable && variable.kind === 'aux') variable.kind = 'flow';
  }

  sk.views.forEach((raw, index) => {
    const view: View = {
      id: newId('v'),
      name: raw.name || `${ctx.viewNameFallback} ${index + 1}`.trim(),
      order: index,
    };
    model.views[view.id] = view;
    const objs = new Map<number, ObjRecord>();
    for (const o of raw.objects) objs.set(o.id, o);
    const recToEl = new Map<number, string>();
    const valveVar = pairings[index]; // valve rec id -> var record
    const attachedVarRecs = new Set<number>([...valveVar.values()].map((r) => r.id));
    const put = (el: SketchElement) => {
      model.elements[el.id] = el;
    };

    // 1) clouds and comments, variables (non-flow)
    for (const o of raw.objects) {
      if (o.type === 12) {
        const isCloud = o.name.trim() === '48' && (o.bits & 4) === 0 && (o.bits & 8) === 0;
        if (isCloud) {
          const el: CloudElement = { id: newId('el'), view: view.id, type: 'cloud', x: o.x, y: o.y };
          if (o.w > 0 && o.h > 0 && (o.w !== 10 || o.h !== 8)) {
            el.w = o.w * 2;
            el.h = o.h * 2;
          }
          put(el);
          recToEl.set(o.id, el.id);
          continue;
        }
        if (o.bits & 8) {
          const el = buildIoObject(o, view, sk, ctx);
          if (el) put(el);
          continue;
        }
        let text = o.text ?? (/^\d+$/.test(o.name.trim()) ? '' : unquote(o.name));
        text = text.replace(/\\n/g, '\n');
        if (!text.trim()) continue;
        const shapeBits = o.sh & 31;
        const loopText = /^\s*[RB]\d*\s*[↻↺]?\s*$/i.test(text) || /[↻↺⟳⟲]/.test(text);
        let shape: CommentElement['shape'];
        if (shapeBits === 5 || (loopText && text.trim().length <= 4)) {
          shape = /[↺⟲]/.test(text) ? 'loop-ccw' : 'loop-cw';
          text = text.replace(/[↻↺⟳⟲]/g, '').trim();
        } else if (shapeBits === 3) shape = 'box';
        const el: CommentElement = { id: newId('el'), view: view.id, type: 'comment', x: o.x, y: o.y, text };
        if (shape) el.shape = shape;
        if (o.w > 0) el.w = o.w * 2;
        if (o.h > 0) el.h = o.h * 2;
        const st = objStyle(o);
        if (st) el.style = st;
        put(el);
        recToEl.set(o.id, el.id);
        continue;
      }
      if (o.type === 30 || o.type === 31) {
        warnings.push({ code: 'mdl.image', message: `Image object on view "${view.name}" was skipped`, line: o.line });
        continue;
      }
      if (o.type !== 10 || attachedVarRecs.has(o.id)) continue;
      const cname = canonicalName(unquote(o.name));
      if (ctx.skip.has(cname)) continue;
      let variable = vars.get(cname);
      if (!variable) {
        variable = {
          id: newId('var'),
          name: unquote(o.name).replace(/\s+/g, ' ').trim(),
          kind: 'aux',
          equation: '',
        };
        model.variables[variable.id] = variable;
        vars.set(cname, variable);
        warnings.push({
          code: 'mdl.sketchOnlyVariable',
          message: `Variable "${variable.name}" appears only in the sketch; created without equation`,
          line: o.line,
          varName: variable.name,
        });
      }
      const shadow = (o.bits & 1) === 0;
      const alreadyPrimary = primaryDone.has(variable.id) || valveVars.has(variable.id);
      if (shadow || alreadyPrimary) {
        const el: AliasElement = { id: newId('el'), view: view.id, type: 'alias', varId: variable.id, x: o.x, y: o.y };
        if (o.w > 0) el.w = o.w * 2;
        if (o.h > 0) el.h = o.h * 2;
        const st = objStyle(o, true);
        if (st) el.style = st;
        put(el);
        recToEl.set(o.id, el.id);
        continue;
      }
      primaryDone.add(variable.id);
      if (variable.kind === 'stock') {
        const el: StockElement = { id: newId('el'), view: view.id, type: 'stock', varId: variable.id, x: o.x, y: o.y };
        if (o.w > 0) el.w = o.w * 2;
        if (o.h > 0) el.h = o.h * 2;
        const lp = labelPosFromTpos(o.tpos);
        if (lp) el.labelPos = lp;
        const st = objStyle(o);
        if (st) el.style = st;
        put(el);
        recToEl.set(o.id, el.id);
      } else {
        const el: AuxElement = { id: newId('el'), view: view.id, type: 'aux', varId: variable.id, x: o.x, y: o.y };
        const shape = auxShape(o.sh);
        if (shape) el.shape = shape;
        if (o.w > 0) el.w = o.w * 2;
        if (o.h > 0) el.h = o.h * 2;
        const lp = shape ? labelPosFromTpos(o.tpos) : undefined;
        if (lp) el.labelPos = lp;
        const st = objStyle(o);
        if (st) el.style = st;
        put(el);
        recToEl.set(o.id, el.id);
      }
    }

    // 2) flows (valves)
    const pipesByValve = new Map<number, ArrowRecord[]>();
    for (const a of raw.arrows) {
      if (!isPipe(a, objs)) continue;
      const valveId = isValve(objs.get(a.from)) ? a.from : a.to;
      const list = pipesByValve.get(valveId) ?? [];
      list.push(a);
      pipesByValve.set(valveId, list);
    }
    for (const o of raw.objects) {
      if (o.type !== 11) continue;
      const varRec = valveVar.get(o.id);
      const variable = varRec ? vars.get(canonicalName(unquote(varRec.name))) : undefined;
      if (!variable || variable.kind === 'stock') {
        if (varRec && ctx.skip.has(canonicalName(unquote(varRec.name)))) continue;
        warnings.push({
          code: 'mdl.valveWithoutFlow',
          message: `Valve without a flow variable on view "${view.name}" was skipped`,
          line: o.line,
        });
        continue;
      }
      const pipes = pipesByValve.get(o.id) ?? [];
      let toEnd: ArrowRecord | undefined;
      let fromEnd: ArrowRecord | undefined;
      for (const p of pipes) {
        if (isSourceEnd(p)) {
          if (!fromEnd) fromEnd = p;
          else if (!toEnd) toEnd = p;
        } else if (!toEnd) toEnd = p;
        else if (!fromEnd) fromEnd = p;
      }
      const endRec = (a: ArrowRecord | undefined) => {
        if (!a) return undefined;
        const otherId = a.from === o.id ? a.to : a.from;
        return objs.get(otherId);
      };
      const fromRec = endRec(fromEnd);
      const toRec = endRec(toEnd);
      const ensureEnd = (rec: ObjRecord | undefined, side: -1 | 1): string => {
        if (rec) {
          const existing = recToEl.get(rec.id);
          if (existing) {
            const el = model.elements[existing];
            if (el && (el.type === 'stock' || el.type === 'cloud' || el.type === 'alias')) return existing;
          }
        }
        // create a cloud at the record position or next to the valve
        const horizontalGuess = 60 * side;
        const cloud: CloudElement = {
          id: newId('el'),
          view: view.id,
          type: 'cloud',
          x: rec ? rec.x : o.x + horizontalGuess,
          y: rec ? rec.y : o.y,
        };
        put(cloud);
        if (rec && !recToEl.has(rec.id)) recToEl.set(rec.id, cloud.id);
        return cloud.id;
      };
      const fromId = ensureEnd(fromRec, -1);
      const toId = ensureEnd(toRec, 1);
      const el: FlowElement = {
        id: newId('el'),
        view: view.id,
        type: 'flow',
        varId: variable.id,
        x: o.x,
        y: o.y,
        from: fromId,
        to: toId,
      };
      // label position relative to the valve
      if (varRec) {
        const dx = varRec.x - o.x;
        const dy = varRec.y - o.y;
        let lp: LabelPosition = 'bottom';
        if (Math.abs(dx) < 2 && Math.abs(dy) < 2) lp = 'center';
        else if (Math.abs(dy) >= Math.abs(dx)) lp = dy >= 0 ? 'bottom' : 'top';
        else lp = dx >= 0 ? 'right' : 'left';
        if (lp !== 'bottom') el.labelPos = lp;
        const st = objStyle(varRec);
        if (st) el.style = st;
      }
      // pipe bends
      const fromEl = model.elements[fromId];
      const toEl = model.elements[toId];
      const valvePt: [number, number] = [o.x, o.y];
      const fromBends = fromEnd && fromEl ? significantBends(valvePt, fromEnd.points, [fromEl.x, fromEl.y]) : [];
      const toBends = toEnd && toEl ? significantBends(valvePt, toEnd.points, [toEl.x, toEl.y]) : [];
      const bends = [...fromBends.reverse(), ...toBends];
      if (bends.length) el.points = bends;
      put(el);
      recToEl.set(o.id, el.id);
      if (varRec) recToEl.set(varRec.id, el.id);
      primaryDone.add(variable.id);
    }
    // 3) connectors
    const seen = new Set<string>();
    for (const a of raw.arrows) {
      if (isPipe(a, objs)) continue;
      const from = recToEl.get(a.from);
      const to = recToEl.get(a.to);
      if (!from || !to || from === to) continue;
      const key = `${from}>${to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const c: Connector = { id: newId('c'), view: view.id, from, to };
      const fe = model.elements[from];
      const te = model.elements[to];
      const p = a.points[0];
      if (p && !(p[0] === 0 && p[1] === 0) && fe && te && !collinear([fe.x, fe.y], [te.x, te.y], p)) {
        c.curve = { x: p[0], y: p[1] };
      }
      const pol = polarityFromCode(a.pol);
      if (pol) c.polarity = pol;
      if ((a.dtype & 63) !== 0) c.delay = true;
      if (a.hasf & 1) {
        const col = vensimToCss(a.color);
        if (col && !isBlack(col)) c.color = col;
      }
      model.connectors[c.id] = c;
    }
  });
}

/** Maps valve record id -> attached variable record. */
function pairValves(v: SketchViewRaw): Map<number, ObjRecord> {
  const pair = new Map<number, ObjRecord>();
  const used = new Set<number>();
  const order = v.order;
  for (let k = 0; k < order.length; k++) {
    const o = order[k];
    if (o.type !== 11) continue;
    // Vensim writes the flow variable right after its valve
    for (let j = k + 1; j < order.length && j <= k + 2; j++) {
      const n = order[j];
      if (n.type === 10 && (n.sh & 32) !== 0 && !used.has(n.id)) {
        pair.set(o.id, n);
        used.add(n.id);
        break;
      }
      if (n.type !== 1) break;
    }
  }
  // fallback: nearest unattached word with the "attached" bit
  for (const o of v.objects) {
    if (o.type !== 11 || pair.has(o.id)) continue;
    let best: ObjRecord | undefined;
    let bestD = 80;
    for (const n of v.objects) {
      if (n.type !== 10 || (n.sh & 32) === 0 || used.has(n.id)) continue;
      const d = Math.hypot(n.x - o.x, n.y - o.y);
      if (d < bestD) {
        bestD = d;
        best = n;
      }
    }
    if (best) {
      pair.set(o.id, best);
      used.add(best.id);
    }
  }
  return pair;
}

/* ------------------------------------------------------------------------ */
/* Input/output objects and custom graphs                                    */
/* ------------------------------------------------------------------------ */

/** Display name for a graph's variable reference (`pop`, `"pop"`, `pop[north]`), or undefined if unknown. */
function resolveRef(ref: string, ctx: BuildContext): string | undefined {
  const r = unquote(ref.trim());
  const bi = r.indexOf('[');
  const variable = ctx.vars.get(canonicalName(bi >= 0 ? r.slice(0, bi) : r));
  if (!variable) return undefined;
  if (bi < 0) return variable.name;
  const subs = r
    .slice(bi + 1, r.lastIndexOf(']') > bi ? r.lastIndexOf(']') : undefined)
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  // a whole range (`pop[region]`) shows every element, just like the bare name
  const dims = new Set(Object.values(ctx.model.dimensions).map((d) => canonicalName(d.name)));
  if (!subs.length || subs.every((x) => dims.has(canonicalName(x)))) return variable.name;
  return `${variable.name}[${subs.join(',')}]`;
}

function resolveRefs(refs: string[], owner: string, ctx: BuildContext, line?: number): string[] {
  const out: string[] = [];
  for (const ref of refs) {
    if (ctx.skip.has(canonicalName(unquote(ref)))) continue; // Time, FINAL TIME, ...
    const name = resolveRef(ref, ctx);
    if (name === undefined) {
      ctx.warnings.push({
        code: 'mdl.graphVariable',
        message: `${owner} refers to the unknown variable "${unquote(ref)}"; it was left out`,
        line,
        varName: unquote(ref),
      });
    } else if (!out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * Vensim input/output objects: a slider (tpos 0) sets the slider range of its
 * variable, a custom graph or table (tpos 1) and the output of the Graph/Table
 * workbench tools (tpos 2) become graph elements.
 */
function buildIoObject(o: ObjRecord, view: View, sk: SketchParse, ctx: BuildContext): GraphElement | null {
  const def = o.text?.trim() ?? '';
  const skipped = (what: string): null => {
    ctx.warnings.push({ code: 'mdl.ioObject', message: `${what} on view "${view.name}" was skipped`, line: o.line });
    return null;
  };
  if (!def) return skipped('Empty input/output object');
  const element = (display: GraphElement['display'], series: string[]): GraphElement => ({
    id: newId('el'),
    view: view.id,
    type: 'graph',
    display,
    series,
    x: o.x,
    y: o.y,
    w: o.w > 0 ? Math.max(160, o.w * 2) : DEFAULT_SIZES.graph.w,
    h: o.h > 0 ? Math.max(100, o.h * 2) : DEFAULT_SIZES.graph.h,
  });

  if (o.tpos === 0) {
    // slider `variable,min,max,increment` (the editor shows sliders next to every constant)
    const f = splitSketchFields(def);
    const variable = ctx.vars.get(canonicalName(unquote(f[0] ?? '')));
    const min = parseNum(f[1]);
    const max = parseNum(f[2]);
    const step = parseNum(f[3]);
    if (variable && min !== undefined && max !== undefined && max > min && variable.range?.min === undefined && variable.range?.max === undefined) {
      variable.range = { ...variable.range, min, max };
      if (step !== undefined && step > 0 && variable.range.step === undefined) variable.range.step = step;
    }
    return null;
  }

  if (o.tpos === 1) {
    const g = sk.graphs.find((d) => canonicalName(d.name) === canonicalName(def));
    if (!g) return skipped(`Output object for the undefined custom graph "${def}"`);
    g.placed = true;
    const owner = `${g.kind === 'table' ? 'Table' : 'Graph'} "${g.name}"`;
    const el = element(g.kind, resolveRefs(g.vars, owner, ctx, o.line));
    // like Vensim, an untitled graph shows its name
    el.title = g.title || g.name.replace(/_/g, ' ');
    if (g.kind === 'graph' && g.xAxis && !ctx.skip.has(canonicalName(unquote(g.xAxis)))) {
      const x = resolveRefs([g.xAxis], owner, ctx, o.line)[0];
      if (x) el.xAxis = x;
    }
    if (g.yMin !== undefined) el.yMin = g.yMin;
    if (g.yMax !== undefined) el.yMax = g.yMax;
    return el;
  }

  if (o.tpos === 2) {
    // `variable,tool name` (Graph, Table, Table Time Down, Causes Strip, ...)
    const f = splitSketchFields(def);
    const tool = f.length > 1 ? f.pop()!.trim() : '';
    const ref = f.join(',');
    const display = /table/i.test(tool) ? 'table' : /graph|strip/i.test(tool) ? 'graph' : null;
    if (!display) return skipped(`Output of the "${tool}" tool for "${unquote(ref)}"`);
    const series = resolveRefs([ref], `"${tool}" output`, ctx, o.line);
    return series.length ? element(display, series) : null;
  }
  return skipped('Unsupported input/output object');
}

/** Custom graphs and tables that are not shown on a sketch become saved graphs. */
export function graphsFromSketch(sk: SketchParse, model: Model): void {
  const byName = new Map(Object.values(model.variables).map((v) => [canonicalName(v.name), v.name]));
  const display = (ref: string) => {
    const r = unquote(ref);
    const bi = r.indexOf('[');
    const name = byName.get(canonicalName(bi >= 0 ? r.slice(0, bi) : r));
    return name ? name + (bi >= 0 ? r.slice(bi) : '') : r;
  };
  for (const g of sk.graphs) {
    if (g.placed || !g.vars.length) continue;
    const xAxis = g.kind === 'graph' && g.xAxis && canonicalName(g.xAxis) !== 'time' ? display(g.xAxis) : undefined;
    const def: GraphDef = {
      id: newId('g'),
      name: g.title || g.name,
      kind: g.kind === 'table' ? 'table' : xAxis ? 'scatter' : 'line',
      series: g.vars.map((v) => ({ variable: display(v) })),
    };
    if (xAxis) def.xVariable = xAxis;
    if (g.yMin !== undefined) def.yMin = g.yMin;
    if (g.yMax !== undefined) def.yMax = g.yMax;
    model.graphs[def.id] = def;
  }
}
