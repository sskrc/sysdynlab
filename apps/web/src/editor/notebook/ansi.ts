/** Converts ANSI SGR escape sequences (colored tracebacks, progress output) to styled text segments. */

export interface AnsiSegment {
  text: string;
  color?: string;
  background?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  dim?: boolean;
}

/** The 16 basic colors, chosen to stay readable on light and dark backgrounds. */
const BASIC = [
  'var(--fg)', // black: the text color
  '#d0393a',
  '#2e9445',
  '#b0860b',
  '#2f6bd6',
  '#a8389c',
  '#16899b',
  'var(--fg-muted)', // white
  'var(--fg-muted)', // bright black (gray)
  '#e5484d',
  '#3aa756',
  '#c99a12',
  '#4a84ea',
  '#c04db3',
  '#1fa2b6',
  'var(--fg)', // bright white
];

function color256(n: number): string {
  if (n < 16) return BASIC[n];
  if (n < 232) {
    const i = n - 16;
    const v = (x: number) => (x === 0 ? 0 : 55 + x * 40);
    const r = v(Math.floor(i / 36));
    const g = v(Math.floor(i / 6) % 6);
    const b = v(i % 6);
    // very light colors are meant for dark terminals: use the text color instead
    if (r > 200 && g > 200 && b > 200) return 'var(--fg)';
    return `rgb(${r},${g},${b})`;
  }
  const gray = 8 + (n - 232) * 10;
  return gray > 200 ? 'var(--fg)' : gray < 60 ? 'var(--fg)' : `rgb(${gray},${gray},${gray})`;
}

// eslint-disable-next-line no-control-regex
const ESC_RE = /\u001b\[([0-9;]*)([a-zA-Z])/g;

export function parseAnsi(input: string): AnsiSegment[] {
  const out: AnsiSegment[] = [];
  let style: Omit<AnsiSegment, 'text'> = {};
  let last = 0;
  const push = (text: string) => {
    if (!text) return;
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.color === style.color &&
      prev.background === style.background &&
      prev.bold === style.bold &&
      prev.italic === style.italic &&
      prev.underline === style.underline &&
      prev.dim === style.dim
    ) {
      prev.text += text;
    } else out.push({ text, ...style });
  };
  for (const m of input.matchAll(ESC_RE)) {
    push(input.slice(last, m.index));
    last = m.index! + m[0].length;
    if (m[2] !== 'm') continue; // cursor movements etc. are ignored
    const codes = m[1] === '' ? [0] : m[1].split(';').map((x) => Number(x) || 0);
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) style = {};
      else if (c === 1) style = { ...style, bold: true };
      else if (c === 2) style = { ...style, dim: true };
      else if (c === 3) style = { ...style, italic: true };
      else if (c === 4) style = { ...style, underline: true };
      else if (c === 22) style = { ...style, bold: undefined, dim: undefined };
      else if (c === 23) style = { ...style, italic: undefined };
      else if (c === 24) style = { ...style, underline: undefined };
      else if (c >= 30 && c <= 37) style = { ...style, color: BASIC[c - 30] };
      else if (c >= 90 && c <= 97) style = { ...style, color: BASIC[c - 90 + 8] };
      else if (c === 39) style = { ...style, color: undefined };
      else if (c >= 40 && c <= 47) style = { ...style, background: `color-mix(in oklch, ${BASIC[c - 40]} 22%, transparent)` };
      else if (c >= 100 && c <= 107) style = { ...style, background: `color-mix(in oklch, ${BASIC[c - 100 + 8]} 22%, transparent)` };
      else if (c === 49) style = { ...style, background: undefined };
      else if (c === 38 || c === 48) {
        let value: string | undefined;
        if (codes[i + 1] === 5) {
          value = color256(codes[i + 2] ?? 0);
          i += 2;
        } else if (codes[i + 1] === 2) {
          value = `rgb(${codes[i + 2] ?? 0},${codes[i + 3] ?? 0},${codes[i + 4] ?? 0})`;
          i += 4;
        }
        if (c === 38) style = { ...style, color: value };
        else style = { ...style, background: value ? `color-mix(in oklch, ${value} 25%, transparent)` : undefined };
      }
    }
  }
  push(input.slice(last));
  return out;
}

/** Text without escape sequences (for copying / plain display). */
export function stripAnsi(input: string): string {
  return input.replace(ESC_RE, '');
}
