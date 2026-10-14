/**
 * Tiny numeric evaluator for the control section (INITIAL TIME, FINAL TIME,
 * TIME STEP, SAVEPER), which may contain simple expressions such as `1/16`,
 * `TIME STEP` or `IF THEN ELSE(...)`.
 */
type Resolver = (canonicalName: string) => number | undefined;

class EvalError extends Error {}

export function evalNumeric(expr: string, resolve: Resolver): number | undefined {
  try {
    const p = new P(expr, resolve);
    const v = p.parseExpr();
    p.ws();
    if (p.i < p.s.length) return undefined;
    return Number.isFinite(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

class P {
  i = 0;
  constructor(
    public s: string,
    private resolve: Resolver,
  ) {}
  ws() {
    while (this.i < this.s.length && /\s/.test(this.s[this.i])) this.i++;
  }
  eat(t: string): boolean {
    this.ws();
    if (this.s.startsWith(t, this.i)) {
      this.i += t.length;
      return true;
    }
    return false;
  }
  parseExpr(): number {
    return this.cmp();
  }
  cmp(): number {
    const a = this.add();
    for (const op of ['<=', '>=', '<>', '<', '>', '=']) {
      if (this.eat(op)) {
        const b = this.add();
        switch (op) {
          case '<=':
            return a <= b ? 1 : 0;
          case '>=':
            return a >= b ? 1 : 0;
          case '<>':
            return a !== b ? 1 : 0;
          case '<':
            return a < b ? 1 : 0;
          case '>':
            return a > b ? 1 : 0;
          default:
            return a === b ? 1 : 0;
        }
      }
    }
    return a;
  }
  add(): number {
    let v = this.mul();
    for (;;) {
      if (this.eat('+')) v += this.mul();
      else if (this.eat('-')) v -= this.mul();
      else return v;
    }
  }
  mul(): number {
    let v = this.unary();
    for (;;) {
      if (this.eat('*')) v *= this.unary();
      else if (this.eat('/')) v /= this.unary();
      else return v;
    }
  }
  unary(): number {
    if (this.eat('-')) return -this.unary();
    if (this.eat('+')) return this.unary();
    return this.pow();
  }
  pow(): number {
    const b = this.atom();
    if (this.eat('^')) return Math.pow(b, this.unary());
    return b;
  }
  atom(): number {
    this.ws();
    if (this.eat('(')) {
      const v = this.parseExpr();
      if (!this.eat(')')) throw new EvalError(')');
      return v;
    }
    const num = /^(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(this.s.slice(this.i));
    if (num) {
      this.i += num[0].length;
      return Number(num[0]);
    }
    const id = /^(?:"[^"]*"|[\p{L}_$][\p{L}\p{N}_$' ]*)/u.exec(this.s.slice(this.i));
    if (!id) throw new EvalError('token');
    this.i += id[0].length;
    const name = id[0].replace(/^"|"$/g, '').replace(/[\s_]+/g, ' ').trim().toLowerCase();
    this.ws();
    if (this.s[this.i] === '(') {
      this.i++;
      const args: number[] = [];
      if (!this.eat(')')) {
        do args.push(this.parseExpr());
        while (this.eat(','));
        if (!this.eat(')')) throw new EvalError(')');
      }
      return this.call(name, args);
    }
    const v = this.resolve(name);
    if (v === undefined) throw new EvalError(`unknown ${name}`);
    return v;
  }
  call(name: string, a: number[]): number {
    switch (name) {
      case 'if then else':
        return a[0] ? a[1] : a[2];
      case 'min':
        return Math.min(a[0], a[1]);
      case 'max':
        return Math.max(a[0], a[1]);
      case 'abs':
        return Math.abs(a[0]);
      case 'sqrt':
        return Math.sqrt(a[0]);
      case 'exp':
        return Math.exp(a[0]);
      case 'ln':
        return Math.log(a[0]);
      case 'integer':
        return Math.trunc(a[0]);
      case 'power':
        return Math.pow(a[0], a[1]);
      default:
        throw new EvalError(`function ${name}`);
    }
  }
}
