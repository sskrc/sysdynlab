import { canonicalName, DEFAULT_SETTINGS, type Model, type Variable } from '@sysdynlab/model';
import type { Diagnostic, DiagnosticField } from '../diagnostics';
import { getBuiltin, getExtension } from '../functions/registry';
import type { Expr } from '../parser/ast';
import { parseExpression } from '../parser/parser';
import {
  formatUnits,
  isDimensionless,
  parseUnits,
  unitsDiv,
  unitsEqual,
  unitsMul,
  unitsPow,
  type UnitMap,
} from './units';

/**
 * Inferred units of an expression:
 * - known: definite units
 * - flex: unknown (variable without units, unsupported construct) — never reported
 * - lit: a plain number — dimensionless in * and /, flexible in + and -
 */
type U = { k: 'known'; u: UnitMap } | { k: 'flex' } | { k: 'lit' };

const FLEX: U = { k: 'flex' };
const LIT: U = { k: 'lit' };
const known = (u: UnitMap): U => ({ k: 'known', u });
const DMNL: U = known(new Map());

interface Ctx {
  v: Variable;
  field: DiagnosticField;
  defIndex: number;
  reported: boolean;
}

/**
 * Dimensional consistency check. Returns warnings (never errors):
 * units.parse, units.mismatch, units.stockRate, units.declared, units.function, units.delayTime.
 */
export function checkUnits(model: Model): Diagnostic[] {
  const diags: Diagnostic[] = [];
  const display = new Map<string, string>();
  const settings = { ...DEFAULT_SETTINGS, ...(model.settings ?? {}) };
  const timeParsed = parseUnits(settings.timeUnits, display);
  const timeU: U = timeParsed.ok && settings.timeUnits?.trim() ? known(timeParsed.units) : FLEX;

  const declared = new Map<string, U>();
  const vars = new Map<string, Variable>();
  for (const v of Object.values(model.variables ?? {})) {
    const c = canonicalName(v.name);
    vars.set(c, v);
    if (!v.units?.trim()) {
      declared.set(c, FLEX);
      continue;
    }
    const p = parseUnits(v.units, display);
    if (!p.ok) {
      diags.push({
        severity: 'warning',
        code: 'units.parse',
        params: { name: v.name, units: v.units, detail: p.error ?? '' },
        message: `${v.name}: cannot understand the units "${v.units}" (${p.error})`,
        varId: v.id,
        varName: v.name,
        field: 'units',
      });
      declared.set(c, FLEX);
    } else {
      declared.set(c, known(p.units));
    }
  }

  const fmt = (u: UnitMap) => formatUnits(u, display);

  const warn = (ctx: Ctx, code: string, message: string, params: Record<string, string | number>, node?: Expr) => {
    if (ctx.reported) return;
    ctx.reported = true;
    diags.push({
      severity: 'warning',
      code,
      params: { name: ctx.v.name, ...params },
      message: `${ctx.v.name}: ${message}`,
      varId: ctx.v.id,
      varName: ctx.v.name,
      field: ctx.field,
      defIndex: ctx.defIndex,
      start: node?.start,
      end: node?.end,
    });
  };

  /** Combines two operands that must have the same units (+, -, comparisons, MIN, ...). */
  const same = (ctx: Ctx, a: U, b: U, node: Expr): U => {
    if (a.k === 'known' && b.k === 'known') {
      if (!unitsEqual(a.u, b.u)) {
        warn(ctx, 'units.mismatch', `units do not match: ${fmt(a.u)} vs ${fmt(b.u)}`, { left: fmt(a.u), right: fmt(b.u) }, node);
      }
      return a;
    }
    if (a.k === 'known') return a;
    if (b.k === 'known') return b;
    if (a.k === 'lit' && b.k === 'lit') return LIT;
    return FLEX;
  };

  const asFactor = (a: U): UnitMap | null => (a.k === 'known' ? a.u : a.k === 'lit' ? new Map() : null);

  const checkTimeArg = (ctx: Ctx, a: U, node: Expr, fn: string) => {
    if (a.k !== 'known' || timeU.k !== 'known') return;
    if (!unitsEqual(a.u, timeU.u)) {
      warn(ctx, 'units.delayTime', `the time argument of ${fn} should have time units (${fmt(timeU.u)}) but has ${fmt(a.u)}`, { fn, expected: fmt(timeU.u), actual: fmt(a.u) }, node);
    }
  };

  const infer = (e: Expr, ctx: Ctx): U => {
    switch (e.type) {
      case 'num':
        return LIT;
      case 'str':
      case 'lookup':
      case 'list':
        return FLEX;
      case 'ref': {
        switch (e.canonical) {
          case 'time':
          case 'time step':
          case 'initial time':
          case 'final time':
          case 'saveper':
            return timeU;
          default: {
            const v = vars.get(e.canonical);
            if (!v || v.kind === 'lookup') return FLEX;
            return declared.get(e.canonical) ?? FLEX;
          }
        }
      }
      case 'unary': {
        const a = infer(e.arg, ctx);
        return e.op === 'not' ? DMNL : a;
      }
      case 'binary': {
        const l = infer(e.left, ctx);
        const r = infer(e.right, ctx);
        switch (e.op) {
          case '+':
          case '-':
            return same(ctx, l, r, e);
          case '*':
          case '/': {
            const a = asFactor(l);
            const b = asFactor(r);
            if (!a || !b) return FLEX;
            if (l.k === 'lit' && r.k === 'lit') return LIT;
            return known(e.op === '*' ? unitsMul(a, b) : unitsDiv(a, b));
          }
          case '^': {
            if (l.k === 'lit') return LIT;
            if (l.k === 'flex') return FLEX;
            if (isDimensionless(l.u)) return DMNL;
            const p = e.right.type === 'num' ? e.right.value : e.right.type === 'unary' && e.right.op === '-' && e.right.arg.type === 'num' ? -e.right.arg.value : NaN;
            return Number.isFinite(p) ? known(unitsPow(l.u, p)) : FLEX;
          }
          case 'and':
          case 'or':
            return DMNL;
          default:
            same(ctx, l, r, e);
            return DMNL;
        }
      }
      case 'call': {
        const c = e.canonical;
        const args = e.args.map((a) => infer(a, ctx));
        const b = getBuiltin(c);
        if (b) {
          b.timeArgs?.forEach((i) => {
            if (e.args[i]) checkTimeArg(ctx, args[i], e.args[i], b.name);
          });
          switch (b.units) {
            case 'same0':
              return args[0] ?? FLEX;
            case 'same1':
              return args[1] ?? FLEX;
            case 'dmnl':
              return DMNL;
            case 'dmnl-arg': {
              const a = args[0];
              if (a?.k === 'known' && !isDimensionless(a.u)) {
                warn(ctx, 'units.function', `the argument of ${b.name} should be dimensionless but has ${fmt(a.u)}`, { fn: b.name, actual: fmt(a.u) }, e.args[0]);
              }
              return DMNL;
            }
            case 'minmax':
              return args.reduce((acc, a) => same(ctx, acc, a, e), LIT as U);
            case 'ite':
              return same(ctx, args[1], args[2], e);
            case 'div01': {
              const x = asFactor(args[0]);
              const y = asFactor(args[1]);
              if (!x || !y) return FLEX;
              const r = known(unitsDiv(x, y));
              if (args[2]) same(ctx, r, args[2], e);
              return r;
            }
            case 'pow': {
              const p = e.args[1]?.type === 'num' ? e.args[1].value : NaN;
              const a = args[0];
              if (a.k !== 'known') return a.k === 'lit' ? LIT : FLEX;
              return Number.isFinite(p) ? known(unitsPow(a.u, p)) : isDimensionless(a.u) ? DMNL : FLEX;
            }
            case 'sqrt': {
              const a = args[0];
              if (a.k !== 'known') return a.k === 'lit' ? LIT : FLEX;
              return known(unitsPow(a.u, 0.5));
            }
            case 'time-inv':
              return timeU.k === 'known' ? known(unitsPow(timeU.u, -1)) : FLEX;
            case 'ramp': {
              const a = asFactor(args[0]);
              return a && timeU.k === 'known' ? known(unitsMul(a, timeU.u)) : FLEX;
            }
            case 'integ': {
              const a = asFactor(args[0]);
              return a && timeU.k === 'known' ? known(unitsMul(a, timeU.u)) : FLEX;
            }
            case 'lookup': {
              const t = e.args[0];
              if (t?.type === 'ref') return declared.get(t.canonical) ?? FLEX;
              return FLEX;
            }
            default:
              return FLEX;
          }
        }
        const ext = getExtension(c);
        if (ext) {
          if (ext.units === 'same-as-first') return args[0] ?? FLEX;
          if (ext.units === 'dimensionless') return DMNL;
          return FLEX;
        }
        // lookup variable call: result has the units of the lookup variable
        const v = vars.get(c);
        if (v) return declared.get(c) ?? FLEX;
        return FLEX;
      }
    }
  };

  for (const v of Object.values(model.variables ?? {})) {
    if (v.kind === 'lookup' || v.kind === 'data') continue;
    const c = canonicalName(v.name);
    const decl = declared.get(c) ?? FLEX;
    const defs = [{ equation: v.equation, initial: v.initial }, ...(v.elementEquations ?? [])];
    defs.forEach((d, defIndex) => {
      let eq = d.equation?.trim() ? parseExpression(d.equation).ast : null;
      let init = d.initial?.trim() ? parseExpression(d.initial).ast : null;
      let initField: DiagnosticField = 'initial';
      if (eq?.type === 'call' && eq.canonical === 'integ' && eq.args.length === 2) {
        init = eq.args[1];
        eq = eq.args[0];
        initField = 'equation';
      }
      const isStock = v.kind === 'stock' || initField === 'equation';
      if (eq && eq.type !== 'list') {
        const ctx: Ctx = { v, field: 'equation', defIndex, reported: false };
        const u = infer(eq, ctx);
        if (!ctx.reported && decl.k === 'known' && u.k === 'known' && !v.lookup) {
          if (isStock) {
            if (timeU.k === 'known') {
              const expected = unitsDiv(decl.u, timeU.u);
              if (!unitsEqual(expected, u.u)) {
                warn(ctx, 'units.stockRate', `the net flow has units ${fmt(u.u)} but the stock needs ${fmt(expected)}`, { expected: fmt(expected), actual: fmt(u.u) }, eq);
              }
            }
          } else if (!unitsEqual(decl.u, u.u)) {
            warn(ctx, 'units.declared', `the equation has units ${fmt(u.u)} but the variable is declared as ${fmt(decl.u)}`, { expected: fmt(decl.u), actual: fmt(u.u) }, eq);
          }
        }
      }
      if (init && isStock) {
        const ctx: Ctx = { v, field: initField, defIndex, reported: false };
        const u = infer(init, ctx);
        if (!ctx.reported && decl.k === 'known' && u.k === 'known' && !unitsEqual(decl.u, u.u)) {
          warn(ctx, 'units.declared', `the initial value has units ${fmt(u.u)} but the stock is declared as ${fmt(decl.u)}`, { expected: fmt(decl.u), actual: fmt(u.u) }, init);
        }
      }
    });
  }
  return diags;
}

/** Normalized display form of a units string (e.g. "people / years" -> "people/year"). */
export function normalizeUnits(text: string): string | null {
  const display = new Map<string, string>();
  const p = parseUnits(text, display);
  return p.ok ? formatUnits(p.units, display) : null;
}
