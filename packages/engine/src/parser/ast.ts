/** AST of a Vensim expression. All nodes carry character offsets into the source text. */

export interface Span {
  start: number;
  end: number;
}

export interface NumExpr extends Span {
  type: 'num';
  value: number;
}

export interface StrExpr extends Span {
  type: 'str';
  value: string;
}

export interface SubscriptRef extends Span {
  /** As written (trimmed) */
  name: string;
  canonical: string;
  /** `dim!` (used inside SUM/PROD/VMIN/VMAX) */
  bang: boolean;
}

export interface RefExpr extends Span {
  type: 'ref';
  name: string;
  canonical: string;
  subscripts?: SubscriptRef[];
}

export interface CallExpr extends Span {
  type: 'call';
  name: string;
  canonical: string;
  nameStart: number;
  nameEnd: number;
  /** Subscripted lookup call: `tbl[region](x)` */
  subscripts?: SubscriptRef[];
  args: Expr[];
}

export interface UnaryExpr extends Span {
  type: 'unary';
  op: '-' | '+' | 'not';
  arg: Expr;
}

export type BinaryOp = '+' | '-' | '*' | '/' | '^' | '<' | '<=' | '>' | '>=' | '=' | '<>' | 'and' | 'or';

export interface BinaryExpr extends Span {
  type: 'binary';
  op: BinaryOp;
  left: Expr;
  right: Expr;
}

export interface LookupRange {
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

/** Lookup literal `( [(0,0)-(10,10)], (0,0), (5,3), (10,10) )` */
export interface LookupExpr extends Span {
  type: 'lookup';
  points: [number, number][];
  range?: LookupRange;
}

/** Constant list for subscripted constants: `1, 2, 3` or `1, 2; 3, 4;` */
export interface ListExpr extends Span {
  type: 'list';
  values: number[];
}

export type Expr = NumExpr | StrExpr | RefExpr | CallExpr | UnaryExpr | BinaryExpr | LookupExpr | ListExpr;

export interface ParseError {
  message: string;
  start: number;
  end: number;
}

/** Visits every node (pre-order). Return false from the visitor to skip children. */
export function walk(e: Expr, fn: (e: Expr, parent: Expr | null) => boolean | void, parent: Expr | null = null): void {
  if (fn(e, parent) === false) return;
  switch (e.type) {
    case 'unary':
      walk(e.arg, fn, e);
      break;
    case 'binary':
      walk(e.left, fn, e);
      walk(e.right, fn, e);
      break;
    case 'call':
      for (const a of e.args) walk(a, fn, e);
      break;
    default:
      break;
  }
}
