import {
  canonicalName,
  DEFAULT_SETTINGS,
  RESERVED_NAMES,
  type LookupTable,
  type Model,
  type SimSettings,
} from '@sysdynlab/model';
import { topoSort } from '../analysis/graph';
import type { Diagnostic, DiagnosticField } from '../diagnostics';
import { getBuiltin, getExtension, isUnsupportedFunction } from '../functions/registry';
import type { CallExpr, Expr, LookupExpr, RefExpr, SubscriptRef } from '../parser/ast';
import { parseExpression } from '../parser/parser';
import { makeTable, RT, type RTable } from '../runtime';
import { checkUnits } from '../units/check';
import { buildDimensions, resolveDimension, type DimensionTable, type DimInfo } from './dimensions';
import { buildProgram } from './program';
import type {
  CompileOptions,
  CompileResult,
  DefInfo,
  Flags,
  Slot,
  SlotKind,
  TupleDef,
  VarInfo,
} from './types';

interface Ctx {
  vi: VarInfo;
  field: DiagnosticField;
  defIndex: number;
  binding: Map<string, string>;
  bang: Map<string, string> | null;
  deps: Set<number>;
  flags: Flags;
  label: string;
}

interface Sub {
  code: string;
  deps: Set<number>;
  flags: Flags;
}

const SLOT_RE = /^v\[\d+\]$/;
const NUM_CODE_RE = /^\(?-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?\)?$|^-?Infinity$|^NaN$/i;
const REDUCERS = new Set(['sum', 'prod', 'vmin', 'vmax']);

const noFlags = (): Flags => ({ time: false, random: false, settings: false });

export function numLit(v: number): string {
  if (Number.isNaN(v)) return 'NaN';
  if (v === Infinity) return 'Infinity';
  if (v === -Infinity) return '(-Infinity)';
  const s = String(v);
  return v < 0 || Object.is(v, -0) ? `(${s})` : s;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function naturalCompare(a: string, b: string): number {
  return collator.compare(a, b);
}

export class Compiler {
  readonly diags: Diagnostic[] = [];
  private readonly diagKeys = new Set<string>();
  dimTable!: DimensionTable;
  readonly vars = new Map<string, VarInfo>();
  readonly varList: VarInfo[] = [];
  readonly slots: Slot[] = [];
  readonly tables: RTable[] = [];
  dfCount = 0;
  dordCount = 0;
  readonly settings: SimSettings;

  constructor(
    readonly model: Model,
    readonly opts: CompileOptions = {},
  ) {
    this.settings = { ...DEFAULT_SETTINGS, ...(model.settings ?? {}) };
  }

  /* ------------------------------------------------------------ diagnostics */

  report(d: Diagnostic): void {
    const key = [d.severity, d.code, d.varId, d.field, d.defIndex, d.start, d.end, JSON.stringify(d.params ?? {})].join('|');
    if (this.diagKeys.has(key)) return;
    this.diagKeys.add(key);
    this.diags.push(d);
  }

  private err(ctx: Ctx, code: string, message: string, params: Record<string, string | number> | undefined, node?: { start: number; end: number }): string {
    this.report({
      severity: 'error',
      code,
      params,
      message: `${ctx.vi.v.name}: ${message}`,
      varId: ctx.vi.v.id,
      varName: ctx.vi.v.name,
      field: ctx.field,
      defIndex: ctx.defIndex,
      start: node?.start,
      end: node?.end,
    });
    ctx.vi.broken = true;
    return 'NaN';
  }

  private varError(vi: VarInfo, code: string, message: string, params?: Record<string, string | number>, field?: DiagnosticField, defIndex?: number): void {
    this.report({
      severity: 'error',
      code,
      params: { name: vi.v.name, ...params },
      message: `${vi.v.name}: ${message}`,
      varId: vi.v.id,
      varName: vi.v.name,
      field,
      defIndex,
    });
    vi.broken = true;
  }

  /* --------------------------------------------------------------- driver */

  compile(): CompileResult {
    this.checkSettings();
    this.dimTable = buildDimensions(this.model, this.diags);
    this.collectVariables();
    this.allocate();
    for (const vi of this.varList) this.compileVariable(vi);
    const ordering = this.computeOrdering();
    this.checkUnused();
    if (this.opts.units !== false) {
      for (const d of checkUnits(this.model)) this.report(d);
    }
    const hasErrors = this.diags.some((d) => d.severity === 'error');
    if (hasErrors || !ordering) return { diagnostics: this.diags, program: null };
    try {
      const program = buildProgram(this, ordering);
      return { diagnostics: this.diags, program };
    } catch (e) {
      this.report({
        severity: 'error',
        code: 'internal.codegen',
        params: { detail: String((e as Error).message ?? e) },
        message: `Internal error while generating simulation code: ${(e as Error).message ?? e}`,
      });
      return { diagnostics: this.diags, program: null };
    }
  }

  private checkSettings(): void {
    const s = this.settings;
    const bad = (field: string, message: string) =>
      this.report({ severity: 'error', code: 'settings.invalid', params: { field }, message, field: 'settings' });
    if (!(s.timeStep > 0) || !Number.isFinite(s.timeStep)) bad('timeStep', 'TIME STEP must be a positive number');
    if (!Number.isFinite(s.initialTime)) bad('initialTime', 'INITIAL TIME must be a number');
    if (!Number.isFinite(s.finalTime)) bad('finalTime', 'FINAL TIME must be a number');
    if (s.finalTime < s.initialTime) bad('finalTime', 'FINAL TIME must not be earlier than INITIAL TIME');
    if (s.saveStep !== undefined && !(s.saveStep > 0)) bad('saveStep', 'SAVEPER must be a positive number');
    if (s.timeStep > 0 && (s.finalTime - s.initialTime) / s.timeStep > 5e7) {
      bad('timeStep', 'Too many time steps (more than 50 million)');
    }
    if (!['euler', 'rk2', 'rk4'].includes(s.method)) bad('method', `Unknown integration method "${s.method}"`);
  }

  /* --------------------------------------------------- variables & dims */

  private parseField(vi: VarInfo, text: string | undefined, field: DiagnosticField, defIndex: number): { ast: Expr | null; error: boolean } {
    if (text === undefined || !text.trim()) return { ast: null, error: false };
    const r = parseExpression(text);
    if (r.errors.length) {
      for (const e of r.errors) {
        this.report({
          severity: 'error',
          code: 'eq.syntax',
          params: { detail: e.message },
          message: `${vi.v.name}: ${e.message}`,
          varId: vi.v.id,
          varName: vi.v.name,
          field,
          defIndex,
          start: e.start,
          end: e.end,
        });
      }
      vi.broken = true;
      return { ast: null, error: true };
    }
    return { ast: r.ast, error: false };
  }

  private collectVariables(): void {
    const sorted = Object.values(this.model.variables ?? {}).sort((a, b) => naturalCompare(a.name ?? '', b.name ?? ''));
    for (const v of sorted) {
      const canonical = canonicalName(v.name ?? '');
      if (!canonical) {
        this.report({ severity: 'error', code: 'eq.emptyName', message: 'A variable has no name', varId: v.id, field: 'name' });
        continue;
      }
      if (RESERVED_NAMES.has(canonical)) {
        this.report({
          severity: 'warning',
          code: 'model.controlVariable',
          params: { name: v.name },
          message: `"${v.name}" is a simulation setting; the variable is ignored (use the simulation settings instead)`,
          varId: v.id,
          varName: v.name,
          field: 'name',
        });
        continue;
      }
      if (this.vars.has(canonical)) {
        this.report({
          severity: 'error',
          code: 'eq.duplicateName',
          params: { name: v.name },
          message: `Variable name "${v.name}" is used more than once`,
          varId: v.id,
          varName: v.name,
          field: 'name',
        });
        continue;
      }
      const vi: VarInfo = {
        v,
        canonical,
        isStock: v.kind === 'stock',
        isTable: false,
        dims: [],
        strides: [],
        size: 1,
        defs: [],
        tupleDefs: [],
        slots: new Int32Array(0),
        tables: null,
        broken: false,
      };
      const rawDefs = [
        { subscripts: v.subscripts ?? [], equation: v.equation ?? '', initial: v.initial, lookup: v.lookup },
        ...(v.elementEquations ?? []).map((d) => ({ ...d, lookup: d.lookup ?? undefined })),
      ];
      rawDefs.forEach((d, index) => {
        const eq = this.parseField(vi, d.equation, 'equation', index);
        const init = vi.isStock || d.initial ? this.parseField(vi, d.initial, 'initial', index) : { ast: null, error: false };
        const def: DefInfo = {
          index,
          subscripts: d.subscripts ?? [],
          equation: d.equation ?? '',
          initial: d.initial,
          lookup: d.lookup,
          eq: eq.ast,
          init: init.ast,
          eqError: eq.error,
          initError: init.error,
        };
        vi.defs.push(def);
      });
      const main = vi.defs[0];
      if (v.kind === 'lookup') vi.isTable = true;
      else if ((v.kind === 'aux' || v.kind === 'flow') && !main.equation.trim() && !main.eqError && main.lookup) vi.isTable = true;
      if (!vi.isStock && !vi.isTable && v.kind !== 'data' && main.eq?.type === 'call' && main.eq.canonical === 'integ') vi.isStock = true;

      this.vars.set(canonical, vi);
      this.varList.push(vi);
      this.resolveVariableDims(vi);
    }
  }

  private resolveVariableDims(vi: VarInfo): void {
    const { dims, elementDims, ordered } = this.dimTable;
    const lhs = vi.defs.map((d) => d.subscripts.map((s) => canonicalName(s)));
    const rank = lhs[0].length;
    for (let i = 1; i < lhs.length; i++) {
      if (lhs[i].length !== rank) {
        this.varError(vi, 'sub.count', 'All definitions must use the same number of subscripts', { expected: rank, actual: lhs[i].length }, 'subscripts', i);
        return;
      }
    }
    if (rank === 0) {
      vi.size = 1;
      vi.tupleDefs = [{ def: vi.defs[0], binding: new Map(), ordinal: 0 }];
      if (vi.defs.length > 1) {
        this.report({
          severity: 'warning',
          code: 'sub.extraDefinition',
          params: { name: vi.v.name },
          message: `${vi.v.name}: extra definitions of a non-subscripted variable are ignored`,
          varId: vi.v.id,
          varName: vi.v.name,
          field: 'subscripts',
        });
      }
      return;
    }

    const chosen: DimInfo[] = [];
    for (let k = 0; k < rank; k++) {
      const covered = new Set<string>();
      const named: DimInfo[] = [];
      for (let i = 0; i < lhs.length; i++) {
        const s = lhs[i][k];
        const d = dims.get(s);
        if (d) {
          d.elements.forEach((e) => covered.add(e));
          named.push(d);
        } else if (elementDims.has(s)) {
          covered.add(s);
        } else {
          this.varError(vi, 'sub.unknownSubscript', `Unknown subscript "${vi.defs[i].subscripts[k]}"`, { subscript: vi.defs[i].subscripts[k] }, 'subscripts', i);
          return;
        }
      }
      const covers = (d: DimInfo) => [...covered].every((e) => d.index.has(e));
      const pick = (list: DimInfo[]) =>
        list.filter(covers).sort((a, b) => a.elements.length - b.elements.length)[0] as DimInfo | undefined;
      const dim = pick(named) ?? pick(ordered);
      if (!dim) {
        this.varError(vi, 'sub.mismatch', 'Subscripts of the definitions do not belong to one subscript range', { position: k + 1 }, 'subscripts');
        return;
      }
      chosen.push(dim);
    }
    vi.dims = chosen;
    vi.strides = new Array(rank).fill(1);
    for (let k = rank - 2; k >= 0; k--) vi.strides[k] = vi.strides[k + 1] * chosen[k + 1].elements.length;
    vi.size = chosen.reduce((n, d) => n * d.elements.length, 1);
    vi.tupleDefs = new Array(vi.size).fill(null);

    for (let i = 0; i < vi.defs.length; i++) {
      const def = vi.defs[i];
      const options: { el: string; dim?: string }[][] = lhs[i].map((s) => {
        const d = dims.get(s);
        return d ? d.elements.map((el) => ({ el, dim: s })) : [{ el: s }];
      });
      let ordinal = 0;
      let dupReported = false;
      const combo: { el: string; dim?: string }[] = [];
      const rec = (k: number) => {
        if (k === rank) {
          let idx = 0;
          for (let j = 0; j < rank; j++) {
            const p = chosen[j].index.get(combo[j].el);
            if (p === undefined) {
              this.varError(vi, 'sub.mismatch', `Element "${combo[j].el}" does not belong to "${chosen[j].name}"`, { element: combo[j].el, dimension: chosen[j].name }, 'subscripts', i);
              return;
            }
            idx += p * vi.strides[j];
          }
          const binding = new Map<string, string>();
          for (let j = 0; j < rank; j++) {
            if (combo[j].dim) binding.set(combo[j].dim!, combo[j].el);
          }
          for (let j = 0; j < rank; j++) if (!binding.has(chosen[j].canonical)) binding.set(chosen[j].canonical, combo[j].el);
          if (vi.tupleDefs[idx]) {
            if (!dupReported) {
              dupReported = true;
              this.report({
                severity: 'warning',
                code: 'sub.duplicateDefinition',
                params: { name: vi.v.name },
                message: `${vi.v.name}: some elements are defined more than once (the first definition is used)`,
                varId: vi.v.id,
                varName: vi.v.name,
                field: 'subscripts',
                defIndex: i,
              });
            }
          } else {
            vi.tupleDefs[idx] = { def, binding, ordinal } satisfies TupleDef;
          }
          ordinal++;
          return;
        }
        for (const o of options[k]) {
          combo[k] = o;
          rec(k + 1);
        }
      };
      rec(0);
      if (def.eq?.type === 'list' && def.eq.values.length !== ordinal) {
        this.report({
          severity: 'error',
          code: 'sub.listLength',
          params: { name: vi.v.name, expected: ordinal, actual: def.eq.values.length },
          message: `${vi.v.name}: the constant list has ${def.eq.values.length} values but ${ordinal} are needed`,
          varId: vi.v.id,
          varName: vi.v.name,
          field: 'equation',
          defIndex: i,
        });
        vi.broken = true;
      }
    }
    const missing = vi.tupleDefs.map((t, i) => (t ? -1 : i)).filter((i) => i >= 0);
    if (missing.length) {
      // Vensim allows partially defined arrays; using an undefined element is an error at the reference.
      const names = missing.slice(0, 5).map((i) => this.tupleLabel(vi, i));
      this.report({
        severity: 'warning',
        code: 'sub.undefinedElement',
        params: { name: vi.v.name, elements: names.join(', ') },
        message: `${vi.v.name}: no equation for ${names.join(', ')}${missing.length > 5 ? ', ...' : ''}`,
        varId: vi.v.id,
        varName: vi.v.name,
        field: 'subscripts',
      });
    }
  }

  /** Display names of the elements of a tuple. */
  tupleElements(vi: VarInfo, tuple: number): string[] {
    const out: string[] = [];
    for (let k = 0; k < vi.dims.length; k++) {
      const d = vi.dims[k];
      const i = Math.floor(tuple / vi.strides[k]) % d.elements.length;
      out.push(d.display[i]);
    }
    return out;
  }

  tupleLabel(vi: VarInfo, tuple: number): string {
    return vi.dims.length ? `${vi.v.name}[${this.tupleElements(vi, tuple).join(',')}]` : vi.v.name;
  }

  /* ---------------------------------------------------------- allocation */

  newSlot(kind: SlotKind, vi: VarInfo | null, tuple: number, internal: boolean, label: string): Slot {
    const s: Slot = {
      index: this.slots.length,
      kind,
      vi,
      tuple,
      internal,
      label,
      code: 'NaN',
      deps: new Set(),
      flags: noFlags(),
    };
    this.slots.push(s);
    return s;
  }

  addTable(lookup: LookupTable | { points: [number, number][] }): number {
    const l = lookup as LookupTable;
    this.tables.push(makeTable(l.points ?? [], !!l.extrapolate, l.interpolation ?? 'linear'));
    return this.tables.length - 1;
  }

  private allocate(): void {
    for (const vi of this.varList) {
      vi.slots = new Int32Array(vi.size).fill(-1);
      const needsTable = vi.isTable || vi.v.kind === 'data';
      if (needsTable || vi.defs.some((d) => d.lookup)) vi.tables = new Int32Array(vi.size).fill(-1);
      for (let t = 0; t < vi.size; t++) {
        const td = vi.tupleDefs[t];
        if (vi.tables && td) {
          const lookup = td.def.lookup ?? vi.defs[0].lookup;
          if (lookup && lookup.points?.length) {
            vi.tables[t] = this.addTable(lookup);
          } else if (needsTable) {
            this.varError(vi, 'eq.lookupMissing', 'The lookup table has no points', undefined, 'lookup', td.def.index);
          }
        }
        if (!vi.isTable && td) {
          vi.slots[t] = this.newSlot(vi.isStock ? 'stock' : 'aux', vi, t, false, this.tupleLabel(vi, t)).index;
        }
      }
    }
  }

  /* ---------------------------------------------------------- equations */

  private compileVariable(vi: VarInfo): void {
    if (vi.isTable) return;
    for (let t = 0; t < vi.size; t++) {
      const td = vi.tupleDefs[t];
      const slotIndex = vi.slots[t];
      if (!td || slotIndex < 0) continue;
      this.compileSlot(vi, td, this.slots[slotIndex], t);
    }
  }

  private compileSlot(vi: VarInfo, td: TupleDef, slot: Slot, tuple: number): void {
    const def = td.def;
    const mk = (field: DiagnosticField, deps: Set<number>, flags: Flags): Ctx => ({
      vi,
      field,
      defIndex: def.index,
      binding: td.binding,
      bang: null,
      deps,
      flags,
      label: slot.label,
    });

    if (vi.v.kind === 'data') {
      const ti = vi.tables?.[tuple] ?? -1;
      slot.code = ti >= 0 ? `RT.lk(T[${ti}], t)` : 'NaN';
      slot.flags.time = true;
      return;
    }

    if (slot.kind === 'stock') {
      let rate = def.eq;
      let init = def.init;
      let initField: DiagnosticField = 'initial';
      if (rate?.type === 'call' && rate.canonical === 'integ') {
        if (rate.args.length !== 2) {
          this.err(mk('equation', slot.deps, slot.flags), 'eq.argCount', `INTEG expects 2 arguments but got ${rate.args.length}`, { name: 'INTEG', expected: 2, actual: rate.args.length }, rate);
          return;
        }
        init = rate.args[1];
        rate = rate.args[0];
        initField = 'equation';
      }
      if (rate?.type === 'list') {
        this.err(mk('equation', slot.deps, slot.flags), 'eq.syntax', 'A stock cannot be defined by a constant list', { detail: 'list' }, rate);
        return;
      }
      slot.code = rate ? this.cx(rate, mk('equation', slot.deps, slot.flags)) : '0';
      slot.initDeps = new Set();
      const initFlags = noFlags();
      if (init) {
        slot.initCode = this.cx(init, mk(initField, slot.initDeps, initFlags));
      } else {
        slot.initCode = 'NaN';
        if (!def.initError) this.varError(vi, 'eq.stockNoInitial', 'The stock has no initial value', undefined, 'initial', def.index);
      }
      slot.nonNegative = !!vi.v.nonNegative;
      return;
    }

    const eq = def.eq;
    if (!eq) {
      if (!def.eqError) {
        this.report({
          severity: 'error',
          code: 'eq.empty',
          params: { name: vi.v.name },
          message: `${vi.v.name}: the equation is empty`,
          varId: vi.v.id,
          varName: vi.v.name,
          field: 'equation',
          defIndex: def.index,
        });
        vi.broken = true;
      }
      return;
    }
    let code: string;
    if (eq.type === 'list') {
      const value = eq.values[td.ordinal];
      code = value === undefined ? 'NaN' : numLit(value);
    } else {
      code = this.cx(eq, mk('equation', slot.deps, slot.flags));
    }
    const ti = vi.tables?.[tuple] ?? -1;
    if (def.lookup && ti >= 0) code = `RT.lk(T[${ti}], ${code})`;
    slot.code = code;
  }

  /* ---------------------------------------------------------- expressions */

  private sub(e: Expr, ctx: Ctx): Sub {
    const deps = new Set<number>();
    const flags = noFlags();
    const code = this.cx(e, { ...ctx, deps, flags });
    return { code, deps, flags };
  }

  /** Puts a non-trivial expression into its own internal slot so it is computed once per evaluation. */
  private slotFor(r: Sub, ctx: Ctx, label: string): Sub {
    if (SLOT_RE.test(r.code) || NUM_CODE_RE.test(r.code)) return r;
    const s = this.newSlot('aux', ctx.vi, -1, true, `${ctx.label}/${label}`);
    s.code = r.code;
    s.deps = r.deps;
    s.flags = r.flags;
    return { code: `v[${s.index}]`, deps: new Set([s.index]), flags: noFlags() };
  }

  private use(ctx: Ctx, ...subs: (Sub | number)[]): void {
    for (const s of subs) {
      if (typeof s === 'number') {
        ctx.deps.add(s);
      } else {
        s.deps.forEach((d) => ctx.deps.add(d));
        ctx.flags.time ||= s.flags.time;
        ctx.flags.random ||= s.flags.random;
        ctx.flags.settings ||= s.flags.settings;
      }
    }
  }

  private newStock(ctx: Ctx, label: string, rate: (self: string) => Sub, init: Sub): Slot {
    const s = this.newSlot('stock', ctx.vi, -1, true, `${ctx.label}/${label}`);
    const r = rate(`v[${s.index}]`);
    s.code = r.code;
    s.deps = r.deps;
    s.flags = r.flags;
    s.initCode = init.code;
    s.initDeps = new Set(init.deps);
    return s;
  }

  cx(e: Expr, ctx: Ctx): string {
    switch (e.type) {
      case 'num':
        return numLit(e.value);
      case 'str':
        return this.err(ctx, 'eq.syntax', 'Text strings are only allowed in data functions', { detail: 'string' }, e);
      case 'list':
        return this.err(ctx, 'eq.syntax', 'Constant lists are only allowed as the whole equation of a subscripted constant', { detail: 'list' }, e);
      case 'lookup':
        return this.err(ctx, 'eq.lookupLiteral', 'A lookup table can only be used inside WITH LOOKUP', undefined, e);
      case 'unary': {
        const a = this.cx(e.arg, ctx);
        if (e.op === '-') return `(-${a})`;
        if (e.op === '+') return a;
        return `((${a}) ? 0 : 1)`;
      }
      case 'binary': {
        const l = this.cx(e.left, ctx);
        const r = this.cx(e.right, ctx);
        switch (e.op) {
          case '+':
          case '-':
          case '*':
          case '/':
            return `(${l} ${e.op} ${r})`;
          case '^':
            return `Math.pow(${l}, ${r})`;
          case '=':
            return `((${l}) === (${r}) ? 1 : 0)`;
          case '<>':
            return `((${l}) !== (${r}) ? 1 : 0)`;
          case 'and':
            return `((${l}) && (${r}) ? 1 : 0)`;
          case 'or':
            return `((${l}) || (${r}) ? 1 : 0)`;
          default:
            return `((${l}) ${e.op} (${r}) ? 1 : 0)`;
        }
      }
      case 'ref':
        return this.refCode(e, ctx);
      case 'call':
        return this.callCode(e, ctx);
    }
  }

  private refCode(e: RefExpr, ctx: Ctx): string {
    switch (e.canonical) {
      case 'time':
        if (e.subscripts) break;
        ctx.flags.time = true;
        return 't';
      case 'time step':
        ctx.flags.settings = true;
        return 'C.dt';
      case 'initial time':
        ctx.flags.settings = true;
        return 'C.t0';
      case 'final time':
        ctx.flags.settings = true;
        return 'C.t1';
      case 'saveper':
        ctx.flags.settings = true;
        return 'C.save';
      default:
        break;
    }
    const w = this.vars.get(e.canonical);
    if (!w) {
      const dim = this.dimTable.dims.get(e.canonical);
      if (!e.subscripts) {
        // A subscript range used as a value is the 1-based position of the current element, an
        // element name is its own position; positions count within the element's family (the first
        // declared range containing it), as in Vensim.
        const el = dim
          ? (ctx.bang?.get(dim.canonical) ?? resolveDimension(this.dimTable, dim.canonical, ctx.binding))
          : this.dimTable.elementDims.has(e.canonical)
            ? e.canonical
            : undefined;
        const family = el === undefined ? undefined : this.dimTable.elementDims.get(el)?.[0];
        const p = family?.index.get(el!);
        if (p !== undefined) return numLit(p + 1);
      }
      if (dim || this.dimTable.elementDims.has(e.canonical)) {
        return this.err(ctx, 'eq.subscriptAsValue', `"${e.name}" is a subscript, not a variable`, { name: e.name }, e);
      }
      return this.err(ctx, 'eq.unknownVariable', `Unknown variable "${e.name}"`, { name: e.name }, e);
    }
    if (w.isTable) {
      return this.err(ctx, 'eq.lookupNotCalled', `"${e.name}" is a lookup table and must be called like ${e.name}(x)`, { name: e.name }, e);
    }
    const tuple = this.resolveTuple(w, e.subscripts, ctx, e);
    if (tuple < 0) return 'NaN';
    const slot = w.slots[tuple];
    if (slot < 0) return this.err(ctx, 'sub.undefinedElement', `"${this.tupleLabel(w, tuple)}" has no equation`, { elements: this.tupleLabel(w, tuple) }, e);
    ctx.deps.add(slot);
    return `v[${slot}]`;
  }

  /** Returns the tuple index of `w` referenced with `subs`, or -1 (error reported). */
  private resolveTuple(w: VarInfo, subs: SubscriptRef[] | undefined, ctx: Ctx, node: { start: number; end: number }, quiet = false): number {
    const fail = (code: string, message: string, params: Record<string, string | number>): number => {
      if (!quiet) this.err(ctx, code, message, params, node);
      return -1;
    };
    const rank = w.dims.length;
    if (rank === 0) {
      if (subs?.length) return fail('sub.count', `"${w.v.name}" has no subscripts`, { name: w.v.name, expected: 0, actual: subs.length });
      return 0;
    }
    if (subs && subs.length !== rank) {
      return fail('sub.count', `"${w.v.name}" needs ${rank} subscript(s) but ${subs.length} given`, { name: w.v.name, expected: rank, actual: subs.length });
    }
    let idx = 0;
    for (let k = 0; k < rank; k++) {
      const dim = w.dims[k];
      let el: string | undefined;
      const s = subs?.[k];
      if (!s) {
        el = ctx.bang?.get(dim.canonical) ?? resolveDimension(this.dimTable, dim.canonical, ctx.binding);
        if (el === undefined) return fail('sub.missing', `"${w.v.name}" must be used with subscripts`, { name: w.v.name });
      } else if (s.bang) {
        el = ctx.bang?.get(s.canonical);
        if (el === undefined) {
          return fail('sub.bangOutsideReducer', `"${s.name}!" can only be used inside SUM, PROD, VMIN or VMAX`, { subscript: s.name });
        }
      } else if (this.dimTable.dims.has(s.canonical)) {
        el = resolveDimension(this.dimTable, s.canonical, ctx.binding) ?? ctx.bang?.get(s.canonical);
        if (el === undefined) {
          return fail('sub.mismatch', `Subscript range "${s.name}" cannot be matched with the left-hand side`, { subscript: s.name, name: w.v.name });
        }
      } else if (this.dimTable.elementDims.has(s.canonical)) {
        el = s.canonical;
      } else {
        return fail('sub.unknownSubscript', `Unknown subscript "${s.name}"`, { subscript: s.name });
      }
      const p = dim.index.get(el);
      if (p === undefined) {
        const disp = this.dimTable.elementDisplay.get(el) ?? el;
        return fail('sub.mismatch', `Element "${disp}" is not part of "${dim.name}" used by "${w.v.name}"`, {
          subscript: disp,
          name: w.v.name,
          dimension: dim.name,
        });
      }
      idx += p * w.strides[k];
    }
    return idx;
  }

  private tableOf(arg: Expr, ctx: Ctx): number {
    if (arg.type === 'lookup') return this.addTable({ points: arg.points });
    if (arg.type !== 'ref') {
      this.err(ctx, 'eq.lookupArg', 'The first argument must be the name of a lookup table', undefined, arg);
      return -1;
    }
    const w = this.vars.get(arg.canonical);
    if (!w) {
      this.err(ctx, 'eq.unknownVariable', `Unknown variable "${arg.name}"`, { name: arg.name }, arg);
      return -1;
    }
    if (!w.tables) {
      this.err(ctx, 'eq.notLookup', `"${arg.name}" is not a lookup table`, { name: arg.name }, arg);
      return -1;
    }
    const tuple = this.resolveTuple(w, arg.subscripts, ctx, arg);
    if (tuple < 0) return -1;
    const ti = w.tables[tuple];
    if (ti < 0) this.err(ctx, 'eq.lookupMissing', `The lookup table "${arg.name}" has no points`, { name: arg.name }, arg);
    return ti;
  }

  private callCode(e: CallExpr, ctx: Ctx): string {
    const c = e.canonical;
    const b = getBuiltin(c);
    const nameSpan = { start: e.nameStart, end: e.nameEnd };
    if (b) {
      const n = e.args.length;
      if (n < b.minArgs || (b.maxArgs >= 0 && n > b.maxArgs)) {
        const expected = b.maxArgs < 0 ? `${b.minArgs}+` : b.minArgs === b.maxArgs ? `${b.minArgs}` : `${b.minArgs}-${b.maxArgs}`;
        return this.err(ctx, 'eq.argCount', `${b.name} expects ${expected} argument(s) but got ${n}`, { name: b.name, expected, actual: n }, e);
      }
      if (e.subscripts) return this.err(ctx, 'eq.syntax', `${b.name} cannot be subscripted`, { detail: 'subscripted function' }, e);
      if (b.emit) {
        const args = e.args.map((a) => this.cx(a, ctx));
        if (b.time) ctx.flags.time = true;
        if (b.time || b.settings) ctx.flags.settings = true;
        if (b.random) ctx.flags.random = true;
        return b.emit(args);
      }
      return this.special(c, e, ctx);
    }
    const ext = getExtension(c);
    if (ext) {
      const n = e.args.length;
      if ((ext.minArgs !== undefined && n < ext.minArgs) || (ext.maxArgs !== undefined && ext.maxArgs >= 0 && n > ext.maxArgs)) {
        return this.err(ctx, 'eq.argCount', `${ext.name} got ${n} argument(s)`, { name: ext.name, expected: `${ext.minArgs ?? 0}-${ext.maxArgs ?? '∞'}`, actual: n }, e);
      }
      const args = e.args.map((a) => this.cx(a, ctx));
      if (ext.usesTime) {
        ctx.flags.time = true;
        args.push('t', 'C.dt');
      }
      return `X[${ext.index}](${args.join(', ')})`;
    }
    const w = this.vars.get(c);
    if (w) {
      if (!w.tables) return this.err(ctx, 'eq.notLookup', `"${e.name}" is not a lookup table and cannot be called`, { name: e.name }, nameSpan);
      if (e.args.length !== 1) {
        return this.err(ctx, 'eq.argCount', `Lookup "${e.name}" expects 1 argument but got ${e.args.length}`, { name: e.name, expected: 1, actual: e.args.length }, e);
      }
      const tuple = this.resolveTuple(w, e.subscripts, ctx, nameSpan);
      if (tuple < 0) return 'NaN';
      const ti = w.tables[tuple];
      if (ti < 0) return this.err(ctx, 'eq.lookupMissing', `The lookup table "${e.name}" has no points`, { name: e.name }, nameSpan);
      const x = this.cx(e.args[0], ctx);
      return `RT.lk(T[${ti}], ${x})`;
    }
    if (isUnsupportedFunction(c)) {
      return this.err(ctx, 'eq.unsupportedFunction', `The function ${e.name} is not supported`, { name: e.name.toUpperCase() }, nameSpan);
    }
    return this.err(ctx, 'eq.unknownFunction', `Unknown function "${e.name}"`, { name: e.name }, nameSpan);
  }

  /** Statically evaluates a constant expression (used for DELAY N / SMOOTH N orders). */
  private evalStatic(e: Expr, ctx: Ctx, depth = 0): number {
    if (depth > 50) return NaN;
    switch (e.type) {
      case 'num':
        return e.value;
      case 'unary': {
        const a = this.evalStatic(e.arg, ctx, depth);
        return e.op === '-' ? -a : e.op === '+' ? a : a ? 0 : 1;
      }
      case 'binary': {
        const l = this.evalStatic(e.left, ctx, depth);
        const r = this.evalStatic(e.right, ctx, depth);
        switch (e.op) {
          case '+':
            return l + r;
          case '-':
            return l - r;
          case '*':
            return l * r;
          case '/':
            return l / r;
          case '^':
            return Math.pow(l, r);
          case '<':
            return l < r ? 1 : 0;
          case '<=':
            return l <= r ? 1 : 0;
          case '>':
            return l > r ? 1 : 0;
          case '>=':
            return l >= r ? 1 : 0;
          case '=':
            return l === r ? 1 : 0;
          case '<>':
            return l !== r ? 1 : 0;
          case 'and':
            return l && r ? 1 : 0;
          case 'or':
            return l || r ? 1 : 0;
          default:
            return NaN;
        }
      }
      case 'ref': {
        const st = this.settings;
        switch (e.canonical) {
          case 'time':
          case 'initial time':
            return st.initialTime;
          case 'time step':
            return st.timeStep;
          case 'final time':
            return st.finalTime;
          case 'saveper':
            return st.saveStep ?? st.timeStep;
          default:
            break;
        }
        const w = this.vars.get(e.canonical);
        if (w?.isStock) {
          const tuple = this.resolveTuple(w, e.subscripts, ctx, e, true);
          const td = tuple < 0 ? null : w.tupleDefs[tuple];
          if (!td) return NaN;
          let init = td.def.init;
          if (td.def.eq?.type === 'call' && td.def.eq.canonical === 'integ') init = td.def.eq.args[1] ?? null;
          return init ? this.evalStatic(init, { ...ctx, vi: w, binding: td.binding, bang: null }, depth + 1) : NaN;
        }
        if (!w || w.isTable || w.v.kind === 'data') return NaN;
        const tuple = this.resolveTuple(w, e.subscripts, ctx, e, true);
        if (tuple < 0) return NaN;
        const td = w.tupleDefs[tuple];
        if (!td?.def.eq) return NaN;
        if (td.def.eq.type === 'list') return td.def.eq.values[td.ordinal] ?? NaN;
        return this.evalStatic(td.def.eq, { ...ctx, vi: w, binding: td.binding, bang: null }, depth + 1);
      }
      case 'call': {
        const args = e.args.map((a) => this.evalStatic(a, ctx, depth));
        const t = this.settings.initialTime;
        const dt = this.settings.timeStep;
        switch (e.canonical) {
          case 'step':
            return RT.step(t, dt, args[0], args[1]);
          case 'pulse':
            return RT.pulse(t, dt, args[0], args[1]);
          case 'ramp':
            return RT.ramp(t, dt, args[0], args[1], args[2] ?? Infinity);
          case 'if then else':
            return args[0] ? args[1] : args[2];
          case 'initial':
          case 'active initial':
          case 'game':
            return e.canonical === 'active initial' ? args[1] : args[0];
          case 'min':
            return Math.min(...args);
          case 'max':
            return Math.max(...args);
          case 'integer':
            return Math.trunc(args[0]);
          case 'abs':
            return Math.abs(args[0]);
          default:
            return NaN;
        }
      }
      default:
        return NaN;
    }
  }

  /** Evaluates the (constant) order argument of DELAY N / SMOOTH N. */
  private staticOrder(e: Expr, ctx: Ctx, fn: string): number | null {
    const n = this.evalStatic(e, ctx);
    if (!Number.isFinite(n) || n < 1) {
      this.err(ctx, 'eq.constantRequired', `The order of ${fn} must be a positive constant`, { name: fn }, e);
      return null;
    }
    return Math.max(1, Math.round(n));
  }

  private special(c: string, e: CallExpr, ctx: Ctx): string {
    const a = e.args;
    const name = c.toUpperCase();
    switch (c) {
      case 'integ': {
        const rate = this.sub(a[0], ctx);
        const init = this.sub(a[1], ctx);
        const s = this.newStock(ctx, 'INTEG', () => rate, init);
        this.use(ctx, s.index);
        return `v[${s.index}]`;
      }
      case 'initial':
      case 'reinitial': {
        const x = this.sub(a[0], ctx);
        const s = this.newSlot('initial', ctx.vi, -1, true, `${ctx.label}/INITIAL`);
        s.initCode = x.code;
        s.initDeps = x.deps;
        s.code = `v[${s.index}]`;
        this.use(ctx, s.index);
        return `v[${s.index}]`;
      }
      case 'active initial': {
        const x = this.sub(a[0], ctx);
        const i = this.sub(a[1], ctx);
        const s = this.newSlot('aux', ctx.vi, -1, true, `${ctx.label}/ACTIVE INITIAL`);
        s.code = x.code;
        s.deps = x.deps;
        s.flags = { ...x.flags };
        s.initCode = i.code;
        s.initDeps = i.deps;
        this.use(ctx, s.index);
        return `v[${s.index}]`;
      }
      case 'sample if true': {
        const cond = this.sub(a[0], ctx);
        const input = this.sub(a[1], ctx);
        const init = this.sub(a[2], ctx);
        const state = this.newSlot('state', ctx.vi, -1, true, `${ctx.label}/SAMPLE IF TRUE state`);
        state.initCode = init.code;
        state.initDeps = init.deps;
        const out = this.newSlot('aux', ctx.vi, -1, true, `${ctx.label}/SAMPLE IF TRUE`);
        out.code = `((${cond.code}) ? (${input.code}) : v[${state.index}])`;
        out.deps = new Set([...cond.deps, ...input.deps, state.index]);
        out.flags = { time: cond.flags.time || input.flags.time, random: cond.flags.random || input.flags.random, settings: cond.flags.settings || input.flags.settings };
        state.update = `v[${out.index}]`;
        this.use(ctx, out.index);
        return `v[${out.index}]`;
      }
      case 'delay fixed': {
        const input = this.slotFor(this.sub(a[0], ctx), ctx, 'DELAY FIXED input');
        const delay = this.sub(a[1], ctx);
        const init = this.sub(a[2], ctx);
        const state = this.newSlot('state', ctx.vi, -1, true, `${ctx.label}/DELAY FIXED`);
        const j = this.dfCount++;
        state.initCode = init.code;
        state.initDeps = new Set([...init.deps, ...delay.deps]);
        state.initExtra = `C.df[${j}] = RT.dfMake(${delay.code}, C.dt, v[${state.index}]);`;
        state.update = `RT.dfStep(C.df[${j}], ${input.code})`;
        state.deps = new Set(input.deps);
        this.use(ctx, state.index);
        return `v[${state.index}]`;
      }
      case 'delay1':
      case 'delay1i':
      case 'delay3':
      case 'delay3i':
      case 'delay n': {
        const input = this.slotFor(this.sub(a[0], ctx), ctx, `${name} input`);
        const delay = this.slotFor(this.sub(a[1], ctx), ctx, `${name} delay`);
        const init = c === 'delay1' || c === 'delay3' ? input : this.slotFor(this.sub(a[2], ctx), ctx, `${name} init`);
        let order = c.startsWith('delay1') ? 1 : 3;
        if (c === 'delay n') {
          const n = this.staticOrder(a[3], ctx, 'DELAY N');
          if (n === null) return 'NaN';
          order = n;
        }
        // Like Vensim, DELAY N reduces its order at initialization while order * TIME STEP > delay time.
        const dynamic = c === 'delay n' && order > 1 && order <= 16;
        const j = dynamic ? this.dordCount++ : -1;
        const k = dynamic ? `C.dord[${j}]` : String(order);
        const stageTime = order === 1 ? delay.code : `(${delay.code} / ${k})`;
        let prevOut: Sub = input;
        const stages: Slot[] = [];
        for (let i = 0; i < order; i++) {
          const upstream = prevOut;
          const s = this.newStock(
            ctx,
            `${name} stage ${i + 1}`,
            (self) => ({
              code: `(${upstream.code} - ${self} / ${stageTime})`,
              deps: new Set([...upstream.deps, ...delay.deps]),
              flags: noFlags(),
            }),
            {
              code: `(${init.code}) * ${stageTime}`,
              deps: new Set([...init.deps, ...delay.deps, ...(stages.length ? [stages[0].index] : [])]),
              flags: noFlags(),
            },
          );
          if (i === 0 && dynamic) s.initPre = `C.dord[${j}] = RT.delayOrder(${order}, ${delay.code}, C.dt);`;
          prevOut = { code: `v[${s.index}] / ${stageTime}`, deps: new Set([s.index, ...delay.deps]), flags: noFlags() };
          stages.push(s);
        }
        this.use(ctx, delay, ...stages.map((s) => s.index));
        if (!dynamic) return `(v[${stages[order - 1].index}] / ${stageTime})`;
        let pick = `v[${stages[0].index}]`;
        for (let i = 1; i < order; i++) pick = `(${k} === ${i + 1} ? v[${stages[i].index}] : ${pick})`;
        return `(${pick} / ${stageTime})`;
      }
      case 'smooth':
      case 'smoothi':
      case 'smooth3':
      case 'smooth3i':
      case 'smooth n': {
        const input = this.slotFor(this.sub(a[0], ctx), ctx, `${name} input`);
        const delay = this.slotFor(this.sub(a[1], ctx), ctx, `${name} time`);
        const init = c === 'smooth' || c === 'smooth3' ? input : this.slotFor(this.sub(a[2], ctx), ctx, `${name} init`);
        let order = c.startsWith('smooth3') ? 3 : 1;
        if (c === 'smooth n') {
          const n = this.staticOrder(a[3], ctx, 'SMOOTH N');
          if (n === null) return 'NaN';
          order = n;
        }
        const stageTime = order === 1 ? delay.code : `(${delay.code} / ${order})`;
        let upstream: Sub = input;
        let last: Slot | null = null;
        for (let k = 0; k < order; k++) {
          const up = upstream;
          const s = this.newStock(
            ctx,
            `${name} stage ${k + 1}`,
            (self) => ({
              code: `((${up.code} - ${self}) / ${stageTime})`,
              deps: new Set([...up.deps, ...delay.deps]),
              flags: noFlags(),
            }),
            { code: init.code, deps: new Set(init.deps), flags: noFlags() },
          );
          upstream = { code: `v[${s.index}]`, deps: new Set([s.index]), flags: noFlags() };
          last = s;
        }
        this.use(ctx, last!.index);
        return `v[${last!.index}]`;
      }
      case 'trend':
      case 'forecast': {
        const input = this.slotFor(this.sub(a[0], ctx), ctx, `${name} input`);
        const avg = this.slotFor(this.sub(a[1], ctx), ctx, `${name} time`);
        const third = this.slotFor(this.sub(a[2], ctx), ctx, c === 'trend' ? 'TREND initial trend' : 'FORECAST horizon');
        const initCode = c === 'trend' ? `(${input.code}) / (1 + (${third.code}) * (${avg.code}))` : input.code;
        const s = this.newStock(
          ctx,
          `${name} average`,
          (self) => ({ code: `((${input.code} - ${self}) / ${avg.code})`, deps: new Set([...input.deps, ...avg.deps]), flags: noFlags() }),
          { code: initCode, deps: new Set([...input.deps, ...avg.deps, ...third.deps]), flags: noFlags() },
        );
        const A = `v[${s.index}]`;
        this.use(ctx, s.index, input, avg, third);
        const ratio = `RT.zidz(${input.code} - ${A}, ${avg.code} * Math.abs(${A}))`;
        return c === 'trend' ? ratio : `(${input.code} * (1 + ${ratio} * ${third.code}))`;
      }
      case 'npv': {
        const stream = this.slotFor(this.sub(a[0], ctx), ctx, 'NPV stream');
        const rate = this.slotFor(this.sub(a[1], ctx), ctx, 'NPV rate');
        const init = this.sub(a[2], ctx);
        const factor = this.slotFor(this.sub(a[3], ctx), ctx, 'NPV factor');
        const df = this.newStock(
          ctx,
          'NPV discount factor',
          (self) => ({ code: `(-${self} * ${rate.code} / (1 + ${rate.code} * C.dt))`, deps: new Set(rate.deps), flags: { ...noFlags(), settings: true } }),
          { code: '1', deps: new Set(), flags: noFlags() },
        );
        const ncum = this.newStock(
          ctx,
          'NPV cumulative',
          () => ({ code: `(${stream.code} * v[${df.index}])`, deps: new Set([...stream.deps, df.index]), flags: noFlags() }),
          init,
        );
        this.use(ctx, df.index, ncum.index, stream, factor);
        ctx.flags.settings = true;
        return `((v[${ncum.index}] + ${stream.code} * C.dt * v[${df.index}]) * ${factor.code})`;
      }
      case 'with lookup': {
        const tbl = a[1];
        if (tbl.type !== 'lookup') {
          return this.err(ctx, 'eq.lookupArg', 'The second argument of WITH LOOKUP must be a lookup table like ((0,0),(1,1))', undefined, tbl);
        }
        const ti = this.addTable({ points: (tbl as LookupExpr).points });
        const x = this.cx(a[0], ctx);
        return `RT.lk(T[${ti}], ${x})`;
      }
      case 'lookup':
      case 'lookup extrapolate':
      case 'lookup forward':
      case 'lookup backward':
      case 'lookup invert': {
        const ti = this.tableOf(a[0], ctx);
        const x = this.cx(a[1], ctx);
        if (ti < 0) return 'NaN';
        const fn = { lookup: 'lk', 'lookup extrapolate': 'lkExt', 'lookup forward': 'lkFwd', 'lookup backward': 'lkBwd', 'lookup invert': 'lkInv' }[c];
        return `RT.${fn}(T[${ti}], ${x})`;
      }
      case 'lookup area': {
        const ti = this.tableOf(a[0], ctx);
        const x0 = this.cx(a[1], ctx);
        const x1 = this.cx(a[2], ctx);
        if (ti < 0) return 'NaN';
        return `RT.lkArea(T[${ti}], ${x0}, ${x1})`;
      }
      case 'sum':
      case 'prod':
      case 'vmin':
      case 'vmax':
        return this.reducer(c, e, ctx);
      case 'elmcount': {
        const arg = a[0];
        if (arg.type !== 'ref' || !this.dimTable.dims.has(arg.canonical)) {
          return this.err(ctx, 'sub.unknownDimension', 'ELMCOUNT needs the name of a subscript range', { name: arg.type === 'ref' ? arg.name : '?' }, arg);
        }
        return numLit(this.dimTable.dims.get(arg.canonical)!.elements.length);
      }
      default:
        return this.err(ctx, 'eq.unknownFunction', `Unknown function "${e.name}"`, { name: e.name }, e);
    }
  }

  private collectBangDims(e: Expr, out: string[], ctx: Ctx): void {
    const visit = (x: Expr) => {
      if (x.type === 'call' && REDUCERS.has(x.canonical)) return; // nested reducers handle their own
      if ((x.type === 'ref' || x.type === 'call') && x.subscripts) {
        for (const s of x.subscripts) {
          if (!s.bang) continue;
          if (!this.dimTable.dims.has(s.canonical)) {
            this.err(ctx, 'sub.unknownDimension', `Unknown subscript range "${s.name}"`, { name: s.name }, s);
            continue;
          }
          if (!out.includes(s.canonical)) out.push(s.canonical);
        }
      }
      if (x.type === 'unary') visit(x.arg);
      else if (x.type === 'binary') {
        visit(x.left);
        visit(x.right);
      } else if (x.type === 'call') x.args.forEach(visit);
    };
    visit(e);
  }

  private reducer(c: string, e: CallExpr, ctx: Ctx): string {
    const arg = e.args[0];
    const bangDims: string[] = [];
    this.collectBangDims(arg, bangDims, ctx);
    if (!bangDims.length) return this.cx(arg, ctx);
    const parts: string[] = [];
    const dims = bangDims.map((d) => this.dimTable.dims.get(d)!);
    const combo = new Map(ctx.bang ?? []);
    const rec = (k: number) => {
      if (k === dims.length) {
        parts.push(this.cx(arg, { ...ctx, bang: new Map(combo) }));
        return;
      }
      for (const el of dims[k].elements) {
        combo.set(dims[k].canonical, el);
        rec(k + 1);
      }
    };
    rec(0);
    if (!parts.length) return c === 'prod' ? '1' : c === 'sum' ? '0' : 'NaN';
    switch (c) {
      case 'sum':
        return `(${parts.join(' + ')})`;
      case 'prod':
        return `(${parts.join(' * ')})`;
      case 'vmin':
        return parts.length === 1 ? parts[0] : `Math.min(${parts.join(', ')})`;
      default:
        return parts.length === 1 ? parts[0] : `Math.max(${parts.join(', ')})`;
    }
  }

  /* -------------------------------------------------------------- ordering */

  private slotName(s: Slot): string {
    return s.vi ? s.vi.v.name : s.label;
  }

  private reportCycle(code: string, cycle: number[], init: boolean): void {
    const names = [...new Set(cycle.map((i) => this.slotName(this.slots[i])))];
    const owners = [...new Set(cycle.map((i) => this.slots[i].vi).filter((v): v is VarInfo => !!v))];
    const list = names.join(' → ');
    for (const vi of owners) {
      this.report({
        severity: 'error',
        code,
        params: { names: names.join(', ') },
        message: init
          ? `Circular reference while computing initial values: ${list}`
          : `Simultaneous equations (circular reference without a stock): ${list}`,
        varId: vi.v.id,
        varName: vi.v.name,
        field: 'equation',
      });
      vi.broken = true;
    }
  }

  private computeOrdering(): { initOrder: number[]; stepOrder: number[] } | null {
    const slots = this.slots;
    const N = slots.length;
    const auxDeps: number[][] = slots.map((s) => (s.kind === 'aux' ? [...s.deps].filter((d) => slots[d].kind === 'aux') : []));
    const step = topoSort(N, auxDeps);
    if (step.cycles.length) {
      for (const c of step.cycles) this.reportCycle('eq.circular', c, false);
      return null;
    }
    // static & constant detection (dependencies come first in topo order)
    for (const i of step.order) {
      const s = slots[i];
      if (s.kind === 'initial') {
        s.isStatic = true;
        continue;
      }
      if (s.kind !== 'aux') continue;
      let isStatic = !s.flags.time && !s.flags.random && s.initCode === undefined;
      if (isStatic) {
        for (const d of s.deps) {
          const ds = slots[d];
          if (!(ds.kind === 'initial' || (ds.kind === 'aux' && ds.isStatic))) {
            isStatic = false;
            break;
          }
        }
      }
      s.isStatic = isStatic;
      s.isConst = isStatic && !s.internal && s.deps.size === 0 && !s.flags.settings && s.vi?.v.kind !== 'data';
    }
    const initDeps: number[][] = slots.map((s) => {
      if (s.isConst) return [];
      const src = s.kind === 'aux' ? (s.initCode !== undefined ? s.initDeps! : s.deps) : (s.initDeps ?? new Set<number>());
      return [...src].filter((d) => !slots[d].isConst);
    });
    const init = topoSort(N, initDeps);
    if (init.cycles.length) {
      for (const c of init.cycles) this.reportCycle('eq.circularInit', c, true);
      return null;
    }
    return {
      initOrder: init.order.filter((i) => !slots[i].isConst),
      stepOrder: step.order.filter((i) => slots[i].kind === 'aux' && !slots[i].isStatic),
    };
  }

  /* ---------------------------------------------------------- warnings */

  private checkUnused(): void {
    const used = new Set<VarInfo>();
    const uses = new Set<VarInfo>();
    for (const s of this.slots) {
      const owner = s.vi;
      const all = [...s.deps, ...(s.initDeps ?? [])];
      for (const d of all) {
        const target = this.slots[d].vi;
        if (target && target !== owner) {
          used.add(target);
          if (owner) uses.add(owner);
        }
      }
    }
    // lookup tables are used through calls (no slot); scan code for table usage
    const tableOwners = new Map<number, VarInfo>();
    for (const vi of this.varList) vi.tables?.forEach((t) => t >= 0 && tableOwners.set(t, vi));
    const tableRe = /T\[(\d+)\]/g;
    for (const s of this.slots) {
      for (const code of [s.code, s.initCode ?? '']) {
        for (const m of code.matchAll(tableRe)) {
          const vi = tableOwners.get(Number(m[1]));
          if (vi && vi !== s.vi) {
            used.add(vi);
            if (s.vi) uses.add(s.vi);
          }
        }
      }
    }
    for (const vi of this.varList) {
      if (vi.broken || vi.isStock || used.has(vi) || uses.has(vi)) continue;
      if (vi.v.kind === 'data' && !vi.isTable) continue;
      this.report({
        severity: 'warning',
        code: 'model.unusedVariable',
        params: { name: vi.v.name },
        message: `${vi.v.name} is not connected to the rest of the model`,
        varId: vi.v.id,
        varName: vi.v.name,
      });
    }
  }
}

export function compileModel(model: Model, opts: CompileOptions = {}): CompileResult {
  return new Compiler(model, opts).compile();
}

export type { DimInfo };
