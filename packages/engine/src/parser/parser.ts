import type {
  BinaryOp,
  CallExpr,
  Expr,
  ListExpr,
  LookupExpr,
  LookupRange,
  ParseError,
  RefExpr,
  SubscriptRef,
} from './ast';
import { tokenize, TokenizeError, type Token } from './tokenizer';

/** Vensim's :NA: value */
export const NA = -1e38;

export interface ParseResult {
  /** null when the text is empty or has a syntax error */
  ast: Expr | null;
  errors: ParseError[];
}

class SyntaxError_ extends Error implements ParseError {
  constructor(
    message: string,
    public start: number,
    public end: number,
  ) {
    super(message);
  }
}

const CMP_OPS = new Set(['=', '<>', '<', '>', '<=', '>=']);

function describe(t: Token): string {
  if (t.type === 'eof') return 'end of equation';
  if (t.type === 'name') return `'${t.text}'`;
  return `'${t.text}'`;
}

class Parser {
  private pos = 0;

  constructor(
    private readonly tokens: Token[],
    private readonly text: string,
  ) {}

  private peek(o = 0): Token {
    return this.tokens[Math.min(this.pos + o, this.tokens.length - 1)];
  }

  private next(): Token {
    const t = this.tokens[this.pos];
    if (this.pos < this.tokens.length - 1) this.pos++;
    return t;
  }

  private isOp(t: Token, op: string): boolean {
    return t.type === 'op' && t.text === op;
  }

  private isKw(t: Token, kw: string): boolean {
    return t.type === 'kw' && t.canonical === kw;
  }

  private fail(message: string, t: Token = this.peek()): never {
    throw new SyntaxError_(message, t.start, Math.max(t.end, t.start + 1));
  }

  private expectOp(op: string, context?: string): Token {
    const t = this.peek();
    if (!this.isOp(t, op)) {
      this.fail(`Expected '${op}'${context ? ` ${context}` : ''} but found ${describe(t)}`);
    }
    return this.next();
  }

  parseTop(): Expr | null {
    if (this.peek().type === 'eof') return null;
    const first = this.parseOr();
    const t = this.peek();
    if ((this.isOp(t, ',') || this.isOp(t, ';')) && numericLiteral(first) !== undefined) {
      return this.parseList(first);
    }
    if (t.type !== 'eof') {
      if (t.type === 'name' || t.type === 'num') this.fail(`Unexpected ${describe(t)} (missing operator?)`);
      if (this.isOp(t, ')')) this.fail("Unmatched ')'");
      this.fail(`Unexpected ${describe(t)}`);
    }
    return first;
  }

  private parseList(first: Expr): ListExpr {
    const values = [numericLiteral(first)!];
    for (;;) {
      const t = this.peek();
      if (this.isOp(t, ',') || this.isOp(t, ';')) {
        this.next();
        if (this.peek().type === 'eof') break; // trailing ';'
        const e = this.parseUnary();
        const v = numericLiteral(e);
        if (v === undefined) this.fail('Constant lists may only contain numbers', this.tokens[this.pos - 1]);
        values.push(v);
      } else if (t.type === 'eof') {
        break;
      } else {
        this.fail(`Unexpected ${describe(t)} in constant list`);
      }
    }
    return { type: 'list', values, start: first.start, end: this.tokens[this.pos - 1]?.end ?? first.end };
  }

  private parseOr(): Expr {
    let left = this.parseAnd();
    while (this.isKw(this.peek(), 'OR')) {
      this.next();
      const right = this.parseAnd();
      left = bin('or', left, right);
    }
    return left;
  }

  private parseAnd(): Expr {
    let left = this.parseNot();
    while (this.isKw(this.peek(), 'AND')) {
      this.next();
      const right = this.parseNot();
      left = bin('and', left, right);
    }
    return left;
  }

  private parseNot(): Expr {
    const t = this.peek();
    if (this.isKw(t, 'NOT')) {
      this.next();
      const arg = this.parseNot();
      return { type: 'unary', op: 'not', arg, start: t.start, end: arg.end };
    }
    return this.parseCmp();
  }

  private parseCmp(): Expr {
    let left = this.parseAdd();
    for (;;) {
      const t = this.peek();
      if (t.type === 'op' && CMP_OPS.has(t.text)) {
        this.next();
        const right = this.parseAdd();
        left = bin(t.text as BinaryOp, left, right);
      } else {
        return left;
      }
    }
  }

  private parseAdd(): Expr {
    let left = this.parseMul();
    for (;;) {
      const t = this.peek();
      if (this.isOp(t, '+') || this.isOp(t, '-')) {
        this.next();
        const right = this.parseMul();
        left = bin(t.text as BinaryOp, left, right);
      } else {
        return left;
      }
    }
  }

  private parseMul(): Expr {
    let left = this.parseUnary();
    for (;;) {
      const t = this.peek();
      if (this.isOp(t, '*') || this.isOp(t, '/')) {
        this.next();
        const right = this.parseUnary();
        left = bin(t.text as BinaryOp, left, right);
      } else {
        return left;
      }
    }
  }

  private parseUnary(): Expr {
    const t = this.peek();
    if (this.isOp(t, '-') || this.isOp(t, '+')) {
      this.next();
      const arg = this.parseUnary();
      return { type: 'unary', op: t.text as '-' | '+', arg, start: t.start, end: arg.end };
    }
    if (this.isKw(t, 'NOT')) return this.parseNot();
    return this.parsePow();
  }

  /**
   * `^` binds tighter than unary minus (-2^2 = -4) and is right-associative
   * like in Vensim (2^3^2 = 2^9); the exponent may carry a sign (2^-1).
   */
  private parsePow(): Expr {
    const base = this.parsePrimary();
    if (!this.isOp(this.peek(), '^')) return base;
    this.next();
    const exponent = this.parseUnary();
    return bin('^', base, exponent);
  }

  private parsePrimary(): Expr {
    const t = this.peek();
    switch (t.type) {
      case 'num':
        this.next();
        return { type: 'num', value: t.value!, start: t.start, end: t.end };
      case 'str':
        this.next();
        return { type: 'str', value: t.text, start: t.start, end: t.end };
      case 'kw':
        if (t.canonical === 'NA') {
          this.next();
          return { type: 'num', value: NA, start: t.start, end: t.end };
        }
        if (t.canonical === 'AND' || t.canonical === 'OR') return this.fail(`Missing operand before ${t.text}`);
        return this.fail(`Unsupported keyword ${t.text}`);
      case 'name':
        return this.parseName();
      case 'op':
        if (t.text === '(') {
          if (this.looksLikeLookup()) return this.parseLookup();
          this.next();
          if (this.isOp(this.peek(), ')')) this.fail('Empty parentheses');
          const e = this.parseOr();
          this.expectOp(')', 'to close parenthesis');
          return e;
        }
        if (t.text === ')' || t.text === ',') this.fail(`Missing operand before ${describe(t)}`);
        if (['*', '/', '^', '=', '<', '>', '<=', '>=', '<>'].includes(t.text)) this.fail(`Missing operand before ${describe(t)}`);
        return this.fail(`Unexpected ${describe(t)}`);
      default:
        return this.fail(this.pos === 0 ? 'Empty expression' : 'Unexpected end of equation (missing operand?)');
    }
  }

  private looksLikeLookup(): boolean {
    const t1 = this.peek(1);
    if (this.isOp(t1, '[')) return true;
    if (!this.isOp(t1, '(')) return false;
    let k = 2;
    const t2 = this.peek(k);
    if (this.isOp(t2, '-') || this.isOp(t2, '+')) k++;
    return this.peek(k).type === 'num' && this.isOp(this.peek(k + 1), ',');
  }

  private signedNumber(): number {
    let sign = 1;
    while (this.isOp(this.peek(), '-') || this.isOp(this.peek(), '+')) {
      if (this.next().text === '-') sign = -sign;
    }
    const t = this.peek();
    if (t.type === 'kw' && t.canonical === 'NA') {
      this.next();
      return NA;
    }
    if (t.type !== 'num') this.fail(`Expected a number in lookup but found ${describe(t)}`);
    this.next();
    return sign * t.value!;
  }

  private point(): [number, number] {
    this.expectOp('(', 'to start a lookup point');
    const x = this.signedNumber();
    this.expectOp(',', 'in lookup point');
    const y = this.signedNumber();
    this.expectOp(')', 'to close lookup point');
    return [x, y];
  }

  private parseLookup(): LookupExpr {
    const open = this.expectOp('(');
    let range: LookupRange | undefined;
    if (this.isOp(this.peek(), '[')) {
      this.next();
      const [xMin, yMin] = this.point();
      this.expectOp('-', 'in lookup range');
      const [xMax, yMax] = this.point();
      range = { xMin, yMin, xMax, yMax };
      // optional reference points
      while (this.isOp(this.peek(), ',')) {
        this.next();
        this.point();
      }
      this.expectOp(']', 'to close lookup range');
      if (this.isOp(this.peek(), ',')) this.next();
    }
    const points: [number, number][] = [];
    if (!this.isOp(this.peek(), ')')) {
      points.push(this.point());
      while (this.isOp(this.peek(), ',')) {
        this.next();
        points.push(this.point());
      }
    }
    const close = this.expectOp(')', 'to close lookup');
    return { type: 'lookup', points, range, start: open.start, end: close.end };
  }

  private parseSubscripts(): SubscriptRef[] {
    this.expectOp('[');
    const subs: SubscriptRef[] = [];
    for (;;) {
      const t = this.peek();
      if (t.type !== 'name' && t.type !== 'num') this.fail(`Expected a subscript but found ${describe(t)}`);
      this.next();
      let bang = false;
      let end = t.end;
      if (this.isOp(this.peek(), '!')) {
        end = this.next().end;
        bang = true;
      }
      const name = t.type === 'num' ? t.text : t.text;
      subs.push({ name, canonical: t.canonical ?? t.text.toLowerCase(), bang, start: t.start, end });
      if (this.isOp(this.peek(), ',')) {
        this.next();
        continue;
      }
      this.expectOp(']', 'to close subscripts');
      return subs;
    }
  }

  /** `TABBED ARRAY( 1 2 3 \n 4 5 6 )` -> constant list */
  private parseTabbedArray(start: number): ListExpr {
    this.expectOp('(');
    const values: number[] = [];
    while (!this.isOp(this.peek(), ')')) {
      if (this.peek().type === 'eof') this.fail("Expected ')' to close TABBED ARRAY");
      values.push(this.signedNumber());
    }
    const close = this.next();
    return { type: 'list', values, start, end: close.end };
  }

  private parseName(): RefExpr | CallExpr | ListExpr {
    const t = this.next();
    if (t.canonical === 'tabbed array' && this.isOp(this.peek(), '(')) return this.parseTabbedArray(t.start);
    let subscripts: SubscriptRef[] | undefined;
    let end = t.end;
    if (this.isOp(this.peek(), '[')) {
      subscripts = this.parseSubscripts();
      end = this.tokens[this.pos - 1].end;
    }
    if (this.isOp(this.peek(), '(')) {
      this.next();
      const args: Expr[] = [];
      if (!this.isOp(this.peek(), ')')) {
        for (;;) {
          if (this.isOp(this.peek(), ',')) this.fail('Missing function argument');
          args.push(this.parseOr());
          if (this.isOp(this.peek(), ',')) {
            this.next();
            continue;
          }
          break;
        }
      }
      const close = this.expectOp(')', `to close the call of ${t.text}`);
      return {
        type: 'call',
        name: t.text,
        canonical: t.canonical!,
        nameStart: t.start,
        nameEnd: t.end,
        subscripts,
        args,
        start: t.start,
        end: close.end,
      };
    }
    return { type: 'ref', name: t.text, canonical: t.canonical!, subscripts, start: t.start, end };
  }

  get source(): string {
    return this.text;
  }
}

function bin(op: BinaryOp, left: Expr, right: Expr): Expr {
  return { type: 'binary', op, left, right, start: left.start, end: right.end };
}

/** Value of a numeric literal (optionally with unary sign), else undefined. */
export function numericLiteral(e: Expr): number | undefined {
  if (e.type === 'num') return e.value;
  if (e.type === 'unary' && (e.op === '-' || e.op === '+')) {
    const v = numericLiteral(e.arg);
    return v === undefined ? undefined : e.op === '-' ? -v : v;
  }
  return undefined;
}

/**
 * Parses a Vensim expression (the right-hand side of an equation).
 * Never throws; syntax errors are returned with character spans.
 */
export function parseExpression(text: string): ParseResult {
  let tokens: Token[];
  try {
    tokens = tokenize(text);
  } catch (e) {
    if (e instanceof TokenizeError) return { ast: null, errors: [{ message: e.message, start: e.start, end: e.end }] };
    throw e;
  }
  try {
    const ast = new Parser(tokens, text).parseTop();
    return { ast, errors: [] };
  } catch (e) {
    if (e instanceof SyntaxError_) return { ast: null, errors: [{ message: e.message, start: e.start, end: e.end }] };
    throw e;
  }
}
