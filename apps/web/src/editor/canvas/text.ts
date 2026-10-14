/** Text measurement & wrapping for diagram labels (canvas-based, cached). */

export const DIAGRAM_FONT =
  "'Inter', 'Noto Sans JP', 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Yu Gothic UI', 'Meiryo', system-ui, sans-serif";

let ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
const cache = new Map<string, number>();

function context() {
  if (ctx) return ctx;
  if (typeof OffscreenCanvas !== 'undefined') ctx = new OffscreenCanvas(1, 1).getContext('2d');
  else ctx = document.createElement('canvas').getContext('2d');
  return ctx;
}

export function measureText(text: string, fontSize = 12, bold = false): number {
  const key = `${fontSize}|${bold ? 1 : 0}|${text}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const c = context();
  let w: number;
  if (c) {
    c.font = `${bold ? 600 : 400} ${fontSize}px ${DIAGRAM_FONT}`;
    w = c.measureText(text).width;
  } else {
    w = text.length * fontSize * 0.6;
  }
  if (cache.size > 5000) cache.clear();
  cache.set(key, w);
  return w;
}

const CJK_RE = /[　-鿿가-힯豈-﫿＀-￯]/;

/** Splits text into breakable tokens: words, and single CJK characters. */
function tokenize(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (const ch of text) {
    if (ch === ' ') {
      if (cur) out.push(cur);
      out.push(' ');
      cur = '';
    } else if (CJK_RE.test(ch)) {
      if (cur) out.push(cur);
      out.push(ch);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export interface LabelLayout {
  lines: string[];
  width: number;
  height: number;
  lineHeight: number;
}

const layoutCache = new Map<string, LabelLayout>();

/** Greedy word wrap. Explicit newlines are respected. */
export function layoutLabel(text: string, maxWidth: number, fontSize = 12, bold = false): LabelLayout {
  const key = `${maxWidth}|${fontSize}|${bold ? 1 : 0}|${text}`;
  const hit = layoutCache.get(key);
  if (hit) return hit;
  const lineHeight = Math.round(fontSize * 1.3);
  const lines: string[] = [];
  for (const para of (text || ' ').split(/\n|\\n/)) {
    const tokens = tokenize(para);
    let line = '';
    for (const tok of tokens) {
      const candidate = line + tok;
      if (line && tok !== ' ' && measureText(candidate.trimEnd(), fontSize, bold) > maxWidth) {
        lines.push(line.trimEnd());
        line = tok === ' ' ? '' : tok;
      } else {
        line = candidate;
      }
    }
    lines.push(line.trim());
  }
  const width = Math.max(8, ...lines.map((l) => measureText(l, fontSize, bold)));
  const layout = { lines, width, height: lines.length * lineHeight, lineHeight };
  if (layoutCache.size > 3000) layoutCache.clear();
  layoutCache.set(key, layout);
  return layout;
}
