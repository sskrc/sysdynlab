import { canonicalName, type LookupTable, type Model, type Polarity, type Variable } from '@webvensim/model';
import { getBuiltin } from '../functions/registry';
import { walk, type CallExpr, type Expr } from '../parser/ast';
import { parseExpression } from '../parser/parser';
import { SPECIAL_VARIABLES } from '../parser/text';
import { stronglyConnected } from './graph';

export interface Loop {
  /** stable id built from the variable ids */
  id: string;
  /** variables in causal order; the last one feeds back into the first */
  varIds: string[];
  names: string[];
  polarity: '+' | '-' | '?';
  length: number;
}

export interface TreeNode {
  varId: string;
  name: string;
  children: TreeNode[];
  /** true if the variable already appeared on the path (cycle) */
  cycle?: boolean;
  /** true if children were cut off by the depth limit */
  truncated?: boolean;
}

export interface LoopOptions {
  /** maximum number of loops to return (default 500) */
  maxLoops?: number;
  /** only loops passing through this variable id */
  through?: string;
}

export interface Analysis {
  /** Direct inputs of a variable (ids), including those only used in the initial value. */
  causes(varId: string): string[];
  /** Direct outputs of a variable (ids). */
  uses(varId: string): string[];
  /** Inputs used only for the initial value of a stock. */
  initialCauses(varId: string): string[];
  /** Feedback loops (elementary cycles through the dynamic dependencies). */
  loops(opts?: LoopOptions): Loop[];
  /** Whether loop enumeration stopped at `maxLoops`. */
  readonly lastLoopsTruncated: boolean;
  /** Polarity of the causal link from -> to (annotated in the sketch, else inferred from the equation). */
  linkPolarity(fromId: string, toId: string): '+' | '-' | '?';
  /** Causes or uses tree up to `depth` levels. */
  tree(varId: string, direction: 'causes' | 'uses', depth?: number): TreeNode;
  /** Variable ids by canonical name */
  idOf(name: string): string | undefined;
}

interface VarDeps {
  v: Variable;
  canonical: string;
  /** dynamic dependencies (canonical names) */
  dyn: Set<string>;
  /** initial-value-only dependencies */
  init: Set<string>;
  /** expression used for structural polarity (rate for stocks) */
  ast: Expr | null;
}

function refsOf(e: Expr | null, out: Set<string>): void {
  if (!e) return;
  walk(e, (x) => {
    if (x.type === 'ref') {
      if (!SPECIAL_VARIABLES.has(x.canonical)) out.add(x.canonical);
    } else if (x.type === 'call') {
      if (x.canonical === 'elmcount') return false;
      if (!getBuiltin(x.canonical)) out.add(x.canonical);
    }
    return true;
  });
}

function parse(text: string | undefined): Expr | null {
  if (!text?.trim()) return null;
  return parseExpression(text).ast;
}

function buildDeps(v: Variable): VarDeps {
  const dyn = new Set<string>();
  const init = new Set<string>();
  let ast: Expr | null = null;
  const defs = [{ equation: v.equation, initial: v.initial }, ...(v.elementEquations ?? [])];
  defs.forEach((d, i) => {
    let eq = parse(d.equation);
    let initAst = parse(d.initial);
    if (eq?.type === 'call' && eq.canonical === 'integ' && eq.args.length === 2) {
      initAst = eq.args[1];
      eq = eq.args[0];
    }
    if (i === 0) ast = eq;
    refsOf(eq, dyn);
    refsOf(initAst, init);
  });
  for (const d of dyn) init.delete(d);
  return { v, canonical: canonicalName(v.name), dyn, init, ast };
}

/* ------------------------------------------------- structural polarity */

const comb = (a: number, b: number): number => (a === 0 ? b : b === 0 ? a : a === b ? a : NaN);
const mul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : a * b);

function tableMonotonicity(t: LookupTable | undefined): number {
  if (!t?.points?.length) return NaN;
  const pts = [...t.points].sort((a, b) => a[0] - b[0]);
  let up = false;
  let down = false;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i][1] > pts[i - 1][1]) up = true;
    if (pts[i][1] < pts[i - 1][1]) down = true;
  }
  if (up && !down) return 1;
  if (down && !up) return -1;
  return NaN;
}

const INCREASING_ALL_ARGS = new Set(['min', 'max', 'sum', 'vmin', 'vmax']);
const INCREASING_ARG0 = new Set([
  'smooth', 'smoothi', 'smooth3', 'smooth3i', 'smooth n',
  'delay1', 'delay1i', 'delay3', 'delay3i', 'delay n', 'delay fixed',
  'exp', 'ln', 'log', 'sqrt', 'arctan', 'arcsin', 'tanh', 'sinh',
  'integer', 'quantum', 'game', 'initial', 'reinitial', 'active initial', 'forecast', 'integ',
]);

class PolarityAnalyzer {
  constructor(private readonly tables: (name: string) => LookupTable | undefined) {}

  /** Sign of the value of e assuming all variables are positive. */
  val(e: Expr): number {
    switch (e.type) {
      case 'num':
        return Math.sign(e.value);
      case 'ref':
        return 1;
      case 'unary':
        return e.op === '-' ? -this.val(e.arg) : e.op === '+' ? this.val(e.arg) : NaN;
      case 'binary':
        switch (e.op) {
          case '+':
            return comb(this.val(e.left), this.val(e.right));
          case '-':
            return comb(this.val(e.left), -this.val(e.right));
          case '*':
          case '/':
            return this.val(e.left) * this.val(e.right);
          case '^':
            return this.val(e.left) > 0 ? 1 : NaN;
          default:
            return NaN;
        }
      case 'call':
        if (INCREASING_ALL_ARGS.has(e.canonical) || INCREASING_ARG0.has(e.canonical)) return this.val(e.args[0]);
        if (e.canonical === 'abs') return 1;
        return NaN;
      default:
        return NaN;
    }
  }

  /** Sign of d(e)/d(target): 0 = independent, ±1 = monotone, NaN = unknown. */
  sign(e: Expr, target: string): number {
    switch (e.type) {
      case 'num':
      case 'str':
      case 'lookup':
      case 'list':
        return 0;
      case 'ref':
        return e.canonical === target ? 1 : 0;
      case 'unary': {
        const s = this.sign(e.arg, target);
        if (e.op === '-') return -s;
        if (e.op === '+') return s;
        return s === 0 ? 0 : NaN;
      }
      case 'binary': {
        const sl = this.sign(e.left, target);
        const sr = this.sign(e.right, target);
        switch (e.op) {
          case '+':
            return comb(sl, sr);
          case '-':
            return comb(sl, -sr);
          case '*':
            return comb(mul(sl, this.val(e.right)), mul(this.val(e.left), sr));
          case '/':
            return comb(mul(sl, this.val(e.right)), -mul(this.val(e.left), sr));
          case '^':
            if (sr !== 0) return NaN;
            if (sl === 0) return 0;
            return e.right.type === 'num' ? sl * Math.sign(e.right.value) : NaN;
          default:
            return sl === 0 && sr === 0 ? 0 : NaN;
        }
      }
      case 'call':
        return this.callSign(e, target);
    }
  }

  private callSign(e: CallExpr, target: string): number {
    const args = e.args.map((a) => this.sign(a, target));
    const any = args.some((s) => s !== 0);
    if (!any) return 0;
    const c = e.canonical;
    if (INCREASING_ALL_ARGS.has(c)) return args.reduce(comb, 0);
    if (INCREASING_ARG0.has(c)) return args.slice(1).some((s) => s !== 0) ? NaN : args[0];
    switch (c) {
      case 'if then else':
        return args[0] !== 0 ? NaN : comb(args[1], args[2]);
      case 'xidz':
      case 'zidz':
        if (args[2] !== undefined && args[2] !== 0) return NaN;
        return comb(mul(args[0], this.val(e.args[1])), -mul(this.val(e.args[0]), args[1]));
      case 'sample if true':
        return args[0] !== 0 || args[2] !== 0 ? NaN : args[1];
      case 'with lookup': {
        const t = e.args[1];
        if (t.type !== 'lookup') return NaN;
        return mul(args[0], tableMonotonicity({ points: t.points }));
      }
      case 'lookup':
      case 'lookup extrapolate':
      case 'lookup forward':
      case 'lookup backward': {
        const tn = e.args[0];
        if (tn.type !== 'ref' || args[0] !== 0) return NaN;
        return mul(args[1], tableMonotonicity(this.tables(tn.canonical)));
      }
      default:
        break;
    }
    if (!getBuiltin(c) && e.args.length === 1) {
      // call of a lookup variable
      return mul(args[0], tableMonotonicity(this.tables(c)));
    }
    return NaN;
  }
}

/* ------------------------------------------------------------- Johnson */

function johnson(n: number, adj: number[][], maxLoops: number, onlyFirst: boolean): { cycles: number[][]; truncated: boolean } {
  const cycles: number[][] = [];
  let truncated = false;
  const blocked = new Uint8Array(n);
  const B: Set<number>[] = Array.from({ length: n }, () => new Set());
  const stack: number[] = [];

  const unblock = (u: number) => {
    const work = [u];
    while (work.length) {
      const x = work.pop()!;
      if (!blocked[x]) continue;
      blocked[x] = 0;
      for (const w of B[x]) work.push(w);
      B[x].clear();
    }
  };

  let s = 0;
  while (s < n && !truncated) {
    // SCCs of the subgraph induced by vertices >= s
    const sub = adj.map((list, v) => (v < s ? [] : list.filter((w) => w >= s)));
    const sccs = stronglyConnected(n, sub);
    let best: number[] | null = null;
    let bestMin = Infinity;
    for (const comp of sccs) {
      const min = Math.min(...comp);
      if (min < s) continue;
      const nontrivial = comp.length > 1 || sub[comp[0]].includes(comp[0]);
      if (nontrivial && min < bestMin) {
        bestMin = min;
        best = comp;
      }
    }
    if (!best) break;
    s = bestMin;
    const inComp = new Set(best);
    for (const v of best) {
      blocked[v] = 0;
      B[v].clear();
    }
    const start = s;
    const circuit = (v: number): boolean => {
      let found = false;
      stack.push(v);
      blocked[v] = 1;
      for (const w of sub[v]) {
        if (!inComp.has(w)) continue;
        if (w === start) {
          cycles.push([...stack]);
          if (cycles.length >= maxLoops) {
            truncated = true;
            stack.pop();
            return true;
          }
          found = true;
        } else if (!blocked[w]) {
          if (circuit(w)) found = true;
          if (truncated) {
            stack.pop();
            return true;
          }
        }
      }
      if (found) unblock(v);
      else for (const w of sub[v]) if (inComp.has(w)) B[w].add(v);
      stack.pop();
      return found;
    };
    circuit(start);
    if (onlyFirst) break;
    s++;
  }
  return { cycles, truncated };
}

/* ------------------------------------------------------------ analyze */

export function analyze(model: Model): Analysis {
  const vars = Object.values(model.variables ?? {});
  const byName = new Map<string, VarDeps>();
  const byId = new Map<string, VarDeps>();
  for (const v of vars) {
    const d = buildDeps(v);
    if (!byName.has(d.canonical)) byName.set(d.canonical, d);
    byId.set(v.id, d);
  }
  const idOfName = (c: string) => byName.get(c)?.v.id;

  const causesDyn = new Map<string, string[]>();
  const causesInit = new Map<string, string[]>();
  const usesMap = new Map<string, Set<string>>();
  for (const d of byId.values()) {
    const dyn = [...d.dyn].map(idOfName).filter((x): x is string => !!x && x !== undefined);
    const init = [...d.init].map(idOfName).filter((x): x is string => !!x);
    causesDyn.set(d.v.id, dyn);
    causesInit.set(d.v.id, init);
    for (const c of [...dyn, ...init]) {
      if (!usesMap.has(c)) usesMap.set(c, new Set());
      usesMap.get(c)!.add(d.v.id);
    }
  }

  // sketch annotations: element id -> var id
  const elementVar = new Map<string, string>();
  for (const e of Object.values(model.elements ?? {})) if ('varId' in e && e.varId) elementVar.set(e.id, e.varId);
  const annotated = new Map<string, Polarity>();
  for (const c of Object.values(model.connectors ?? {})) {
    const f = elementVar.get(c.from);
    const t = elementVar.get(c.to);
    if (f && t && (c.polarity === '+' || c.polarity === '-')) annotated.set(`${f}>${t}`, c.polarity);
  }

  const polarity = new PolarityAnalyzer((name) => {
    const d = byName.get(name);
    return d?.v.lookup;
  });

  const linkPolarity = (fromId: string, toId: string): '+' | '-' | '?' => {
    const a = annotated.get(`${fromId}>${toId}`);
    if (a === '+' || a === '-') return a;
    const from = byId.get(fromId);
    const to = byId.get(toId);
    if (!from || !to || !to.ast) return '?';
    let s = polarity.sign(to.ast, from.canonical);
    if (to.v.lookup && to.v.kind !== 'lookup' && to.v.kind !== 'stock') s = mul(s, tableMonotonicity(to.v.lookup));
    return s === 1 ? '+' : s === -1 ? '-' : '?';
  };

  let lastTruncated = false;

  const loops = (opts: LoopOptions = {}): Loop[] => {
    const maxLoops = opts.maxLoops ?? 500;
    const ids = vars.map((v) => v.id);
    if (opts.through) {
      const i = ids.indexOf(opts.through);
      if (i < 0) return [];
      ids.splice(i, 1);
      ids.unshift(opts.through);
    }
    const index = new Map(ids.map((id, i) => [id, i]));
    const adj: number[][] = ids.map(() => []);
    for (const id of ids) {
      for (const c of causesDyn.get(id) ?? []) {
        const from = index.get(c);
        const to = index.get(id)!;
        if (from !== undefined && !adj[from].includes(to)) adj[from].push(to);
      }
    }
    const { cycles, truncated } = johnson(ids.length, adj, maxLoops, !!opts.through);
    lastTruncated = truncated;
    const out = cycles.map((cyc) => {
      const varIds = cyc.map((i) => ids[i]);
      let sign: '+' | '-' | '?' = '+';
      for (let k = 0; k < varIds.length; k++) {
        const p = linkPolarity(varIds[k], varIds[(k + 1) % varIds.length]);
        if (p === '?') {
          sign = '?';
          break;
        }
        if (p === '-') sign = sign === '+' ? '-' : '+';
      }
      // rotate so that the id is stable regardless of the starting vertex
      let minK = 0;
      for (let k = 1; k < varIds.length; k++) if (varIds[k] < varIds[minK]) minK = k;
      const rotated = [...varIds.slice(minK), ...varIds.slice(0, minK)];
      return {
        id: rotated.join('>'),
        varIds,
        names: varIds.map((id) => byId.get(id)?.v.name ?? id),
        polarity: sign,
        length: varIds.length,
      } satisfies Loop;
    });
    out.sort((a, b) => a.length - b.length || a.names.join(' ').localeCompare(b.names.join(' ')));
    return out;
  };

  const causes = (id: string) => [...new Set([...(causesDyn.get(id) ?? []), ...(causesInit.get(id) ?? [])])];
  const uses = (id: string) => [...(usesMap.get(id) ?? [])];

  const tree = (varId: string, direction: 'causes' | 'uses', depth = 3): TreeNode => {
    const next = direction === 'causes' ? causes : uses;
    const build = (id: string, level: number, path: Set<string>): TreeNode => {
      const node: TreeNode = { varId: id, name: byId.get(id)?.v.name ?? id, children: [] };
      if (path.has(id)) {
        node.cycle = true;
        return node;
      }
      const kids = next(id);
      if (level >= depth) {
        if (kids.length) node.truncated = true;
        return node;
      }
      path.add(id);
      node.children = kids
        .map((k) => build(k, level + 1, path))
        .sort((a, b) => a.name.localeCompare(b.name));
      path.delete(id);
      return node;
    };
    return build(varId, 0, new Set());
  };

  return {
    causes,
    uses,
    initialCauses: (id) => causesInit.get(id) ?? [],
    loops,
    get lastLoopsTruncated() {
      return lastTruncated;
    },
    linkPolarity,
    tree,
    idOf: (name) => idOfName(canonicalName(name)),
  };
}
