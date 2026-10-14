import { joinContinuations, parseNum, skipQuoted, splitTopLevel, squash, unquote, findClose } from './scan';

/** One `lhs = rhs ~ units ~ doc |` record of the equations section. */
export interface RawEntry {
  eq: string;
  units: string;
  doc: string;
  /** Extra `~` parts, e.g. `:SUPPLEMENTARY` */
  flags: string[];
  /** 1-based line of the entry start */
  line: number;
  group?: string;
}

export interface MacroInfo {
  name: string;
  line: number;
}

/** Returns a function mapping a character offset to a 1-based line number. */
export function lineIndex(text: string): (offset: number) => number {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return (offset: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** Blanks out macro definitions (keeping line structure) and reports them. */
export function stripMacros(text: string): { text: string; macros: MacroInfo[] } {
  const macros: MacroInfo[] = [];
  const lineAt = lineIndex(text);
  const re = /:MACRO:([\s\S]*?):END OF MACRO:/gi;
  const out = text.replace(re, (whole, body: string, offset: number) => {
    const name = squash(String(body).split('(')[0] ?? '');
    macros.push({ name, line: lineAt(offset) });
    return whole.replace(/[^\n]/g, ' ');
  });
  return { text: out, macros };
}

/** Splits the equation section into entries. Group headers set `group` on following entries. */
export function splitEntries(text: string): RawEntry[] {
  const entries: RawEntry[] = [];
  const lineAt = lineIndex(text);
  let group: string | undefined;
  let parts: string[] = [];
  let segStart = 0;
  let entryStart = 0;
  let i = 0;
  const finish = (end: number) => {
    parts.push(text.slice(segStart, end));
    const [eqRaw = '', unitsRaw = '', docRaw = '', ...rest] = parts;
    const eqJoined = joinContinuations(eqRaw);
    let firstNonWs = entryStart;
    while (firstNonWs < end && /\s/.test(text[firstNonWs])) firstNonWs++;
    const line = lineAt(firstNonWs);
    if (/^\s*\*{3,}/.test(eqJoined)) {
      const m = /^[ \t]*\.(.+)$/m.exec(eqJoined);
      const name = m ? m[1].trim() : squash(eqJoined.replace(/\*/g, ''));
      group = name || undefined;
    } else if (eqJoined.trim() !== '') {
      entries.push({
        eq: eqJoined.trim(),
        units: squash(joinContinuations(unitsRaw)),
        doc: cleanDoc(docRaw),
        flags: rest.map((r) => squash(joinContinuations(r))).filter(Boolean),
        line,
        group,
      });
    }
    parts = [];
  };
  while (i < text.length) {
    const c = text[i];
    if (c === '"' && parts.length === 0) {
      i = skipQuoted(text, i);
      continue;
    }
    if (c === '~') {
      parts.push(text.slice(segStart, i));
      segStart = i + 1;
    } else if (c === '|') {
      finish(i);
      segStart = i + 1;
      entryStart = i + 1;
    }
    i++;
  }
  if (text.slice(segStart).trim() !== '' || parts.length) finish(text.length);
  return entries;
}

export function cleanDoc(raw: string): string {
  return joinContinuations(raw)
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface Lhs {
  name: string;
  subscripts: string[];
  /** `:EXCEPT:` groups */
  except: string[][];
  /** Remaining text, starting at the definition operator */
  rest: string;
}

function readBracketList(s: string, i: number): { items: string[]; end: number } | null {
  const close = findClose(s, i);
  if (close < 0) return null;
  const items = splitTopLevel(s.slice(i + 1, close), ',')
    .map((x) => squash(x))
    .filter((x) => x !== '');
  return { items, end: close + 1 };
}

export function parseLhs(eq: string): Lhs {
  let i = 0;
  while (i < eq.length && /\s/.test(eq[i])) i++;
  let name: string;
  if (eq[i] === '"') {
    const end = skipQuoted(eq, i);
    name = unquote(eq.slice(i, end));
    i = end;
  } else {
    let j = i;
    while (j < eq.length && !'[(=:<'.includes(eq[j])) j++;
    name = squash(eq.slice(i, j));
    i = j;
  }
  const skipWs = () => {
    while (i < eq.length && /\s/.test(eq[i])) i++;
  };
  skipWs();
  let subscripts: string[] = [];
  if (eq[i] === '[') {
    const r = readBracketList(eq, i);
    if (r) {
      subscripts = r.items;
      i = r.end;
    }
  }
  skipWs();
  const except: string[][] = [];
  const exceptRe = /^:EXCEPT:/i;
  if (exceptRe.test(eq.slice(i))) {
    i += ':EXCEPT:'.length;
    for (;;) {
      skipWs();
      if (eq[i] !== '[') break;
      const r = readBracketList(eq, i);
      if (!r) break;
      except.push(r.items);
      i = r.end;
      skipWs();
      if (eq[i] === ',') i++;
      else break;
    }
  }
  skipWs();
  return { name, subscripts, except, rest: eq.slice(i) };
}

export interface UnitsInfo {
  units?: string;
  range?: { min?: number; max?: number; step?: number };
}

/** Splits `widgets/Month [0,100,1]` into units and slider range. */
export function parseUnits(raw: string): UnitsInfo {
  const s = raw.trim();
  const m = /\[([^\]]*)\]\s*$/.exec(s);
  if (!m) return s ? { units: s } : {};
  const units = s.slice(0, m.index).trim();
  const vals = m[1].split(',').map((x) => parseNum(x));
  const range: UnitsInfo['range'] = {};
  if (vals[0] !== undefined) range.min = vals[0];
  if (vals[1] !== undefined) range.max = vals[1];
  if (vals[2] !== undefined) range.step = vals[2];
  const out: UnitsInfo = {};
  if (units) out.units = units;
  if (Object.keys(range).length) out.range = range;
  return out;
}

/** Expands `(a1-a10)` into a1..a10. Returns null if not a numeric range. */
export function expandNumericRange(item: string): string[] | null {
  const m = /^\(\s*([^()]*?)(\d+)\s*-\s*([^()]*?)(\d+)\s*\)$/.exec(item.trim());
  if (!m) return null;
  const [, p1, n1, p2, n2] = m;
  if (p1.trim() !== p2.trim()) return null;
  const a = Number(n1);
  const b = Number(n2);
  if (b < a || b - a > 100000) return null;
  const width = n1.startsWith('0') && n1.length > 1 ? n1.length : 0;
  const out: string[] = [];
  for (let k = a; k <= b; k++) out.push(`${p1.trim()}${width ? String(k).padStart(width, '0') : k}`);
  return out;
}

export interface SubscriptDef {
  elements: string[];
  mappings: { to: string; elements?: string[] }[];
  external: boolean;
}

/** Parses the right side of `dim: a, b, (c1-c3) -> other`. */
export function parseSubscriptDef(body: string): SubscriptDef {
  const arrow = body.indexOf('->');
  const elemText = arrow >= 0 ? body.slice(0, arrow) : body;
  const mapText = arrow >= 0 ? body.slice(arrow + 2) : '';
  const external = /GET[\s_]+(XLS|DIRECT|123)[\s_]+SUBSCRIPT/i.test(elemText);
  const elements: string[] = [];
  if (!external) {
    for (const raw of splitTopLevel(elemText, ',')) {
      const item = squash(raw);
      if (!item) continue;
      const exp = expandNumericRange(item);
      if (exp) elements.push(...exp);
      else elements.push(unquote(item));
    }
  }
  const mappings: SubscriptDef['mappings'] = [];
  for (const raw of splitTopLevel(mapText, ',')) {
    const item = squash(raw);
    if (!item) continue;
    if (item.startsWith('(')) {
      const inner = item.slice(1, item.lastIndexOf(')') >= 0 ? item.lastIndexOf(')') : undefined);
      const colon = inner.indexOf(':');
      if (colon >= 0) {
        const to = squash(inner.slice(0, colon));
        const els: string[] = [];
        for (const e of splitTopLevel(inner.slice(colon + 1), ',')) {
          const t = squash(e);
          if (!t) continue;
          els.push(...(expandNumericRange(t) ?? [t]));
        }
        mappings.push({ to, elements: els });
      } else mappings.push({ to: squash(inner) });
    } else mappings.push({ to: item });
  }
  return { elements, mappings, external };
}

/**
 * Converts `TABBED ARRAY( 1 2 3 \n 4 5 6 )` into Vensim's list syntax
 * `1,2,3; 4,5,6;` (2-D) or `1,2,3` (1-D).
 */
export function convertTabbedArray(argText: string): string {
  const rows = argText
    .split('\n')
    .map((r) => r.trim())
    .filter((r) => r !== '')
    .map((r) => r.split(/[\s,]+/).filter(Boolean));
  if (rows.length <= 1) return (rows[0] ?? []).join(',');
  return rows.map((r) => `${r.join(',')};`).join(' ');
}

/** Collapses line breaks (with their indentation) to single spaces. */
export function tidyExpr(s: string): string {
  return s.replace(/[ \t]*\n[ \t]*/g, ' ').trim();
}
