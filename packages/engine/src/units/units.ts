/**
 * Units of measure: parsing ("people/Year", "widgets/(person*day)", "m^2",
 * "Dmnl"), algebra and formatting.
 */

/** base unit (canonical) -> exponent. Empty map = dimensionless. */
export type UnitMap = Map<string, number>;

export interface ParsedUnits {
  ok: boolean;
  units: UnitMap;
  error?: string;
}

const DIMENSIONLESS = new Set(['dmnl', 'dimensionless', '1', 'fraction', 'unitless', 'none', '']);

/** Built-in synonyms (singular canonical form). */
const SYNONYMS: Record<string, string> = {
  years: 'year',
  yr: 'year',
  yrs: 'year',
  annum: 'year',
  months: 'month',
  mo: 'month',
  weeks: 'week',
  wk: 'week',
  days: 'day',
  hours: 'hour',
  hr: 'hour',
  hrs: 'hour',
  h: 'hour',
  minutes: 'minute',
  min: 'minute',
  mins: 'minute',
  seconds: 'second',
  sec: 'second',
  secs: 'second',
  s: 'second',
  quarters: 'quarter',
  persons: 'person',
  dollars: 'dollar',
  $: 'dollar',
  usd: 'dollar',
  // Japanese
  年: 'year',
  月: 'month',
  ヶ月: 'month',
  か月: 'month',
  週: 'week',
  日: 'day',
  時間: 'hour',
  分: 'minute',
  秒: 'second',
  人: 'person',
  円: 'yen',
};

/** Canonical unit name: lower-case, synonyms resolved, simple plural stripped. */
export function canonicalUnit(name: string): string {
  let s = name.normalize('NFKC').trim().replace(/[\s_]+/g, ' ').toLowerCase();
  if (SYNONYMS[s]) return SYNONYMS[s];
  if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss') && !s.endsWith('us') && !s.endsWith('is')) {
    const singular = s.slice(0, -1);
    s = SYNONYMS[singular] ?? singular;
  }
  return s;
}

interface Tok {
  t: 'name' | 'num' | 'op';
  v: string;
}

function lex(text: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if ('*/^()'.includes(ch)) {
      out.push({ t: 'op', v: ch });
      i++;
      continue;
    }
    if (/[0-9.\-+]/.test(ch)) {
      const m = /^[-+]?(\d+\.?\d*|\.\d+)/.exec(text.slice(i));
      if (m) {
        out.push({ t: 'num', v: m[0] });
        i += m[0].length;
        continue;
      }
    }
    let j = i;
    while (j < text.length && !'*/^()'.includes(text[j])) j++;
    const word = text.slice(i, j).trim();
    out.push({ t: 'name', v: word });
    i = j;
  }
  return out;
}

export function dimensionless(): UnitMap {
  return new Map();
}

export function unitsMul(a: UnitMap, b: UnitMap, sign = 1): UnitMap {
  const out = new Map(a);
  for (const [k, e] of b) {
    const n = (out.get(k) ?? 0) + sign * e;
    if (Math.abs(n) < 1e-12) out.delete(k);
    else out.set(k, n);
  }
  return out;
}

export function unitsDiv(a: UnitMap, b: UnitMap): UnitMap {
  return unitsMul(a, b, -1);
}

export function unitsPow(a: UnitMap, p: number): UnitMap {
  const out = new Map<string, number>();
  if (p === 0) return out;
  for (const [k, e] of a) out.set(k, e * p);
  return out;
}

export function unitsEqual(a: UnitMap, b: UnitMap): boolean {
  if (a.size !== b.size) return false;
  for (const [k, e] of a) if (Math.abs((b.get(k) ?? 0) - e) > 1e-9) return false;
  return true;
}

export function isDimensionless(a: UnitMap): boolean {
  return a.size === 0;
}

/** Parses a unit expression. The Vensim range suffix `[min,max,step]` is ignored. */
export function parseUnits(text: string | undefined, display?: Map<string, string>): ParsedUnits {
  let s = (text ?? '').trim();
  const br = s.indexOf('[');
  if (br >= 0) s = s.slice(0, br).trim();
  if (DIMENSIONLESS.has(s.toLowerCase())) return { ok: true, units: dimensionless() };
  const toks = lex(s);
  let pos = 0;
  const peek = () => toks[pos];
  const fail = (msg: string): never => {
    throw new Error(msg);
  };

  const factor = (): UnitMap => {
    const t = peek();
    if (!t) fail('Unexpected end of units');
    if (t.t === 'op' && t.v === '(') {
      pos++;
      const u = expr();
      if (peek()?.v !== ')') fail("Missing ')'");
      pos++;
      return u;
    }
    if (t.t === 'num') {
      pos++;
      if (Number(t.v) !== 1) fail(`Unexpected number ${t.v}`);
      return dimensionless();
    }
    if (t.t === 'name') {
      pos++;
      const c = canonicalUnit(t.v);
      if (DIMENSIONLESS.has(c)) return dimensionless();
      if (display && !display.has(c)) display.set(c, t.v);
      return new Map([[c, 1]]);
    }
    return fail(`Unexpected '${t.v}'`);
  };

  const power = (): UnitMap => {
    const base = factor();
    if (peek()?.v === '^') {
      pos++;
      if (peek()?.v === '(') {
        pos++;
        const n = peek();
        if (n?.t !== 'num') fail('Expected an exponent');
        pos++;
        if (peek()?.v !== ')') fail("Missing ')'");
        pos++;
        return unitsPow(base, Number(n!.v));
      }
      const n = peek();
      if (n?.t !== 'num') fail('Expected an exponent');
      pos++;
      return unitsPow(base, Number(n!.v));
    }
    return base;
  };

  const expr = (): UnitMap => {
    let u = power();
    for (;;) {
      const t = peek();
      if (t?.v === '*') {
        pos++;
        u = unitsMul(u, power());
      } else if (t?.v === '/') {
        pos++;
        u = unitsDiv(u, power());
      } else {
        return u;
      }
    }
  };

  try {
    const u = expr();
    if (pos < toks.length) fail(`Unexpected '${toks[pos].v}'`);
    return { ok: true, units: u };
  } catch (e) {
    return { ok: false, units: dimensionless(), error: (e as Error).message };
  }
}

/** Formats units as "people/Year", "1/Month", "Dmnl". */
export function formatUnits(u: UnitMap, display?: Map<string, string>): string {
  if (!u.size) return 'Dmnl';
  const name = (k: string) => display?.get(k) ?? k;
  const fmt = (k: string, e: number) => (e === 1 ? name(k) : `${name(k)}^${+e.toFixed(6)}`);
  const num = [...u].filter(([, e]) => e > 0).sort(([a], [b]) => a.localeCompare(b));
  const den = [...u].filter(([, e]) => e < 0).sort(([a], [b]) => a.localeCompare(b));
  const top = num.length ? num.map(([k, e]) => fmt(k, e)).join('*') : '1';
  if (!den.length) return top;
  const bottom = den.map(([k, e]) => fmt(k, -e)).join('*');
  return `${top}/${den.length > 1 ? `(${bottom})` : bottom}`;
}
