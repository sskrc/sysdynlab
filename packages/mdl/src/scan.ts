/**
 * Small, quote- and bracket-aware text scanning helpers for Vensim syntax.
 * They intentionally do not tokenize full expressions (that is the engine's job).
 */

const OPEN: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const CLOSE = new Set([')', ']', '}']);

export const NUMBER_SRC = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?`;
export const NUMBER_RE = new RegExp(`^\\s*${NUMBER_SRC}\\s*$`);

/** Index just after the closing double quote that starts at `i` (s[i] === '"'). */
export function skipQuoted(s: string, i: number): number {
  let j = i + 1;
  while (j < s.length) {
    const c = s[j];
    if (c === '\\' && j + 1 < s.length) {
      j += 2;
      continue;
    }
    if (c === '"') return j + 1;
    j++;
  }
  return s.length;
}

/** Index of the bracket matching the opening bracket at `i`, or -1. */
export function findClose(s: string, i: number): number {
  const stack: string[] = [];
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === '"') {
      j = skipQuoted(s, j) - 1;
      continue;
    }
    if (OPEN[c]) stack.push(OPEN[c]);
    else if (CLOSE.has(c)) {
      if (stack.pop() !== c) return -1;
      if (stack.length === 0) return j;
    }
  }
  return -1;
}

/** Splits at `sep` characters that are outside brackets and quotes. */
export function splitTopLevel(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let j = 0; j < s.length; j++) {
    const c = s[j];
    if (c === '"') {
      j = skipQuoted(s, j) - 1;
      continue;
    }
    if (OPEN[c]) depth++;
    else if (CLOSE.has(c)) depth = Math.max(0, depth - 1);
    else if (depth === 0 && s.startsWith(sep, j)) {
      out.push(s.slice(start, j));
      start = j + sep.length;
      j += sep.length - 1;
    }
  }
  out.push(s.slice(start));
  return out;
}

/** Finds `needle` at top level (outside brackets/quotes); returns index or -1. */
export function indexOfTopLevel(s: string, needle: string): number {
  let depth = 0;
  for (let j = 0; j < s.length; j++) {
    const c = s[j];
    if (c === '"') {
      j = skipQuoted(s, j) - 1;
      continue;
    }
    if (OPEN[c]) depth++;
    else if (CLOSE.has(c)) depth = Math.max(0, depth - 1);
    else if (depth === 0 && s.startsWith(needle, j)) return j;
  }
  return -1;
}

/** Builds a regex source for a Vensim function name (spaces/underscores interchangeable). */
function funcNameSrc(name: string): string {
  return name
    .split(/[\s_]+/)
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[\\s_]+');
}

/**
 * If the whole expression is a single call `NAME( args )`, returns the
 * (untrimmed) argument texts, otherwise null.
 */
export function matchWholeCall(expr: string, name: string): string[] | null {
  const m = new RegExp(`^\\s*${funcNameSrc(name)}\\s*\\(`, 'i').exec(expr);
  if (!m) return null;
  const open = m[0].length - 1;
  const close = findClose(expr, open);
  if (close < 0 || expr.slice(close + 1).trim() !== '') return null;
  return splitTopLevel(expr.slice(open + 1, close), ',');
}

/** True if the expression starts with a call to `name` (used for placeholders). */
export function startsWithCall(expr: string, name: string): boolean {
  return new RegExp(`^\\s*${funcNameSrc(name)}\\s*\\(`, 'i').test(expr);
}

/** True if `name(` appears anywhere in the expression (outside quotes). */
export function containsCall(expr: string, name: string): boolean {
  const unquoted = expr.replace(/"(?:\\.|[^"\\])*"/g, '""');
  return new RegExp(`(^|[^\\w])${funcNameSrc(name)}\\s*\\(`, 'i').test(unquoted);
}

/** Removes surrounding double quotes and unescapes inner quotes. */
export function unquote(s: string): string {
  const t = s.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) return t.slice(1, -1).replace(/\\"/g, '"');
  return t;
}

/** Collapses whitespace runs (incl. newlines/tabs) to single spaces. */
export function squash(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Joins Vensim line continuations (`\` at end of line). */
export function joinContinuations(s: string): string {
  return s.replace(/[ \t]*\\[ \t]*\n[ \t]*/g, ' ');
}

/** Splits a CSV-like sketch line, keeping double-quoted fields intact. */
export function splitSketchFields(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (let j = 0; j < line.length; j++) {
    const c = line[j];
    if (c === '"') {
      const end = skipQuoted(line, j);
      cur += line.slice(j, end);
      j = end - 1;
    } else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

export function parseNum(s: string | undefined): number | undefined {
  if (s === undefined) return undefined;
  const t = s.trim();
  if (!NUMBER_RE.test(t)) return undefined;
  const v = Number(t);
  return Number.isFinite(v) ? v : undefined;
}

/** Formats a number the way Vensim writes it (no exponent noise, max precision). */
export function fmtNum(v: number): string {
  if (!Number.isFinite(v)) return '0';
  if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(v);
  const s = String(v);
  return s;
}
