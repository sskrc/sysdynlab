import { describe, expect, it } from 'vitest';
import { parseExpression, tokenize, type Expr } from '../src';

const ok = (text: string): Expr => {
  const r = parseExpression(text);
  expect(r.errors).toEqual([]);
  return r.ast!;
};

/** Compact s-expression rendering of an AST for assertions. */
function show(e: Expr): string {
  switch (e.type) {
    case 'num':
      return String(e.value);
    case 'str':
      return `'${e.value}'`;
    case 'ref':
      return e.subscripts ? `${e.canonical}[${e.subscripts.map((s) => s.canonical + (s.bang ? '!' : '')).join(',')}]` : e.canonical;
    case 'call':
      return `${e.canonical}${e.subscripts ? `[${e.subscripts.map((s) => s.canonical).join(',')}]` : ''}(${e.args.map(show).join(', ')})`;
    case 'unary':
      return `(${e.op} ${show(e.arg)})`;
    case 'binary':
      return `(${e.op} ${show(e.left)} ${show(e.right)})`;
    case 'lookup':
      return `lookup${e.range ? `[${e.range.xMin},${e.range.yMin}-${e.range.xMax},${e.range.yMax}]` : ''}${JSON.stringify(e.points)}`;
    case 'list':
      return `list${JSON.stringify(e.values)}`;
  }
}

describe('tokenizer', () => {
  it('merges multi-word names', () => {
    const t = tokenize('birth rate * Population');
    expect(t.map((x) => x.type)).toEqual(['name', 'op', 'name', 'eof']);
    expect(t[0].canonical).toBe('birth rate');
  });
  it('handles numbers', () => {
    const t = tokenize('1e-3 + .5 + 2.');
    expect(t.filter((x) => x.type === 'num').map((x) => x.value)).toEqual([0.001, 0.5, 2]);
  });
  it('handles comments and continuations', () => {
    const t = tokenize('a {comment} + \\\n b');
    expect(t.map((x) => x.text)).toEqual(['a', '+', 'b', '']);
  });
  it('handles Japanese names', () => {
    const t = tokenize('出生率 * 人口　総数');
    expect(t[0].canonical).toBe('出生率');
    expect(t[2].canonical).toBe('人口 総数');
  });
  it('keywords', () => {
    const t = tokenize('a :AND: :NOT: b');
    expect(t.filter((x) => x.type === 'kw').map((x) => x.canonical)).toEqual(['AND', 'NOT']);
  });
});

describe('parser', () => {
  it('precedence', () => {
    expect(show(ok('1 + 2 * 3'))).toBe('(+ 1 (* 2 3))');
    expect(show(ok('-2^2'))).toBe('(- (^ 2 2))');
    expect(show(ok('2^-1'))).toBe('(^ 2 (- 1))');
    expect(show(ok('a^b^c'))).toBe('(^ a (^ b c))');
    expect(show(ok('a^-b^-c'))).toBe('(^ a (- (^ b (- c))))');
    expect(show(ok('TABBED ARRAY(1 2\n -3 4)'))).toBe('list[1,2,-3,4]');
    expect(show(ok('a - b - c'))).toBe('(- (- a b) c)');
    expect(show(ok('a > b :AND: c <= d :OR: :NOT: e'))).toBe('(or (and (> a b) (<= c d)) (not e))');
    expect(show(ok('a = b'))).toBe('(= a b)');
    expect(show(ok('a <> b'))).toBe('(<> a b)');
  });
  it('multi-word functions', () => {
    expect(show(ok('IF THEN ELSE(x > 0, birth rate, 0)'))).toBe('if then else((> x 0), birth rate, 0)');
    expect(show(ok('DELAY FIXED(input, 3, 0)'))).toBe('delay fixed(input, 3, 0)');
    expect(show(ok('RANDOM 0 1()'))).toBe('random 0 1()');
    expect(show(ok('if_then_else(a,b,c)'))).toBe('if then else(a, b, c)');
  });
  it('quoted names', () => {
    const e = ok('"a+b" * 2');
    expect(show(e)).toBe('(* a+b 2)');
  });
  it('subscripts', () => {
    expect(show(ok('x[region, age] + y[north]'))).toBe('(+ x[region,age] y[north])');
    expect(show(ok('SUM(x[region!] * w[region!])'))).toBe('sum((* x[region!] w[region!]))');
    expect(show(ok('tbl[region](3)'))).toBe('tbl[region](3)');
  });
  it('lookup literals', () => {
    expect(show(ok('WITH LOOKUP(x, ([(0,0)-(10,10)], (0,0),(5,3),(10,10)))'))).toBe('with lookup(x, lookup[0,0-10,10][[0,0],[5,3],[10,10]])');
    expect(show(ok('WITH LOOKUP(x, ((0,0),(1,-1)))'))).toBe('with lookup(x, lookup[[0,0],[1,-1]])');
    expect(show(ok('WITH LOOKUP(x, ([(0,0)-(2,2),(1,1)],(0,0),(2,2)))'))).toBe('with lookup(x, lookup[0,0-2,2][[0,0],[2,2]])');
  });
  it('parenthesized expressions are not lookups', () => {
    expect(show(ok('((1 + 2) * 3)'))).toBe('(* (+ 1 2) 3)');
    expect(show(ok('((a))'))).toBe('a');
  });
  it('constant lists', () => {
    expect(show(ok('1, 2, 3'))).toBe('list[1,2,3]');
    expect(show(ok('1, -2; 3, 4;'))).toBe('list[1,-2,3,4]');
  });
  it(':NA:', () => {
    expect(show(ok(':NA:'))).toBe('-1e+38');
  });
  it('Japanese', () => {
    expect(show(ok('人口 * 出生率'))).toBe('(* 人口 出生率)');
  });
  it('spans', () => {
    const e = ok('a + birth rate');
    expect(e.type).toBe('binary');
    if (e.type === 'binary') {
      expect(e.right.start).toBe(4);
      expect(e.right.end).toBe(14);
    }
  });
  it('empty', () => {
    expect(parseExpression('  ')).toEqual({ ast: null, errors: [] });
  });
  it('reports errors with spans', () => {
    const cases: [string, RegExp][] = [
      ['a +', /end of equation/],
      ['(a + b', /Expected '\)'/],
      ['1 2', /missing operator/],
      ['a + * b', /Missing operand/],
      ['f(a,)', /Unexpected|Missing/],
      ['a )', /Unmatched/],
      ['"abc', /Unterminated/],
      ['x[a', /Expected '\]'|Expected/],
      ['3x', /Unexpected/],
    ];
    for (const [text, re] of cases) {
      const r = parseExpression(text);
      expect(r.ast, text).toBeNull();
      expect(r.errors.length, text).toBe(1);
      expect(r.errors[0].message, text).toMatch(re);
      expect(r.errors[0].start).toBeGreaterThanOrEqual(0);
      expect(r.errors[0].end).toBeGreaterThan(r.errors[0].start);
    }
  });
});
