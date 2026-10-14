import { canonicalName } from '@webvensim/model';
import type { ParseError } from './ast';

export type TokenType = 'num' | 'name' | 'op' | 'kw' | 'str' | 'eof';

export interface Token {
  type: TokenType;
  /** Source text of the token. For quoted names: the inner text (without quotes). */
  text: string;
  start: number;
  end: number;
  /** num */
  value?: number;
  /** name: canonical form; kw: upper-case keyword without colons ("AND", "NA", ...) */
  canonical?: string;
  quoted?: boolean;
}

/** Characters that end a (non-quoted) name. */
const DELIMS = new Set([
  '+', '-', '*', '/', '^', '(', ')', '[', ']', ',', '!', '=', '<', '>', ';', ':', '"', '{', '}', '~', '|', '\\',
]);

export function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '　' || ch === ' ' || ch === '\f' || ch === '\v';
}

export function isNameChar(ch: string): boolean {
  return ch !== undefined && ch !== '' && !isWhitespace(ch) && !DELIMS.has(ch);
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

const NUM_RE = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

export class TokenizeError extends Error implements ParseError {
  constructor(
    message: string,
    public start: number,
    public end: number,
  ) {
    super(message);
  }
}

/**
 * Splits a Vensim expression into tokens. Names may contain spaces
 * ("birth rate", "IF THEN ELSE"), which are merged into one token.
 * `{comments}` and `\`-line continuations are skipped.
 *
 * Throws TokenizeError. Use `tokenizeLenient` to get the tokens up to the error.
 */
export function tokenize(text: string): Token[] {
  const r = tokenizeLenient(text);
  if (r.error) throw r.error;
  return r.tokens;
}

export function tokenizeLenient(text: string): { tokens: Token[]; error?: TokenizeError } {
  const tokens: Token[] = [];
  const n = text.length;
  let i = 0;

  /** Skips whitespace, comments and line continuations; returns new index. */
  const skipWs = (j: number): number => {
    while (j < n) {
      const ch = text[j];
      if (isWhitespace(ch)) {
        j++;
      } else if (ch === '\\' && (text[j + 1] === '\n' || text[j + 1] === '\r' || text[j + 1] === undefined || isWhitespace(text[j + 1]))) {
        j++;
      } else if (ch === '{') {
        const close = text.indexOf('}', j + 1);
        j = close < 0 ? n : close + 1;
      } else {
        break;
      }
    }
    return j;
  };

  try {
    for (;;) {
      i = skipWs(i);
      if (i >= n) break;
      const ch = text[i];
      const start = i;

      // numbers
      if (isDigit(ch) || (ch === '.' && isDigit(text[i + 1]))) {
        NUM_RE.lastIndex = i;
        const m = NUM_RE.exec(text);
        if (!m) throw new TokenizeError('Invalid number', i, i + 1);
        i += m[0].length;
        tokens.push({ type: 'num', text: m[0], value: Number(m[0]), start, end: i });
        continue;
      }

      // quoted names
      if (ch === '"') {
        let j = i + 1;
        let inner = '';
        while (j < n && text[j] !== '"') {
          if (text[j] === '\\' && text[j + 1] === '"') {
            inner += '"';
            j += 2;
          } else {
            inner += text[j];
            j++;
          }
        }
        if (j >= n) throw new TokenizeError('Unterminated quoted name', start, n);
        i = j + 1;
        tokens.push({ type: 'name', text: inner, canonical: canonicalName(inner), quoted: true, start, end: i });
        continue;
      }

      // string literals (only used by unsupported GET XLS-style functions)
      if (ch === "'") {
        const close = text.indexOf("'", i + 1);
        if (close < 0) throw new TokenizeError('Unterminated string', start, n);
        i = close + 1;
        tokens.push({ type: 'str', text: text.slice(start + 1, close), start, end: i });
        continue;
      }

      // :KEYWORDS:
      if (ch === ':') {
        const close = text.indexOf(':', i + 1);
        const word = close < 0 ? '' : text.slice(i + 1, close);
        if (close < 0 || !/^[A-Za-z][A-Za-z ]*$/.test(word)) throw new TokenizeError("Unexpected ':'", start, start + 1);
        i = close + 1;
        tokens.push({ type: 'kw', text: text.slice(start, i), canonical: word.replace(/\s+/g, ' ').trim().toUpperCase(), start, end: i });
        continue;
      }

      // operators
      if (DELIMS.has(ch)) {
        if (ch === '}' || ch === '~' || ch === '|' || ch === '\\') throw new TokenizeError(`Unexpected '${ch}'`, start, start + 1);
        let op: string = ch;
        const nx = text[i + 1];
        if ((ch === '<' && (nx === '=' || nx === '>')) || (ch === '>' && nx === '=')) op = ch + nx;
        i += op.length;
        tokens.push({ type: 'op', text: op, start, end: i });
        continue;
      }

      // names (possibly multi-word)
      let end = i;
      let j = i;
      for (;;) {
        while (j < n && isNameChar(text[j])) j++;
        end = j;
        const k = skipWs(j);
        if (k < n && k > j && isNameChar(text[k])) {
          j = k;
          continue;
        }
        break;
      }
      i = end;
      const raw = text.slice(start, end);
      tokens.push({ type: 'name', text: raw, canonical: canonicalName(raw), start, end });
    }
  } catch (e) {
    if (e instanceof TokenizeError) {
      tokens.push({ type: 'eof', text: '', start: n, end: n });
      return { tokens, error: e };
    }
    throw e;
  }
  tokens.push({ type: 'eof', text: '', start: n, end: n });
  return { tokens };
}
