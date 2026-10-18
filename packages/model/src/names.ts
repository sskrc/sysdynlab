/**
 * Vensim variable names are case-insensitive and treat spaces and underscores
 * as equivalent ("Birth_Rate" == "birth  rate"). They may be quoted to allow
 * special characters ("a+b"). Unicode names (e.g. Japanese) are allowed.
 */

const WS_RE = /[\s_　]+/g;

/** Canonical form used for lookups and identity comparisons. */
export function canonicalName(name: string): string {
  let s = name.normalize('NFKC').trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1);
  return s.replace(WS_RE, ' ').trim().toLowerCase();
}

/** Normalizes whitespace of a display name without changing case. */
export function tidyName(name: string): string {
  return name.normalize('NFC').replace(/[\s　]+/g, ' ').trim();
}

export function sameName(a: string, b: string): boolean {
  return canonicalName(a) === canonicalName(b);
}

/** Characters that force a name to be quoted in equations (and in .mdl files, where PySD needs it too). */
const NEEDS_QUOTE_RE = /[+\-*/^=<>(),[\]!:;~|"{}$\\#@%&?`]/;

/** Returns true if the name can be written unquoted in an equation. */
export function isPlainName(name: string): boolean {
  const s = tidyName(name);
  if (!s) return false;
  if (/^[0-9.]/.test(s)) return false;
  return !NEEDS_QUOTE_RE.test(s);
}

/** Name as it should appear inside an equation (quoted when necessary). */
export function nameForEquation(name: string): string {
  const s = tidyName(name);
  if (isPlainName(s)) return s;
  return `"${s.replace(/"/g, '\\"')}"`;
}

export interface NameValidation {
  ok: boolean;
  /** i18n key: names.empty | names.reserved | names.duplicate | names.leadingDigit */
  reason?: string;
}

export const RESERVED_NAMES = new Set([
  'time',
  'initial time',
  'final time',
  'time step',
  'saveper',
]);

export function validateName(name: string, existingCanonical?: Iterable<string>, self?: string): NameValidation {
  const s = tidyName(name);
  if (!s) return { ok: false, reason: 'names.empty' };
  const c = canonicalName(s);
  if (RESERVED_NAMES.has(c)) return { ok: false, reason: 'names.reserved' };
  if (/^[0-9.]/.test(s)) return { ok: false, reason: 'names.leadingDigit' };
  if (existingCanonical) {
    const selfC = self === undefined ? undefined : canonicalName(self);
    for (const e of existingCanonical) {
      if (e === c && e !== selfC) return { ok: false, reason: 'names.duplicate' };
    }
  }
  return { ok: true };
}

/** Creates a name like "Variable 3" that is not yet used. */
export function uniqueName(base: string, existingCanonical: Set<string>): string {
  const b = tidyName(base);
  if (!existingCanonical.has(canonicalName(b))) return b;
  for (let i = 2; ; i++) {
    const n = `${b} ${i}`;
    if (!existingCanonical.has(canonicalName(n))) return n;
  }
}
