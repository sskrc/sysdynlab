import {
  ENTITY_COLLECTIONS,
  canonicalName,
  newId,
  sortedViews,
  tidyName,
  validateName,
  type AliasElement,
  type Connector,
  type Dimension,
  type FlowElement,
  type GraphElement,
  type Model,
  type SketchElement,
  type Variable,
  type View,
} from '@webvensim/model';
import { referencedNames } from '@webvensim/engine';
import { placeElements, transformCurvePoint } from './layout';
import {
  OP_NAMES,
  editOptionsSchema,
  opSchemas,
  type EditOp,
  type EditOptions,
  type LinkMode,
  type OpName,
  type OpOf,
} from './ops';
import { diffModels, isEmptyPatch, type ModelPatch } from './patch';
import {
  addStockTerm,
  clean,
  defaultShapeOf,
  deleteItems,
  existingNames,
  isCloudUsed,
  removeStockTerm,
  renameDimension,
  renameVariable,
  round1,
  setVariableKind,
  type ShapeOf,
} from './refactor';

/** An operation could not be applied; nothing of the batch was applied. */
export class EditError extends Error {
  constructor(
    message: string,
    /** index of the failing operation (null: the request itself is invalid) */
    readonly index: number | null = null,
    readonly op?: string,
  ) {
    super(index === null ? message : `ops[${index}]${op ? ` (${op})` : ''}: ${message}`);
    this.name = 'EditError';
  }
}

/** What one operation did. */
export interface OpResult {
  op: OpName;
  /** the variable (or view, dimension, scenario) the operation was about, by its final name */
  name?: string;
  varId?: string;
  /** diagram elements created by the operation */
  elementIds?: string[];
  viewId?: string;
  warnings?: string[];
}

export interface EditResult {
  /** the model after the edit */
  model: Model;
  /** field-level changes to write to the shared document (see ./patch.ts) */
  patch: ModelPatch;
  changed: boolean;
  results: OpResult[];
  /** warnings of all operations and of the automatic diagram updates */
  warnings: string[];
}

export interface ApplyOptions extends EditOptions {
  /** measures stocks for clouds placed by deletions (the editor passes its own) */
  shapeOf?: ShapeOf;
  maxOps?: number;
  /** view (id) for operations that name none, e.g. the one the user is looking at; default: the first view */
  defaultView?: string;
}

const MAX_OPS = 2000;

const REASONS: Record<string, string> = {
  'names.empty': 'The name is empty',
  'names.reserved': 'This name is reserved (Time, INITIAL TIME, FINAL TIME, TIME STEP, SAVEPER)',
  'names.duplicate': 'Another variable already has this name',
  'names.leadingDigit': 'A name cannot start with a digit',
  'names.notFound': 'Not found',
  'kind.flowFixed': 'Flows cannot change their kind, and other variables cannot become flows (delete the variable and add a flow instead)',
  'kind.stockHasFlows': 'Disconnect the flows of this stock first (connectFlow or deleteVariable)',
};

const KIND_LABEL: Record<string, string> = { stock: 'a stock', flow: 'a flow', aux: 'an auxiliary', lookup: 'a lookup', data: 'a data variable' };

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length]!;
}

/** " Did you mean ...?" for a misspelled name. */
function suggest(name: string, candidates: string[]): string {
  const c = canonicalName(name);
  const scored = candidates
    .map((n) => ({ n, d: levenshtein(c, canonicalName(n)) }))
    .filter((x) => x.d <= Math.max(2, Math.floor(c.length / 3)))
    .sort((a, b) => a.d - b.d)
    .slice(0, 3);
  return scored.length ? ` Did you mean ${scored.map((x) => `"${x.n}"`).join(' or ')}?` : '';
}

function issuePath(path: PropertyKey[]): string {
  return path.map((p) => (typeof p === 'number' ? `[${p}]` : `.${String(p)}`)).join('').replace(/^\./, '');
}

/** Validates operations (unknown input) one by one, with readable messages. */
export function parseOps(input: unknown, maxOps = MAX_OPS): EditOp[] {
  if (!Array.isArray(input)) throw new EditError('ops must be an array of operations');
  if (input.length > maxOps) throw new EditError(`Too many operations (at most ${maxOps} per request)`);
  return input.map((raw, i) => {
    const opName = (raw as { op?: unknown } | null)?.op;
    if (typeof opName !== 'string' || !(OP_NAMES as string[]).includes(opName)) {
      throw new EditError(
        `Unknown operation ${JSON.stringify(opName ?? null)}. Known operations: ${OP_NAMES.join(', ')}`,
        i,
      );
    }
    const res = opSchemas[opName as OpName].safeParse(raw);
    if (!res.success) {
      const issue = res.error.issues[0]!;
      const where = issuePath(issue.path);
      throw new EditError(`${where ? `${where}: ` : ''}${issue.message}`, i, opName);
    }
    return res.data as EditOp;
  });
}

/** Mutable copy of the model that the operations change. */
class Draft {
  readonly m: Model;
  /** elements to place automatically when the batch is done */
  readonly pending = new Set<string>();
  /** variables whose equations changed: their arrows are updated */
  readonly touched = new Set<string>();
  /** arrows asked for explicitly (from var id > to var id): never removed by the link update */
  readonly explicitLinks = new Set<string>();
  readonly warnings: string[] = [];

  constructor(
    model: Model,
    private readonly shapeOf: ShapeOf,
    private readonly defaultView?: string,
  ) {
    this.m = structuredClone(model);
    for (const coll of ENTITY_COLLECTIONS) (this.m as unknown as Record<string, object>)[coll] ??= {};
  }

  /* ----------------------------------------------------------- lookups */

  findVar(name: string, what = 'variable'): Variable {
    const byId = this.m.variables[name];
    if (byId) return byId;
    const c = canonicalName(name);
    const v = Object.values(this.m.variables).find((x) => canonicalName(x.name) === c);
    if (!v) {
      throw new Error(`Unknown ${what} "${name}".${suggest(name, Object.values(this.m.variables).map((x) => x.name))}`);
    }
    return v;
  }

  views(): View[] {
    return sortedViews(this.m);
  }

  /** The default view, if it (still) exists. */
  private defaultViewId(): string | undefined {
    return this.defaultView && this.m.views[this.defaultView] ? this.defaultView : undefined;
  }

  /** The view by name or id; the default (or else the first) view without one (created when the model has none). */
  findView(ref?: string): View {
    const views = this.views();
    if (ref === undefined) {
      const preferred = this.defaultViewId();
      if (preferred) return this.m.views[preferred]!;
      if (views.length) return views[0]!;
      const v: View = { id: newId('v'), name: 'View 1', order: 0 };
      this.m.views[v.id] = v;
      return v;
    }
    const v = this.m.views[ref] ?? views.find((x) => x.name.trim().toLowerCase() === ref.trim().toLowerCase());
    if (!v) throw new Error(`Unknown view "${ref}". Views: ${views.map((x) => `"${x.name}"`).join(', ') || 'none'}`);
    return v;
  }

  /** Non-alias elements of a variable (optionally in one view). */
  elementsOf(varId: string, view?: string): SketchElement[] {
    return Object.values(this.m.elements).filter(
      (e) => 'varId' in e && e.varId === varId && e.type !== 'alias' && (view === undefined || e.view === view),
    );
  }

  findDimension(name: string): Dimension {
    const c = canonicalName(name);
    const d = this.m.dimensions[name] ?? Object.values(this.m.dimensions).find((x) => canonicalName(x.name) === c);
    if (!d) throw new Error(`Unknown subscript range "${name}".${suggest(name, Object.values(this.m.dimensions).map((x) => x.name))}`);
    return d;
  }

  /** Canonical names of the variables `text` uses that do not exist. */
  private unknownNames(texts: (string | undefined)[]): string[] {
    const names = existingNames(this.m);
    const dims = new Set(Object.values(this.m.dimensions).flatMap((d) => [canonicalName(d.name), ...d.elements.map(canonicalName)]));
    const out = new Set<string>();
    for (const t of texts) if (t) for (const n of referencedNames(t)) if (!names.has(n) && !dims.has(n)) out.add(n);
    return [...out];
  }

  /* ------------------------------------------------------ element helpers */

  addElement(el: SketchElement, x: number | undefined, y: number | undefined): string {
    if ((x === undefined) !== (y === undefined)) throw new Error('Give both x and y, or neither (automatic placement)');
    const placed = x !== undefined && y !== undefined;
    const e = clean({ ...el, x: placed ? round1(x) : 0, y: placed ? round1(y!) : 0 }) as SketchElement;
    this.m.elements[e.id] = e;
    if (!placed) this.pending.add(e.id);
    return e.id;
  }

  private stockElement(name: string, view: string | undefined, role: string): SketchElement {
    const v = this.findVar(name, 'stock');
    if (v.kind !== 'stock') throw new Error(`${role} "${v.name}" is ${KIND_LABEL[v.kind]}, not a stock`);
    const els = this.elementsOf(v.id, view);
    if (!els.length) {
      const where = view ? ` in view "${this.m.views[view]?.name ?? view}"` : '';
      throw new Error(`Stock "${v.name}" is not drawn${where}`);
    }
    return els[0]!;
  }

  private cloud(view: string): string {
    return this.addElement({ id: newId('e'), view, type: 'cloud', x: 0, y: 0 }, undefined, undefined);
  }

  /** Moves an element; arcs of attached connectors keep their shape. */
  move(el: SketchElement, x: number, y: number) {
    const old = { x: el.x, y: el.y };
    const moved = this.pending.has(el.id) ? null : old;
    el.x = round1(x);
    el.y = round1(y);
    this.pending.delete(el.id);
    if (!moved) return;
    for (const c of Object.values(this.m.connectors)) {
      if (!c.curve || (c.from !== el.id && c.to !== el.id)) continue;
      const a = this.m.elements[c.from];
      const b = this.m.elements[c.to];
      if (!a || !b) continue;
      const oldA = c.from === el.id ? old : a;
      const oldB = c.to === el.id ? old : b;
      const p = transformCurvePoint(c.curve, oldA, oldB, a, b);
      c.curve = { x: round1(p.x), y: round1(p.y) };
    }
  }

  /* -------------------------------------------------------- operations */

  addVariable(op: OpOf<'addVariable'>): OpResult {
    const name = tidyName(op.name);
    const check = validateName(name, existingNames(this.m));
    if (!check.ok) throw new Error(`${REASONS[check.reason!]}: "${name}"`);
    const flowEnds = op.from !== undefined || op.to !== undefined;
    const kind = op.kind ?? (flowEnds ? 'flow' : 'aux');
    if (flowEnds && kind !== 'flow') throw new Error('from/to are only used by flows');
    if (op.initial !== undefined && kind !== 'stock') throw new Error('initial is only used by stocks; put the value of an aux in equation');
    if (op.nonNegative !== undefined && kind !== 'stock') throw new Error('nonNegative is only used by stocks');
    if ((kind === 'lookup' || kind === 'data') && op.equation) {
      throw new Error(`${kind} variables have no equation: give the table in lookup.points (to use a table with an input, add an aux with equation and lookup)`);
    }
    if (op.shape !== undefined && kind !== 'aux' && kind !== 'lookup' && kind !== 'data') throw new Error('shape is only used by auxiliaries');
    const warnings: string[] = [];
    const v: Variable = clean({
      id: newId('x'),
      name,
      kind,
      equation: op.equation ?? '',
      initial: kind === 'stock' ? (op.initial ?? '') : undefined,
      units: op.units,
      doc: op.doc,
      lookup: op.lookup ?? (kind === 'lookup' ? { points: [[0, 0], [1, 1]] } : kind === 'data' ? { points: [[0, 0], [100, 1]] } : undefined),
      subscripts: op.subscripts,
      elementEquations: op.elementEquations,
      range: op.range,
      nonNegative: op.nonNegative,
      group: op.group,
      supplementary: op.supplementary,
    }) as Variable;
    if ((kind === 'lookup' || kind === 'data') && !op.lookup) warnings.push(`No lookup.points given: "${name}" got a placeholder table`);
    if (kind === 'stock' && !op.initial) warnings.push(`Stock "${name}" has no initial value yet`);
    if (kind !== 'stock' && kind !== 'lookup' && kind !== 'data' && !op.equation && !op.elementEquations?.length) {
      warnings.push(`"${name}" has no equation yet`);
    }
    for (const s of op.subscripts ?? []) {
      if (!Object.values(this.m.dimensions).some((d) => canonicalName(d.name) === canonicalName(s))) {
        warnings.push(`Unknown subscript range "${s}" (add it with addDimension)`);
      }
    }
    this.m.variables[v.id] = v;
    this.touched.add(v.id);

    const elementIds: string[] = [];
    let view: View;
    if (kind === 'flow') {
      const pick = (ref: string | null | undefined) => (ref ? this.elementsOf(this.findVar(ref, 'stock').id) : []);
      // the default view when the stocks are drawn there, else where they are
      const preferred = this.defaultViewId();
      const inPreferred = !!preferred && [op.from, op.to].every((ref) => !ref || pick(ref).some((e) => e.view === preferred));
      const hint = op.view ? undefined : inPreferred ? preferred : (pick(op.from)[0] ?? pick(op.to)[0])?.view;
      view = op.view ? this.findView(op.view) : hint ? this.m.views[hint]! : this.findView();
      const from = op.from ? this.stockElement(op.from, view.id, 'from') : null;
      const to = op.to ? this.stockElement(op.to, view.id, 'to') : null;
      if (from && to && from.id === to.id) throw new Error('A flow cannot start and end at the same stock');
      const fromId = from?.id ?? this.cloud(view.id);
      const toId = to?.id ?? this.cloud(view.id);
      if (!from) elementIds.push(fromId);
      if (!to) elementIds.push(toId);
      const id = this.addElement({ id: newId('e'), view: view.id, type: 'flow', varId: v.id, from: fromId, to: toId, x: 0, y: 0, labelPos: 'bottom' }, op.x, op.y);
      elementIds.unshift(id);
      for (const [end, sign] of [
        [from, '-'],
        [to, '+'],
      ] as const) {
        if (end?.type !== 'stock') continue;
        const stock = this.m.variables[(end as { varId: string }).varId]!;
        if (!referencedNames(stock.equation ?? '').includes(canonicalName(name))) addStockTerm(this.m, stock.id, sign, name);
      }
    } else {
      view = this.findView(op.view);
      const type = kind === 'stock' ? 'stock' : 'aux';
      const el = { id: newId('e'), view: view.id, type, varId: v.id, x: 0, y: 0, ...(type === 'aux' && op.shape ? { shape: op.shape } : {}) };
      elementIds.push(this.addElement(el as SketchElement, op.x, op.y));
    }
    return { op: 'addVariable', name, varId: v.id, elementIds, viewId: view.id, ...(warnings.length ? { warnings } : {}) };
  }

  updateVariable(op: OpOf<'updateVariable'>): OpResult {
    const v = this.findVar(op.name);
    const warnings: string[] = [];
    if (op.kind !== undefined && op.kind !== v.kind) {
      const r = setVariableKind(this.m, v.id, op.kind);
      if (!r.ok) throw new Error(`${REASONS[r.reason!] ?? r.reason}: "${v.name}"`);
      this.touched.add(v.id);
    }
    const cur = this.m.variables[v.id]!;
    const fields = ['equation', 'initial', 'units', 'doc', 'lookup', 'subscripts', 'elementEquations', 'range', 'nonNegative', 'group', 'supplementary'] as const;
    for (const f of fields) {
      if (!(f in op) || op[f] === undefined) continue;
      const value = op[f];
      if ((f === 'initial' || f === 'nonNegative') && value !== null && cur.kind !== 'stock') {
        throw new Error(`${f} is only used by stocks ("${cur.name}" is ${KIND_LABEL[cur.kind]})`);
      }
      if (f === 'equation' && value && (cur.kind === 'lookup' || cur.kind === 'data')) {
        throw new Error(`${cur.kind} variables have no equation: change lookup.points instead`);
      }
      if (value === null) {
        if (f === 'equation') (cur as { equation: string }).equation = '';
        else delete (cur as unknown as Record<string, unknown>)[f];
      } else (cur as unknown as Record<string, unknown>)[f] = structuredClone(value);
      if (f === 'equation' || f === 'initial' || f === 'elementEquations') this.touched.add(cur.id);
    }
    if ((cur.kind === 'lookup' || cur.kind === 'data') && !cur.lookup) throw new Error(`"${cur.name}" is ${KIND_LABEL[cur.kind]} and needs a lookup table`);
    this.m.variables[v.id] = clean(cur);
    return { op: 'updateVariable', name: cur.name, varId: cur.id, ...(warnings.length ? { warnings } : {}) };
  }

  renameVariable(op: OpOf<'renameVariable'>): OpResult {
    const v = this.findVar(op.name);
    const r = renameVariable(this.m, v.id, op.newName);
    if (!r.ok) throw new Error(`${REASONS[r.reason!] ?? r.reason}: "${tidyName(op.newName)}"`);
    return { op: 'renameVariable', name: this.m.variables[v.id]!.name, varId: v.id };
  }

  deleteVariable(op: OpOf<'deleteVariable'>): OpResult {
    const v = this.findVar(op.name);
    const ids = Object.values(this.m.elements)
      .filter((e) => 'varId' in e && e.varId === v.id)
      .map((e) => e.id);
    if (ids.length) deleteItems(this.m, ids, this.shapeOf);
    delete this.m.variables[v.id];
    this.touched.delete(v.id);
    const c = canonicalName(v.name);
    const users = Object.values(this.m.variables)
      .filter((o) => [o.equation, o.initial, ...(o.elementEquations ?? []).flatMap((d) => [d.equation, d.initial])].some((t) => t && referencedNames(t).includes(c)))
      .map((o) => o.name);
    const warnings = users.length ? [`"${v.name}" is still used by ${users.map((n) => `"${n}"`).join(', ')}: change their equations`] : [];
    return { op: 'deleteVariable', name: v.name, varId: v.id, ...(warnings.length ? { warnings } : {}) };
  }

  connectFlow(op: OpOf<'connectFlow'>): OpResult {
    const v = this.findVar(op.name, 'flow');
    if (v.kind !== 'flow') throw new Error(`"${v.name}" is ${KIND_LABEL[v.kind]}, not a flow`);
    const flow = this.elementsOf(v.id).find((e): e is FlowElement => e.type === 'flow');
    if (!flow) throw new Error(`Flow "${v.name}" is not drawn`);
    const elementIds: string[] = [];
    for (const end of ['from', 'to'] as const) {
      const target = op[end];
      if (target === undefined) continue;
      const oldId = flow[end];
      const old = this.m.elements[oldId];
      let newEnd: string;
      if (target === null) {
        if (old?.type === 'cloud') continue;
        newEnd = this.cloud(flow.view);
        elementIds.push(newEnd);
      } else {
        const st = this.stockElement(target, flow.view, end);
        if (st.id === oldId) continue;
        if (st.id === flow[end === 'from' ? 'to' : 'from']) throw new Error('A flow cannot start and end at the same stock');
        newEnd = st.id;
      }
      flow[end] = newEnd;
      if (old?.type === 'stock') removeStockTerm(this.m, old.varId, v.name);
      const ne = this.m.elements[newEnd];
      if (ne?.type === 'stock') {
        const stock = this.m.variables[ne.varId]!;
        if (!referencedNames(stock.equation ?? '').includes(canonicalName(v.name))) addStockTerm(this.m, stock.id, end === 'from' ? '-' : '+', v.name);
      }
      if (old?.type === 'cloud' && !isCloudUsed(this.m, old.id, flow.id)) delete this.m.elements[old.id];
      // the valve moves to the middle of the new pipe
      if (!this.pending.has(flow.id) && this.m.elements[flow.from]?.type === 'stock' && this.m.elements[flow.to]?.type === 'stock') this.pending.add(flow.id);
    }
    return { op: 'connectFlow', name: v.name, varId: v.id, ...(elementIds.length ? { elementIds } : {}) };
  }

  addLink(op: OpOf<'addLink'>): OpResult {
    const from = this.findVar(op.from);
    const to = this.findVar(op.to);
    if (from.id === to.id) throw new Error('A variable cannot be linked to itself');
    const targets = this.elementsOf(to.id, op.view ? this.findView(op.view).id : undefined).filter((e) => e.type !== 'cloud');
    const target = targets.find((e) => e.view === this.defaultViewId()) ?? targets[0];
    if (!target) throw new Error(`"${to.name}" is not drawn${op.view ? ` in view "${op.view}"` : ''}`);
    this.explicitLinks.add(`${from.id}>${to.id}`);
    const { connector, created, aliasId } = this.ensureLink(from.id, target, true);
    if (!connector) throw new Error(`"${from.name}" is not drawn in the diagram`);
    if (op.polarity !== undefined) connector.polarity = op.polarity;
    if (op.delay !== undefined) connector.delay = op.delay;
    this.m.connectors[connector.id] = clean(connector);
    if (!created && op.polarity === undefined && op.delay === undefined) {
      return { op: 'addLink', name: to.name, warnings: [`The arrow from "${from.name}" to "${to.name}" already exists`] };
    }
    return { op: 'addLink', name: to.name, ...(aliasId ? { elementIds: [aliasId] } : {}) };
  }

  /**
   * The arrow from (an element of) variable `fromVar` to element `target`,
   * created when missing. A variable drawn only in another view gets an alias
   * (shadow variable) in the target's view.
   */
  ensureLink(fromVar: string, target: SketchElement, createAlias: boolean): { connector: Connector | null; created: boolean; aliasId?: string } {
    const sources = Object.values(this.m.elements).filter(
      (e) => 'varId' in e && e.varId === fromVar && e.view === target.view && e.id !== target.id,
    );
    for (const s of sources) {
      const c = Object.values(this.m.connectors).find((x) => x.from === s.id && x.to === target.id);
      if (c) return { connector: c, created: false };
    }
    let source = sources.find((e) => e.type !== 'alias') ?? sources[0];
    let aliasId: string | undefined;
    if (!source) {
      if (!createAlias || !this.elementsOf(fromVar).length) return { connector: null, created: false };
      const alias: AliasElement = { id: newId('e'), view: target.view, type: 'alias', varId: fromVar, x: 0, y: 0 };
      aliasId = this.addElement(alias, undefined, undefined);
      source = this.m.elements[aliasId]!;
    }
    const c: Connector = { id: newId('c'), view: target.view, from: source.id, to: target.id };
    this.m.connectors[c.id] = c;
    return { connector: c, created: true, aliasId };
  }

  deleteLink(op: OpOf<'deleteLink'>): OpResult {
    const from = this.findVar(op.from);
    const to = this.findVar(op.to);
    let n = 0;
    for (const c of Object.values(this.m.connectors)) {
      const a = this.m.elements[c.from];
      const b = this.m.elements[c.to];
      if (a && b && 'varId' in a && 'varId' in b && a.varId === from.id && b.varId === to.id) {
        delete this.m.connectors[c.id];
        n++;
      }
    }
    this.explicitLinks.delete(`${from.id}>${to.id}`);
    return { op: 'deleteLink', name: to.name, ...(n ? {} : { warnings: [`There is no arrow from "${from.name}" to "${to.name}"`] }) };
  }

  moveVariable(op: OpOf<'moveVariable'>): OpResult {
    const v = this.findVar(op.name);
    const els = this.elementsOf(v.id, op.view ? this.findView(op.view).id : undefined).filter((e) => e.type !== 'cloud');
    const el = els.find((e) => e.view === this.defaultViewId()) ?? els[0];
    if (!el) throw new Error(`"${v.name}" is not drawn${op.view ? ` in view "${op.view}"` : ''}`);
    this.move(el, op.x, op.y);
    return { op: 'moveVariable', name: v.name, varId: v.id };
  }

  moveElement(op: OpOf<'moveElement'>): OpResult {
    const el = this.m.elements[op.elementId];
    if (!el) throw new Error(`Unknown element "${op.elementId}"`);
    this.move(el, op.x, op.y);
    return { op: 'moveElement' };
  }

  deleteElement(op: OpOf<'deleteElement'>): OpResult {
    const el = this.m.elements[op.elementId];
    if (!el) throw new Error(`Unknown element "${op.elementId}"`);
    if (!deleteItems(this.m, [el.id], this.shapeOf)) throw new Error('A cloud is deleted together with its flow');
    for (const id of [...this.touched]) if (!this.m.variables[id]) this.touched.delete(id);
    return { op: 'deleteElement' };
  }

  addComment(op: OpOf<'addComment'>): OpResult {
    const view = this.findView(op.view);
    const id = this.addElement(clean({ id: newId('e'), view: view.id, type: 'comment', text: op.text, shape: op.shape, x: 0, y: 0 }) as SketchElement, op.x, op.y);
    return { op: 'addComment', elementIds: [id], viewId: view.id };
  }

  addGraph(op: OpOf<'addGraph'>): OpResult {
    const view = this.findView(op.view);
    const warnings: string[] = [];
    const names = existingNames(this.m);
    for (const s of [...op.series, ...(op.xAxis ? [op.xAxis] : [])]) {
      if (!names.has(canonicalName(s.replace(/\[.*$/, '')))) warnings.push(`Unknown variable "${s}"`);
    }
    const el: GraphElement = clean({
      id: newId('e'),
      view: view.id,
      type: 'graph',
      display: op.display ?? 'graph',
      series: op.series,
      title: op.title,
      xAxis: op.xAxis,
      x: 0,
      y: 0,
      w: op.w ?? 340,
      h: op.h ?? 210,
    });
    const id = this.addElement(el, op.x, op.y);
    return { op: 'addGraph', elementIds: [id], viewId: view.id, ...(warnings.length ? { warnings } : {}) };
  }

  addView(op: OpOf<'addView'>): OpResult {
    const name = op.name.trim();
    if (this.views().some((v) => v.name.trim().toLowerCase() === name.toLowerCase())) throw new Error(`A view named "${name}" already exists`);
    const order = this.views().reduce((mx, v) => Math.max(mx, v.order), -1) + 1;
    const v: View = { id: newId('v'), name, order };
    this.m.views[v.id] = v;
    return { op: 'addView', name, viewId: v.id };
  }

  renameView(op: OpOf<'renameView'>): OpResult {
    const v = this.findView(op.view);
    const name = op.newName.trim();
    if (this.views().some((o) => o.id !== v.id && o.name.trim().toLowerCase() === name.toLowerCase())) throw new Error(`A view named "${name}" already exists`);
    v.name = name;
    return { op: 'renameView', name, viewId: v.id };
  }

  deleteView(op: OpOf<'deleteView'>): OpResult {
    const v = this.findView(op.view);
    if (this.views().length <= 1) throw new Error('The last view cannot be deleted');
    const ids = Object.values(this.m.elements)
      .filter((e) => e.view === v.id)
      .map((e) => e.id);
    deleteItems(this.m, ids, this.shapeOf);
    for (const c of Object.values(this.m.connectors)) if (c.view === v.id) delete this.m.connectors[c.id];
    delete this.m.views[v.id];
    for (const id of [...this.touched]) if (!this.m.variables[id]) this.touched.delete(id);
    return { op: 'deleteView', name: v.name, viewId: v.id };
  }

  setSettings(op: OpOf<'setSettings'>): OpResult {
    const { op: _, ...patch } = op;
    const next = { ...this.m.settings, ...clean(patch) };
    if (!(next.finalTime > next.initialTime)) throw new Error('finalTime must be greater than initialTime');
    if (next.saveStep !== undefined && next.saveStep < next.timeStep) throw new Error('saveStep cannot be smaller than timeStep');
    this.m.settings = next;
    return { op: 'setSettings' };
  }

  setInfo(op: OpOf<'setInfo'>): OpResult {
    this.m.info = { ...this.m.info, description: op.description };
    return { op: 'setInfo' };
  }

  addDimension(op: OpOf<'addDimension'>): OpResult {
    const name = tidyName(op.name);
    const c = canonicalName(name);
    if (Object.values(this.m.dimensions).some((d) => canonicalName(d.name) === c)) throw new Error(`A subscript range named "${name}" already exists`);
    const seen = new Set<string>();
    for (const e of op.elements) {
      if (seen.has(canonicalName(e))) throw new Error(`Element "${e}" is listed twice`);
      seen.add(canonicalName(e));
    }
    const d: Dimension = clean({ id: newId('d'), name, elements: op.elements.map(tidyName), mappings: op.mappings, equivalentTo: op.equivalentTo, doc: op.doc });
    this.m.dimensions[d.id] = d;
    const warnings = existingNames(this.m).has(c) ? [`A variable is also named "${name}"`] : [];
    return { op: 'addDimension', name, ...(warnings.length ? { warnings } : {}) };
  }

  updateDimension(op: OpOf<'updateDimension'>): OpResult {
    const d = this.findDimension(op.name);
    if (op.newName !== undefined) {
      const r = renameDimension(this.m, d.id, op.newName);
      if (!r.ok) throw new Error(r.reason === 'names.duplicate' ? `A subscript range named "${op.newName}" already exists` : (REASONS[r.reason!] ?? 'Cannot rename'));
    }
    const cur = this.m.dimensions[d.id]!;
    if (op.elements) cur.elements = op.elements.map(tidyName);
    for (const f of ['mappings', 'equivalentTo', 'doc'] as const) {
      if (op[f] === null) delete cur[f];
      else if (op[f] !== undefined) (cur as unknown as Record<string, unknown>)[f] = structuredClone(op[f]);
    }
    this.m.dimensions[d.id] = clean(cur);
    return { op: 'updateDimension', name: cur.name };
  }

  deleteDimension(op: OpOf<'deleteDimension'>): OpResult {
    const d = this.findDimension(op.name);
    delete this.m.dimensions[d.id];
    const c = canonicalName(d.name);
    const users = Object.values(this.m.variables)
      .filter((v) => v.subscripts?.some((s) => canonicalName(s) === c))
      .map((v) => v.name);
    return { op: 'deleteDimension', name: d.name, ...(users.length ? { warnings: [`Still used by ${users.map((n) => `"${n}"`).join(', ')}`] } : {}) };
  }

  setScenario(op: OpOf<'setScenario'>): OpResult {
    const name = op.name.trim();
    const existing = Object.values(this.m.scenarios).find((s) => s.name.trim().toLowerCase() === name.toLowerCase());
    const names = existingNames(this.m);
    const unknown = Object.keys(op.overrides).filter((k) => !names.has(canonicalName(k.replace(/\[.*$/, ''))));
    const id = existing?.id ?? newId('s');
    this.m.scenarios[id] = clean({ id, name, color: op.color ?? existing?.color, overrides: op.overrides, settings: op.settings });
    return { op: 'setScenario', name, ...(unknown.length ? { warnings: unknown.map((k) => `Unknown constant "${k}"`) } : {}) };
  }

  deleteScenario(op: OpOf<'deleteScenario'>): OpResult {
    const name = op.name.trim().toLowerCase();
    const s = Object.values(this.m.scenarios).find((x) => x.name.trim().toLowerCase() === name);
    if (!s) throw new Error(`Unknown scenario "${op.name}"`);
    delete this.m.scenarios[s.id];
    return { op: 'deleteScenario', name: s.name };
  }

  /* -------------------------------------------- automatic diagram updates */

  /** Draws (and with `sync` removes) the arrows of the variables whose equations changed. */
  syncLinks(mode: LinkMode): void {
    if (mode === 'none') return;
    const byName = new Map(Object.values(this.m.variables).map((v) => [canonicalName(v.name), v.id]));
    for (const varId of this.touched) {
      const v = this.m.variables[varId];
      if (!v) continue;
      const deps = new Set<string>();
      for (const t of [v.equation, v.initial, ...(v.elementEquations ?? []).flatMap((d) => [d.equation, d.initial])]) {
        if (!t) continue;
        for (const n of referencedNames(t)) {
          const id = byName.get(n);
          if (id && id !== varId) deps.add(id);
        }
      }
      for (const target of this.elementsOf(varId)) {
        if (target.type === 'cloud') continue;
        // flows into/out of a stock are connected by their pipes
        const piped = new Set<string>();
        if (target.type === 'stock') {
          for (const f of Object.values(this.m.elements)) {
            if (f.type === 'flow' && (f.from === target.id || f.to === target.id)) piped.add(f.varId);
          }
        }
        for (const d of deps) {
          if (piped.has(d)) continue;
          this.ensureLink(d, target, true);
        }
        if (mode !== 'sync') continue;
        for (const c of Object.values(this.m.connectors)) {
          if (c.to !== target.id) continue;
          const src = this.m.elements[c.from];
          if (!src || !('varId' in src)) continue;
          if (deps.has(src.varId) || this.explicitLinks.has(`${src.varId}>${varId}`)) continue;
          delete this.m.connectors[c.id];
          // an alias that only fed this arrow goes too
          if (src.type === 'alias' && !Object.values(this.m.connectors).some((x) => x.from === src.id || x.to === src.id)) delete this.m.elements[src.id];
        }
      }
    }
  }
}

/**
 * Applies editing operations to a copy of `model`. Either all operations are
 * applied or none: an invalid operation throws an EditError that names it.
 * Equations are not required to be valid; compile the result (see
 * ./diagnose.ts) to report problems.
 */
export function applyOps(model: Model, ops: unknown, options: ApplyOptions = {}): EditResult {
  const opts = editOptionsSchema.safeParse({ links: options.links });
  if (!opts.success) throw new EditError('links must be "sync", "add" or "none"');
  const parsed = parseOps(ops, options.maxOps);
  const d = new Draft(model, options.shapeOf ?? defaultShapeOf, options.defaultView);
  const results: OpResult[] = [];
  parsed.forEach((op, i) => {
    try {
      const fn = d[op.op] as (o: EditOp) => OpResult;
      results.push(fn.call(d, op));
    } catch (e) {
      if (e instanceof EditError) throw e;
      throw new EditError(e instanceof Error ? e.message : String(e), i, op.op);
    }
  });
  d.syncLinks(opts.data.links ?? 'sync');
  placeElements(d.m, d.pending);
  const patch = diffModels(model, d.m);
  const warnings = [...d.warnings, ...results.flatMap((r) => r.warnings ?? [])];
  return { model: d.m, patch, changed: !isEmptyPatch(patch), results, warnings };
}
