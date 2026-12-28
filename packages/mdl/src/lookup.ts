import type { LookupTable } from '@sysdynlab/model';
import { findClose, fmtNum } from './scan';

/** Number that may have whitespace between the sign and the digits (`- 1`). */
const LNUM = String.raw`[-+]?\s*(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?`;
const PAIR_RE = new RegExp(`\\(\\s*(${LNUM})\\s*,\\s*(${LNUM})\\s*\\)`, 'g');
const RANGE_RE = new RegExp(
  `^\\s*\\(\\s*(${LNUM})\\s*,\\s*(${LNUM})\\s*\\)\\s*-\\s*\\(\\s*(${LNUM})\\s*,\\s*(${LNUM})\\s*\\)`,
);
const NUM_G = new RegExp(LNUM, 'g');
const num = (s: string) => Number(s.replace(/\s+/g, ''));

export function isExternalLookup(text: string): boolean {
  return /GET[\s_]+(XLS|DIRECT|123|DATA)[\s_]+LOOKUPS/i.test(text);
}

/**
 * Parses the body of a Vensim lookup. Accepts both the full parenthesized form
 * `( [(0,0)-(10,10)], (0,1), (5,3) )` and the inner form without the outer
 * parentheses. Also accepts the old "x list then y list" form.
 * Returns null if the text is not a literal lookup table.
 */
export function parseLookup(text: string): LookupTable | null {
  let body = text.trim();
  if (isExternalLookup(body)) return null;
  // strip the enclosing parentheses: `name( ... )` / `WITH LOOKUP(x, ( ... ))`
  if (body.startsWith('(')) {
    const close = findClose(body, 0);
    if (close === body.length - 1) body = body.slice(1, close).trim();
  }
  let range: LookupTable['range'];
  if (body.startsWith('[')) {
    const close = findClose(body, 0);
    if (close < 0) return null;
    const m = RANGE_RE.exec(body.slice(1, close));
    if (m) {
      range = { xMin: num(m[1]), yMin: num(m[2]), xMax: num(m[3]), yMax: num(m[4]) };
    }
    body = body.slice(close + 1).replace(/^\s*,/, '');
  }
  const points: [number, number][] = [];
  PAIR_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PAIR_RE.exec(body))) points.push([num(m[1]), num(m[2])]);
  const rest = body.replace(PAIR_RE, '').replace(/[\s,]/g, '');
  if (points.length > 0 && rest === '') {
    return finalize({ points, range });
  }
  if (points.length === 0) {
    // x-list / y-list form
    const stripped = body.replace(/[()]/g, ' ');
    if (/^[\s,\d.eE+-]*$/.test(stripped)) {
      const nums = (stripped.match(NUM_G) ?? []).map(num);
      if (nums.length >= 2 && nums.length % 2 === 0) {
        const n = nums.length / 2;
        for (let i = 0; i < n; i++) points.push([nums[i], nums[n + i]]);
        return finalize({ points, range });
      }
    }
    if (range && body.trim() === '') return finalize({ points, range });
  }
  return null;
}

function finalize(t: LookupTable): LookupTable {
  const out: LookupTable = { points: t.points };
  if (t.range) out.range = t.range;
  return out;
}

/** Computes a range enclosing the points (used when writing tables without one). */
export function lookupRange(t: LookupTable): NonNullable<LookupTable['range']> {
  if (t.range) return t.range;
  if (t.points.length === 0) return { xMin: 0, xMax: 1, yMin: 0, yMax: 1 };
  let xMin = Infinity,
    xMax = -Infinity,
    yMin = Infinity,
    yMax = -Infinity;
  for (const [x, y] of t.points) {
    xMin = Math.min(xMin, x);
    xMax = Math.max(xMax, x);
    yMin = Math.min(yMin, y);
    yMax = Math.max(yMax, y);
  }
  return { xMin, xMax, yMin, yMax };
}

/**
 * Formats `[(xmin,ymin)-(xmax,ymax)],(x,y),...` (without outer parentheses).
 * The range is only written when the table has an explicit one (or no points).
 */
export function formatLookupBody(t: LookupTable): string {
  const pts = t.points.map(([x, y]) => `(${fmtNum(x)},${fmtNum(y)})`);
  if (!t.range && pts.length) return pts.join(',');
  const r = lookupRange(t);
  const head = `[(${fmtNum(r.xMin)},${fmtNum(r.yMin)})-(${fmtNum(r.xMax)},${fmtNum(r.yMax)})]`;
  return [head, ...pts].join(',');
}
