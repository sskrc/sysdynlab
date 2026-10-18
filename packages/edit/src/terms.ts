import { canonicalName } from '@webvensim/model';

export interface Term {
  sign: '+' | '-';
  text: string;
}

/**
 * Splits an expression into its top-level additive terms.
 * Returns null when the expression has top-level operators with lower
 * precedence than + and - (comparisons, :AND:, ...), where splitting would change meaning.
 */
export function splitTerms(expr: string): Term[] | null {
  const terms: Term[] = [];
  let depth = 0;
  let inQuote = false;
  let sign: '+' | '-' = '+';
  let cur = '';
  let prevSignificant = '';
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (inQuote) {
      cur += ch;
      if (ch === '\\' && i + 1 < expr.length) {
        cur += expr[++i];
      } else if (ch === '"') inQuote = false;
      continue;
    }
    if (ch === '"') {
      inQuote = true;
      cur += ch;
      prevSignificant = ch;
      continue;
    }
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (depth === 0) {
      if (ch === '<' || ch === '>' || ch === '=' || (ch === ':' && /^:(AND|OR|NOT):/i.test(expr.slice(i)))) return null;
      if (ch === '+' || ch === '-') {
        // exponent of a number literal, e.g. 1e-3
        const isExponent = /[0-9.][eE]$/.test(cur.trimEnd()) && /(^|[^A-Za-z_\u0080-￿])[0-9.]+[eE]$/.test(cur.trimEnd());
        const binary = cur.trim().length > 0 && !/[*/^(,]$/.test(prevSignificant);
        if (!isExponent && (binary || cur.trim().length === 0)) {
          if (cur.trim()) terms.push({ sign, text: cur.trim() });
          if (cur.trim().length === 0 && terms.length === 0 && ch === '-') sign = sign === '-' ? '+' : '-';
          else sign = ch;
          cur = '';
          prevSignificant = ch;
          continue;
        }
      }
    }
    cur += ch;
    if (ch.trim()) prevSignificant = ch;
  }
  if (cur.trim()) terms.push({ sign, text: cur.trim() });
  return terms;
}

export function joinTerms(terms: Term[]): string {
  return terms
    .map((t, i) => (i === 0 ? (t.sign === '-' ? `-${t.text}` : t.text) : ` ${t.sign} ${t.text}`))
    .join('');
}

/** Appends `sign name` to an expression ("" -> "name" / "-name"). */
export function appendTerm(expr: string, sign: '+' | '-', name: string): string {
  const e = expr.trim();
  if (!e) return sign === '-' ? `-${name}` : name;
  return `${e} ${sign} ${name}`;
}

/** Removes the top-level term that is exactly the variable `name`. */
export function removeTerm(expr: string, name: string): string {
  const terms = splitTerms(expr);
  if (!terms) return expr;
  const c = canonicalName(name);
  const kept = terms.filter((t) => canonicalName(t.text) !== c);
  if (kept.length === terms.length) return expr;
  return joinTerms(kept);
}
