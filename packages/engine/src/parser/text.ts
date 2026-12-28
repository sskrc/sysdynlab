import { canonicalName, nameForEquation } from '@sysdynlab/model';
import { isFunctionName } from '../functions/registry';
import { tokenizeLenient, type Token } from './tokenizer';

/** Names that refer to simulation settings rather than model variables. */
export const SPECIAL_VARIABLES = new Set(['time', 'time step', 'initial time', 'final time', 'saveper']);

function isOp(t: Token | undefined, op: string): boolean {
  return !!t && t.type === 'op' && t.text === op;
}

/**
 * Canonical names of the model variables referenced by an equation, in order
 * of first appearance. Function names, subscripts, dimension arguments of
 * ELMCOUNT and the special variables (Time, TIME STEP, ...) are excluded.
 * Works on incomplete equations (stops at the first lexical error).
 */
export function referencedNames(text: string): string[] {
  const { tokens } = tokenizeLenient(text);
  const out: string[] = [];
  const seen = new Set<string>();
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (isOp(t, '[')) depth++;
    else if (isOp(t, ']')) depth = Math.max(0, depth - 1);
    if (t.type !== 'name' || depth > 0) continue;
    const c = t.canonical!;
    const nextIsCall = isOp(tokens[i + 1], '(') || (isOp(tokens[i + 1], '[') && callAfterSubscripts(tokens, i + 1));
    if (nextIsCall && isFunctionName(c)) {
      if (c === 'elmcount') i += 2; // skip the dimension argument
      continue;
    }
    if (SPECIAL_VARIABLES.has(c)) continue;
    if (!seen.has(c)) {
      seen.add(c);
      out.push(c);
    }
  }
  return out;
}

function callAfterSubscripts(tokens: Token[], i: number): boolean {
  let d = 0;
  for (let k = i; k < tokens.length; k++) {
    if (isOp(tokens[k], '[')) d++;
    else if (isOp(tokens[k], ']')) {
      d--;
      if (d === 0) return isOp(tokens[k + 1], '(');
    }
  }
  return false;
}

export interface RenameOptions {
  /** 'variable' (default) renames references outside of brackets, 'subscript' renames dimension/element names inside brackets (and ELMCOUNT arguments). */
  target?: 'variable' | 'subscript';
}

/**
 * Renames every reference to `oldName` in an equation, preserving all other
 * text (spacing, comments, formatting). The new name is quoted if needed.
 */
export function renameInEquation(text: string, oldName: string, newName: string, opts: RenameOptions = {}): string {
  const target = opts.target ?? 'variable';
  const oldC = canonicalName(oldName);
  const replacement = nameForEquation(newName);
  const { tokens } = tokenizeLenient(text);
  const edits: { start: number; end: number }[] = [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (isOp(t, '[')) depth++;
    else if (isOp(t, ']')) depth = Math.max(0, depth - 1);
    if (t.type !== 'name' || t.canonical !== oldC) continue;
    const prev = tokens[i - 1];
    const prev2 = tokens[i - 2];
    const inElmcount = isOp(prev, '(') && prev2?.type === 'name' && prev2.canonical === 'elmcount';
    if (target === 'subscript') {
      if (depth > 0 || inElmcount) edits.push({ start: t.start, end: t.end });
      continue;
    }
    if (depth > 0 || inElmcount) continue;
    if (isOp(tokens[i + 1], '(') && isFunctionName(t.canonical!)) continue;
    edits.push({ start: t.start, end: t.end });
  }
  if (!edits.length) return text;
  let out = '';
  let pos = 0;
  for (const e of edits) {
    out += text.slice(pos, e.start) + replacement;
    pos = e.end;
  }
  return out + text.slice(pos);
}
