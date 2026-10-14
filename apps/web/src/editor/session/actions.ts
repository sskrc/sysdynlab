import * as Y from 'yjs';
import {
  DEFAULT_SIZES,
  ENTITY_COLLECTIONS,
  canonicalName,
  deleteEntity,
  getEntity,
  getCollection,
  getInfoMap,
  getSettingsMap,
  nameForEquation,
  newId,
  patchEntity,
  putEntity,
  tidyName,
  uniqueName,
  validateName,
  type Connector,
  type Dimension,
  type EntityCollection,
  type EntityTypeMap,
  type FlowElement,
  type GraphElement,
  type GraphDef,
  type Model,
  type Scenario,
  type SimSettings,
  type SketchElement,
  type Variable,
  type VariableKind,
  type View,
} from '@webvensim/model';
import { renameInEquation } from '@webvensim/engine';
import i18n from '@/i18n';
import { elementGeometry, transformCurvePoint, type Pt } from '../canvas/geometry';
import { appendTerm, removeTerm } from './equationText';
import type { CollabSession } from './collab';

/** Transaction origin of local edits (tracked by the per-user undo manager). */
export const LOCAL_ORIGIN = { source: 'local' };
/** Origin of automatic fix-ups that must not be undoable (e.g. creating the first view). */
const SYSTEM_ORIGIN = { source: 'system' };

export type FlowEnd = { elementId: string } | { x: number; y: number };

export interface ClipboardData {
  kind: 'webvensim/clipboard';
  version: 1;
  elements: SketchElement[];
  connectors: Connector[];
  variables: Variable[];
}

export interface Result {
  ok: boolean;
  reason?: string;
}

const VAR_ELEMENT_TYPES = new Set(['stock', 'aux', 'flow']);

export class EditorActions {
  readonly undoManager: Y.UndoManager;
  private undoListeners = new Set<() => void>();

  constructor(private readonly session: CollabSession) {
    const doc = session.doc;
    const scope: Y.Map<unknown>[] = [
      getSettingsMap(doc),
      getInfoMap(doc),
      ...ENTITY_COLLECTIONS.map((c) => getCollection(doc, c) as unknown as Y.Map<unknown>),
    ];
    this.undoManager = new Y.UndoManager(scope, {
      trackedOrigins: new Set([LOCAL_ORIGIN]),
      captureTimeout: 10 * 60 * 1000,
    });
    const emit = () => this.undoListeners.forEach((l) => l());
    this.undoManager.on('stack-item-added', emit);
    this.undoManager.on('stack-item-popped', emit);
    this.undoManager.on('stack-cleared', emit);
  }

  get model(): Model {
    return this.session.store.getModel();
  }

  get readOnly(): boolean {
    return this.session.readOnly;
  }

  /* ---------------------------------------------------------------- core */

  /** Runs `fn` in one transaction. Each call is a separate undo step unless `merge`. */
  transact(fn: () => void, merge = false): void {
    if (this.session.readOnly) return;
    if (!merge) this.undoManager.stopCapturing();
    this.session.doc.transact(fn, LOCAL_ORIGIN);
  }

  /** Marks the end of an undo step (e.g. after a drag). */
  endStep(): void {
    this.undoManager.stopCapturing();
  }

  undo(): void {
    this.undoManager.undo();
  }

  redo(): void {
    this.undoManager.redo();
  }

  canUndo(): boolean {
    return this.undoManager.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.undoManager.redoStack.length > 0;
  }

  onUndoChange(l: () => void): () => void {
    this.undoListeners.add(l);
    return () => this.undoListeners.delete(l);
  }

  private put<C extends EntityCollection>(coll: C, entity: EntityTypeMap[C]) {
    putEntity(this.session.doc, coll, entity);
  }

  private patch<C extends EntityCollection>(coll: C, id: string, patch: Partial<EntityTypeMap[C]>) {
    patchEntity(this.session.doc, coll, id, patch);
  }

  private del(coll: EntityCollection, id: string) {
    deleteEntity(this.session.doc, coll, id);
  }

  existingNames(): Set<string> {
    return new Set(Object.values(this.model.variables).map((v) => canonicalName(v.name)));
  }

  private defaultName(kind: VariableKind | 'flow'): string {
    const key = kind === 'stock' ? 'stock' : kind === 'flow' ? 'flow' : kind === 'lookup' ? 'lookup' : 'aux';
    return uniqueName(i18n.t(`defaults.${key}`), this.existingNames());
  }

  /* ---------------------------------------------------------- variables */

  createVariable(
    kind: 'stock' | 'aux',
    view: string,
    x: number,
    y: number,
    name?: string,
  ): { varId: string; elementId: string } {
    const varId = newId('x');
    const elementId = newId('e');
    this.transact(() => {
      const v: Variable = {
        id: varId,
        name: name ? uniqueName(tidyName(name), this.existingNames()) : this.defaultName(kind),
        kind,
        equation: '',
      };
      if (kind === 'stock') v.initial = '';
      this.put('variables', v);
      this.put('elements', { id: elementId, view, type: kind, varId, x, y } as SketchElement);
    });
    return { varId, elementId };
  }

  updateVariable(varId: string, patch: Partial<Variable>): void {
    this.transact(() => this.patch('variables', varId, patch));
  }

  /** Renames a variable and rewrites every equation that references it. */
  renameVariable(varId: string, rawName: string): Result {
    const v = this.model.variables[varId];
    if (!v) return { ok: false, reason: 'names.notFound' };
    const newName = tidyName(rawName);
    if (newName === v.name) return { ok: true };
    const check = validateName(newName, this.existingNames(), v.name);
    if (!check.ok) return { ok: false, reason: check.reason };
    const oldName = v.name;
    this.transact(() => {
      this.patch('variables', varId, { name: newName });
      if (canonicalName(oldName) === canonicalName(newName)) return; // only case/spacing changed
      for (const other of Object.values(this.model.variables)) {
        const p: Partial<Variable> = {};
        const eq = renameInEquation(other.equation ?? '', oldName, newName);
        if (eq !== (other.equation ?? '')) p.equation = eq;
        if (other.initial) {
          const ini = renameInEquation(other.initial, oldName, newName);
          if (ini !== other.initial) p.initial = ini;
        }
        if (other.elementEquations?.length) {
          let changed = false;
          const ee = other.elementEquations.map((e) => {
            const eq2 = renameInEquation(e.equation, oldName, newName);
            const in2 = e.initial ? renameInEquation(e.initial, oldName, newName) : e.initial;
            if (eq2 !== e.equation || in2 !== e.initial) changed = true;
            return { ...e, equation: eq2, ...(in2 !== undefined ? { initial: in2 } : {}) };
          });
          if (changed) p.elementEquations = ee;
        }
        if (Object.keys(p).length) this.patch('variables', other.id, p);
      }
      const oc = canonicalName(oldName);
      for (const sc of Object.values(this.model.scenarios)) {
        const keys = Object.keys(sc.overrides);
        if (!keys.some((k) => canonicalName(k.replace(/\[.*$/, '')) === oc)) continue;
        const overrides: Record<string, number> = {};
        for (const [k, val] of Object.entries(sc.overrides)) {
          const base = k.replace(/\[.*$/, '');
          overrides[canonicalName(base) === oc ? newName + k.slice(base.length) : k] = val;
        }
        this.patch('scenarios', sc.id, { overrides });
      }
      // graphs and tables placed on the diagram
      for (const e of Object.values(this.model.elements)) {
        if (e.type !== 'graph') continue;
        const xRenamed = e.xAxis !== undefined && canonicalName(e.xAxis) === oc;
        if (!xRenamed && !e.series.some((s) => canonicalName(s.replace(/\[.*$/, '')) === oc)) continue;
        this.patch('elements', e.id, {
          series: e.series.map((s) => {
            const base = s.replace(/\[.*$/, '');
            return canonicalName(base) === oc ? newName + s.slice(base.length) : s;
          }),
          ...(xRenamed ? { xAxis: newName } : {}),
        } as Partial<GraphElement>);
      }
      for (const g of Object.values(this.model.graphs)) {
        if (!g.series.some((s) => canonicalName(s.variable.replace(/\[.*$/, '')) === oc)) continue;
        this.patch('graphs', g.id, {
          series: g.series.map((s) => {
            const base = s.variable.replace(/\[.*$/, '');
            return canonicalName(base) === oc ? { ...s, variable: newName + s.variable.slice(base.length) } : s;
          }),
        });
      }
    });
    return { ok: true };
  }

  /** Changes the kind of a variable (aux <-> lookup <-> data, aux <-> stock). */
  setVariableKind(varId: string, kind: VariableKind): Result {
    const v = this.model.variables[varId];
    if (!v || v.kind === kind) return { ok: true };
    const els = Object.values(this.model.elements).filter((e) => 'varId' in e && e.varId === varId);
    if (v.kind === 'flow' || kind === 'flow') return { ok: false, reason: 'kind.flowFixed' };
    if (v.kind === 'stock') {
      const hasPipes = Object.values(this.model.elements).some(
        (e) => e.type === 'flow' && els.some((s) => s.id === e.from || s.id === e.to),
      );
      if (hasPipes) return { ok: false, reason: 'kind.stockHasFlows' };
    }
    this.transact(() => {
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
      this.patch('variables', varId, p);
      for (const e of els) {
        if (e.type === 'alias') continue;
        const want = kind === 'stock' ? 'stock' : 'aux';
        if (e.type !== want) {
          const { id, view, x, y, labelPos, style } = e;
          const next = { id, view, x, y, labelPos, style, type: want, varId } as SketchElement;
          if (want === 'stock') Object.assign(next, { w: DEFAULT_SIZES.stock.w, h: DEFAULT_SIZES.stock.h });
          this.put('elements', JSON.parse(JSON.stringify(next)) as SketchElement);
        }
      }
    });
    return { ok: true };
  }

  /* -------------------------------------------------------------- flows */

  private shapeOf(el: SketchElement) {
    const name = 'varId' in el ? this.model.variables[el.varId]?.name : undefined;
    return elementGeometry(el, name).shape;
  }

  createFlow(view: string, from: FlowEnd, to: FlowEnd): { varId: string; elementId: string } | null {
    const m = this.model;
    const fromEl = 'elementId' in from ? m.elements[from.elementId] : undefined;
    const toEl = 'elementId' in to ? m.elements[to.elementId] : undefined;
    if (fromEl && fromEl.id === toEl?.id) return null;
    let a: Pt = fromEl ? { x: fromEl.x, y: fromEl.y } : { x: (from as Pt).x, y: (from as Pt).y };
    let b: Pt = toEl ? { x: toEl.x, y: toEl.y } : { x: (to as Pt).x, y: (to as Pt).y };
    const horizontal = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
    // snap free (cloud) ends so that pipes are straight
    if (!toEl) b = horizontal ? { x: b.x, y: a.y } : { x: a.x, y: b.y };
    if (!fromEl && toEl) a = horizontal ? { x: a.x, y: b.y } : { x: b.x, y: a.y };
    if (Math.hypot(b.x - a.x, b.y - a.y) < 30) return null;
    const valve = horizontal ? { x: (a.x + b.x) / 2, y: a.y } : { x: a.x, y: (a.y + b.y) / 2 };
    if (fromEl?.type === 'stock' && toEl?.type === 'stock') {
      // valve in the middle of the gap between the stocks
      const sa = this.shapeOf(fromEl);
      const sb = this.shapeOf(toEl);
      if (horizontal && sa.kind === 'rect' && sb.kind === 'rect') {
        const left = a.x < b.x ? a.x + sa.w / 2 : a.x - sa.w / 2;
        const right = a.x < b.x ? b.x - sb.w / 2 : b.x + sb.w / 2;
        valve.x = (left + right) / 2;
        if (Math.abs(a.y - b.y) <= Math.min(sa.h, sb.h) / 2 - 4) valve.y = (Math.max(a.y - sa.h / 2, b.y - sb.h / 2) + Math.min(a.y + sa.h / 2, b.y + sb.h / 2)) / 2;
      } else if (!horizontal && sa.kind === 'rect' && sb.kind === 'rect') {
        const top = a.y < b.y ? a.y + sa.h / 2 : a.y - sa.h / 2;
        const bottom = a.y < b.y ? b.y - sb.h / 2 : b.y + sb.h / 2;
        valve.y = (top + bottom) / 2;
      }
    }
    const varId = newId('x');
    const elementId = newId('e');
    this.transact(() => {
      let fromId = fromEl?.id;
      let toId = toEl?.id;
      if (!fromId) {
        fromId = newId('e');
        this.put('elements', { id: fromId, view, type: 'cloud', x: a.x, y: a.y });
      }
      if (!toId) {
        toId = newId('e');
        this.put('elements', { id: toId, view, type: 'cloud', x: b.x, y: b.y });
      }
      const name = this.defaultName('flow');
      this.put('variables', { id: varId, name, kind: 'flow', equation: '' });
      this.put('elements', {
        id: elementId,
        view,
        type: 'flow',
        varId,
        x: valve.x,
        y: valve.y,
        from: fromId,
        to: toId,
        labelPos: horizontal ? 'bottom' : 'right',
      });
      if (fromEl?.type === 'stock') this.addStockTerm(fromEl.varId, '-', name);
      if (toEl?.type === 'stock') this.addStockTerm(toEl.varId, '+', name);
    });
    return { varId, elementId };
  }

  /** Live value of a variable (sees earlier writes of the current transaction). */
  private liveVariable(id: string): Variable | undefined {
    return getEntity(this.session.doc, 'variables', id);
  }

  private addStockTerm(stockVarId: string, sign: '+' | '-', flowName: string) {
    const s = this.liveVariable(stockVarId);
    if (!s || s.kind !== 'stock') return;
    this.patch('variables', stockVarId, { equation: appendTerm(s.equation ?? '', sign, nameForEquation(flowName)) });
  }

  private removeStockTerm(stockVarId: string, flowName: string) {
    const s = this.liveVariable(stockVarId);
    if (!s || s.kind !== 'stock') return;
    const eq = removeTerm(s.equation ?? '', flowName);
    if (eq !== s.equation) this.patch('variables', stockVarId, { equation: eq });
  }

  /** Connects the `end` of a flow pipe to another stock/cloud (or a new cloud at a point). */
  reconnectFlow(flowElementId: string, end: 'from' | 'to', target: FlowEnd): Result {
    const m = this.model;
    const flow = m.elements[flowElementId];
    if (!flow || flow.type !== 'flow') return { ok: false };
    const flowVar = m.variables[flow.varId];
    const oldId = flow[end];
    const other = flow[end === 'from' ? 'to' : 'from'];
    if ('elementId' in target) {
      const t = m.elements[target.elementId];
      if (!t || (t.type !== 'stock' && t.type !== 'cloud') || t.id === other || t.id === oldId) return { ok: false };
    }
    this.transact(() => {
      const old = this.model.elements[oldId];
      let newId_: string;
      if ('elementId' in target) newId_ = target.elementId;
      else {
        newId_ = newId('e');
        this.put('elements', { id: newId_, view: flow.view, type: 'cloud', x: target.x, y: target.y });
      }
      this.patch('elements', flowElementId, { [end]: newId_ } as Partial<FlowElement>);
      if (flowVar) {
        if (old?.type === 'stock') this.removeStockTerm(old.varId, flowVar.name);
        const t = this.model.elements[newId_];
        if (t?.type === 'stock') this.addStockTerm(t.varId, end === 'from' ? '-' : '+', flowVar.name);
      }
      if (old?.type === 'cloud' && !this.isCloudUsed(old.id, flowElementId)) this.del('elements', old.id);
    });
    return { ok: true };
  }

  private isCloudUsed(cloudId: string, exceptFlow?: string): boolean {
    return Object.values(this.model.elements).some(
      (e) => e.type === 'flow' && e.id !== exceptFlow && (e.from === cloudId || e.to === cloudId),
    );
  }

  /* --------------------------------------------------------- connectors */

  canConnect(fromId: string, toId: string): boolean {
    const m = this.model;
    const a = m.elements[fromId];
    const b = m.elements[toId];
    if (!a || !b || a.id === b.id || a.view !== b.view) return false;
    if (!['stock', 'aux', 'flow', 'alias'].includes(a.type)) return false;
    if (!['stock', 'aux', 'flow'].includes(b.type)) return false;
    if ('varId' in a && 'varId' in b && a.varId === b.varId) return false;
    return !Object.values(m.connectors).some((c) => c.from === fromId && c.to === toId);
  }

  createConnector(fromId: string, toId: string, curve?: Pt): string | null {
    if (!this.canConnect(fromId, toId)) return null;
    const a = this.model.elements[fromId];
    const id = newId('c');
    this.transact(() => {
      const c: Connector = { id, view: a.view, from: fromId, to: toId };
      if (curve) c.curve = { x: Math.round(curve.x * 10) / 10, y: Math.round(curve.y * 10) / 10 };
      this.put('connectors', c);
    });
    return id;
  }

  updateConnector(id: string, patch: Partial<Connector>, merge = false): void {
    this.transact(() => this.patch('connectors', id, patch), merge);
  }

  /* ------------------------------------------------------------ elements */

  createAlias(view: string, varId: string, x: number, y: number): string {
    const id = newId('e');
    this.transact(() => this.put('elements', { id, view, type: 'alias', varId, x, y }));
    return id;
  }

  /** A live graph (or table) of the given variable names placed on the diagram. */
  createGraph(view: string, x: number, y: number, series: string[], display: 'graph' | 'table' = 'graph'): string {
    const id = newId('e');
    this.transact(() =>
      this.put('elements', {
        id,
        view,
        type: 'graph',
        display,
        series,
        x: round1(x),
        y: round1(y),
        w: DEFAULT_SIZES.graph.w,
        h: DEFAULT_SIZES.graph.h,
      }),
    );
    return id;
  }

  createComment(view: string, x: number, y: number, text: string, shape?: 'none' | 'box' | 'loop-cw' | 'loop-ccw'): string {
    const id = newId('e');
    this.transact(() => this.put('elements', { id, view, type: 'comment', x, y, text, shape }));
    return id;
  }

  updateElement(id: string, patch: Partial<SketchElement>, merge = false): void {
    this.transact(() => this.patch('elements', id, patch), merge);
  }

  /**
   * Moves elements by (dx, dy). Connector arcs attached to moved elements keep their shape.
   * Use `merge` for continuous drags (one undo step).
   */
  moveElements(ids: string[], dx: number, dy: number, merge = false): void {
    if (!ids.length || (dx === 0 && dy === 0)) return;
    const m = this.model;
    const moved = new Set(ids.filter((id) => m.elements[id]));
    this.transact(() => {
      for (const id of moved) {
        const e = m.elements[id];
        const p: Partial<SketchElement> = { x: round1(e.x + dx), y: round1(e.y + dy) };
        if (e.type === 'flow' && e.points?.length && moved.has(e.from) && moved.has(e.to)) {
          (p as Partial<FlowElement>).points = e.points.map(([px, py]) => [round1(px + dx), round1(py + dy)]);
        }
        this.patch('elements', id, p);
      }
      for (const c of Object.values(m.connectors)) {
        if (!c.curve) continue;
        const fm = moved.has(c.from);
        const tm = moved.has(c.to);
        if (!fm && !tm) continue;
        const a = m.elements[c.from];
        const b = m.elements[c.to];
        if (!a || !b) continue;
        let curve: Pt;
        if (fm && tm) curve = { x: c.curve.x + dx, y: c.curve.y + dy };
        else {
          const na = fm ? { x: a.x + dx, y: a.y + dy } : a;
          const nb = tm ? { x: b.x + dx, y: b.y + dy } : b;
          curve = transformCurvePoint(c.curve, a, b, na, nb);
        }
        this.patch('connectors', c.id, { curve: { x: round1(curve.x), y: round1(curve.y) } });
      }
    }, merge);
  }

  /** Deletes elements/connectors with Vensim-like cascading rules. */
  deleteItems(ids: string[]): void {
    const m = this.model;
    const elIds = new Set(ids.filter((id) => m.elements[id]));
    const connIds = new Set(ids.filter((id) => m.connectors[id]));
    // a cloud is the end of a pipe: it is removed only together with its flow(s)
    for (const id of [...elIds]) {
      if (m.elements[id].type !== 'cloud') continue;
      const keptFlow = Object.values(m.elements).some(
        (e) => e.type === 'flow' && !elIds.has(e.id) && (e.from === id || e.to === id),
      );
      if (keptFlow) elIds.delete(id);
    }
    if (!elIds.size && !connIds.size) return;
    this.transact(() => {
      const elements = Object.values(m.elements);
      // variables losing their last (non-alias) element
      const deletedVars = new Set<string>();
      for (const id of elIds) {
        const e = m.elements[id];
        if (!('varId' in e) || e.type === 'alias') continue;
        const remaining = elements.some(
          (o) => o.id !== id && !elIds.has(o.id) && 'varId' in o && o.varId === e.varId && o.type !== 'alias',
        );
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
          const shape = this.shapeOf(endEl);
          const box = shape.kind === 'rect' ? shape : null;
          let cx = endEl.x;
          let cy = endEl.y;
          if (box) {
            const dxv = e.x - endEl.x;
            const dyv = e.y - endEl.y;
            if (Math.abs(dxv) * box.h >= Math.abs(dyv) * box.w) cx = endEl.x + (Math.sign(dxv) * box.w) / 4;
            else cy = endEl.y + (Math.sign(dyv) * box.h) / 4;
          }
          const cloudId = newId('e');
          this.put('elements', { id: cloudId, view: e.view, type: 'cloud', x: round1(cx), y: round1(cy) });
          this.patch('elements', e.id, { [end]: cloudId } as Partial<FlowElement>);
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
          if (endEl.type === 'stock' && fv && !elIds.has(endEl.id)) this.removeStockTerm(endEl.varId, fv.name);
          if (endEl.type === 'cloud') {
            const used = elements.some(
              (o) => o.type === 'flow' && !elIds.has(o.id) && (o.from === endEl.id || o.to === endEl.id),
            );
            if (!used) elIds.add(endEl.id);
          }
        }
      }
      for (const c of Object.values(m.connectors)) if (elIds.has(c.from) || elIds.has(c.to)) connIds.add(c.id);
      for (const id of connIds) this.del('connectors', id);
      for (const id of elIds) this.del('elements', id);
      for (const id of deletedVars) this.del('variables', id);
    });
  }

  /* --------------------------------------------------------------- views */

  addView(name?: string): string {
    const id = newId('v');
    const views = Object.values(this.model.views);
    const order = views.reduce((mx, v) => Math.max(mx, v.order), -1) + 1;
    const base = i18n.t('defaults.view');
    let n = views.length + 1;
    const names = new Set(views.map((v) => v.name));
    while (names.has(`${base} ${n}`)) n++;
    this.transact(() => this.put('views', { id, name: name ?? `${base} ${n}`, order }));
    return id;
  }

  renameView(id: string, name: string): void {
    if (!name.trim()) return;
    this.transact(() => this.patch('views', id, { name: name.trim() }));
  }

  reorderViews(ids: string[]): void {
    this.transact(() => ids.forEach((id, i) => this.patch('views', id, { order: i })));
  }

  deleteView(id: string): void {
    const views = Object.values(this.model.views);
    if (views.length <= 1) return;
    const ids = Object.values(this.model.elements)
      .filter((e) => e.view === id)
      .map((e) => e.id);
    this.endStep();
    this.deleteItems(ids);
    this.transact(() => {
      for (const c of Object.values(this.model.connectors)) if (c.view === id) this.del('connectors', c.id);
      this.del('views', id);
    }, true);
  }

  /* ------------------------------------------------- settings & extras */

  updateSettings(patch: Partial<SimSettings>): void {
    this.transact(() => {
      const s = getSettingsMap(this.session.doc);
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) s.delete(k);
        else s.set(k, v);
      }
    });
  }

  updateInfo(patch: { description?: string }): void {
    this.transact(() => {
      const s = getInfoMap(this.session.doc);
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) s.delete(k);
        else s.set(k, v);
      }
    });
  }

  saveScenario(sc: Scenario): void {
    this.transact(() => this.put('scenarios', sc));
  }

  deleteScenario(id: string): void {
    this.transact(() => this.del('scenarios', id));
  }

  saveGraph(g: GraphDef): void {
    this.transact(() => this.put('graphs', g));
  }

  deleteGraph(id: string): void {
    this.transact(() => this.del('graphs', id));
  }

  saveDimension(d: Dimension): void {
    this.transact(() => this.put('dimensions', d));
  }

  /**
   * Renames a subscript range and every reference to it: variables' LHS subscripts,
   * equations (`x[region]`, `SUM(x[region!])`), element equations and other ranges.
   */
  renameDimension(id: string, rawName: string): Result {
    const d = this.model.dimensions[id];
    const newName = tidyName(rawName);
    if (!d) return { ok: false, reason: 'names.notFound' };
    if (!newName) return { ok: false, reason: 'names.empty' };
    if (newName === d.name) return { ok: true };
    const oldC = canonicalName(d.name);
    const taken = Object.values(this.model.dimensions).some((o) => o.id !== id && canonicalName(o.name) === canonicalName(newName));
    if (taken) return { ok: false, reason: 'names.duplicate' };
    const oldName = d.name;
    const swap = (list: string[] | undefined) =>
      list?.map((x) => (canonicalName(x.replace(/!$/, '')) === oldC ? newName + (x.endsWith('!') ? '!' : '') : x));
    const re = (text: string) => renameInEquation(text, oldName, newName, { target: 'subscript' });
    this.transact(() => {
      this.patch('dimensions', id, { name: newName });
      for (const o of Object.values(this.model.dimensions)) {
        if (o.id === id) continue;
        const p: Partial<Dimension> = {};
        if (o.elements.some((e) => canonicalName(e) === oldC)) p.elements = swap(o.elements);
        if (o.equivalentTo && canonicalName(o.equivalentTo) === oldC) p.equivalentTo = newName;
        if (o.mappings?.some((mp) => canonicalName(mp.to) === oldC)) {
          p.mappings = o.mappings.map((mp) => (canonicalName(mp.to) === oldC ? { ...mp, to: newName } : mp));
        }
        if (Object.keys(p).length) this.patch('dimensions', o.id, p);
      }
      for (const v of Object.values(this.model.variables)) {
        const p: Partial<Variable> = {};
        if (v.subscripts?.some((x) => canonicalName(x) === oldC)) p.subscripts = swap(v.subscripts);
        const eq = re(v.equation ?? '');
        if (eq !== (v.equation ?? '')) p.equation = eq;
        if (v.initial) {
          const ini = re(v.initial);
          if (ini !== v.initial) p.initial = ini;
        }
        if (v.elementEquations?.length) {
          const next = v.elementEquations.map((ee) => ({
            ...ee,
            subscripts: swap(ee.subscripts) ?? ee.subscripts,
            equation: re(ee.equation),
            ...(ee.initial ? { initial: re(ee.initial) } : {}),
          }));
          if (JSON.stringify(next) !== JSON.stringify(v.elementEquations)) p.elementEquations = next;
        }
        if (Object.keys(p).length) this.patch('variables', v.id, p);
      }
    });
    return { ok: true };
  }

  deleteDimension(id: string): void {
    this.transact(() => this.del('dimensions', id));
  }

  /* ----------------------------------------------------------- clipboard */

  copy(ids: string[]): ClipboardData | null {
    const m = this.model;
    const elements = ids.map((id) => m.elements[id]).filter(Boolean);
    const elSet = new Set(elements.map((e) => e.id));
    // include the ends of copied flows: clouds as they are, stocks that are not copied become clouds
    for (const e of [...elements]) {
      if (e.type !== 'flow') continue;
      for (const end of [e.from, e.to]) {
        const c = m.elements[end];
        if (!c || elSet.has(c.id)) continue;
        if (c.type === 'cloud') elements.push(c);
        else {
          const shape = this.shapeOf(c);
          const half = shape.kind === 'rect' ? { w: shape.w / 2, h: shape.h / 2 } : { w: 20, h: 20 };
          const dxv = e.x - c.x;
          const dyv = e.y - c.y;
          const horizontal = Math.abs(dxv) * half.h >= Math.abs(dyv) * half.w;
          const x = horizontal ? c.x + Math.sign(dxv) * (half.w - 10) : c.x;
          const y = horizontal ? c.y : c.y + Math.sign(dyv) * (half.h - 8);
          elements.push({ id: c.id, view: c.view, type: 'cloud', x: round1(x), y: round1(y) });
        }
        elSet.add(c.id);
      }
    }
    if (!elements.length) return null;
    const connectors = Object.values(m.connectors).filter((c) => elSet.has(c.from) && elSet.has(c.to));
    const varIds = new Set(elements.filter((e) => 'varId' in e && e.type !== 'alias').map((e) => (e as { varId: string }).varId));
    const variables = [...varIds].map((id) => m.variables[id]).filter(Boolean);
    return { kind: 'webvensim/clipboard', version: 1, elements, connectors, variables };
  }

  /** Pastes clipboard content into `view`, offset by (dx, dy). Returns the new element ids. */
  paste(data: ClipboardData, view: string, dx: number, dy: number): string[] {
    const idMap = new Map<string, string>();
    const varMap = new Map<string, string>();
    const renamed = new Map<string, string>();
    const names = this.existingNames();
    const out: string[] = [];
    const created = new Set<string>();
    this.transact(() => {
      for (const v of data.variables) {
        const nid = newId('x');
        varMap.set(v.id, nid);
        const name = uniqueName(v.name, names);
        names.add(canonicalName(name));
        if (name !== v.name) renamed.set(v.name, name);
        this.put('variables', { ...structuredClone(v), id: nid, name });
      }
      // references among the pasted variables follow their new names
      if (renamed.size) {
        for (const v of data.variables) {
          const nid = varMap.get(v.id)!;
          const p: Partial<Variable> = {};
          const eq = renameMany(v.equation ?? '', renamed);
          if (eq !== v.equation) p.equation = eq;
          if (v.initial) {
            const ini = renameMany(v.initial, renamed);
            if (ini !== v.initial) p.initial = ini;
          }
          if (v.elementEquations?.length) {
            p.elementEquations = v.elementEquations.map((ee) => ({
              ...ee,
              equation: renameMany(ee.equation, renamed),
              ...(ee.initial ? { initial: renameMany(ee.initial, renamed) } : {}),
            }));
          }
          if (Object.keys(p).length) this.patch('variables', nid, p);
        }
      }
      for (const e of data.elements) {
        const nid = newId('e');
        idMap.set(e.id, nid);
      }
      for (const e of data.elements) {
        const ne = { ...structuredClone(e), id: idMap.get(e.id)!, view, x: round1(e.x + dx), y: round1(e.y + dy) } as SketchElement;
        if ('varId' in ne) {
          const mapped = varMap.get(ne.varId);
          if (mapped) ne.varId = mapped;
          else if (!this.model.variables[ne.varId]) continue; // alias of a variable that no longer exists
        }
        if (ne.type === 'flow') {
          const f = idMap.get(ne.from);
          const t = idMap.get(ne.to);
          if (!f || !t) continue;
          ne.from = f;
          ne.to = t;
          if (ne.points) ne.points = ne.points.map(([x, y]) => [x + dx, y + dy]);
        }
        this.put('elements', ne);
        created.add(ne.id);
        out.push(ne.id);
      }
      for (const c of data.connectors) {
        const f = idMap.get(c.from);
        const t = idMap.get(c.to);
        if (!f || !t || !created.has(f) || !created.has(t)) continue;
        const nc: Connector = { ...structuredClone(c), id: newId('c'), view, from: f, to: t };
        if (nc.curve) nc.curve = { x: nc.curve.x + dx, y: nc.curve.y + dy };
        this.put('connectors', nc);
        out.push(nc.id);
      }
    });
    return out;
  }

  /** Replaces the whole model (e.g. "import into this project"). */
  replaceModel(model: Model): void {
    this.transact(() => {
      const doc = this.session.doc;
      getInfoMap(doc).clear();
      getSettingsMap(doc).clear();
      for (const coll of ENTITY_COLLECTIONS) getCollection(doc, coll).clear();
      for (const [k, v] of Object.entries(model.info)) if (v !== undefined) getInfoMap(doc).set(k, v);
      for (const [k, v] of Object.entries(model.settings)) if (v !== undefined) getSettingsMap(doc).set(k, v);
      for (const coll of ENTITY_COLLECTIONS) {
        for (const e of Object.values(model[coll] ?? {})) putEntity(doc, coll, e as never);
      }
    });
  }

  /** Ensures at least one view exists (for brand-new or imported docs). */
  ensureView(): string {
    const views = Object.values(this.model.views) as View[];
    if (views.length) return views.sort((a, b) => a.order - b.order)[0].id;
    const id = newId('v');
    this.session.doc.transact(() => this.put('views', { id, name: `${i18n.t('defaults.view')} 1`, order: 0 }), SYSTEM_ORIGIN);
    return id;
  }

  isVariableElement(el: SketchElement | undefined): boolean {
    return !!el && VAR_ELEMENT_TYPES.has(el.type);
  }
}

/** Applies several renames at once (A→B and B→C in the same paste must not chain). */
function renameMany(text: string, renames: Map<string, string>): string {
  if (!text) return text;
  const temps: [string, string][] = [];
  let out = text;
  let i = 0;
  for (const [from, to] of renames) {
    const tmp = `wvRenameTmp${i++}x${Math.random().toString(36).slice(2, 8)}`;
    const next = renameInEquation(out, from, tmp);
    if (next !== out) temps.push([tmp, to]);
    out = next;
  }
  for (const [tmp, to] of temps) out = renameInEquation(out, tmp, to);
  return out;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}
