/** Vensim colors are written as `R-G-B` (0..255); `-1--1--1` means default. */
export function vensimToCss(c: string | undefined): string | undefined {
  if (!c) return undefined;
  const m = /^\s*(\d{1,3})-(\d{1,3})-(\d{1,3})\s*$/.exec(c);
  if (!m) return undefined;
  const hex = [m[1], m[2], m[3]].map((x) => Math.min(255, Number(x)).toString(16).padStart(2, '0')).join('');
  return `#${hex}`;
}

/** Converts a CSS hex/rgb() color to Vensim `R-G-B`, or undefined if unsupported. */
export function cssToVensim(c: string | undefined): string | undefined {
  if (!c) return undefined;
  const s = c.trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(s);
  if (m) {
    const [r, g, b] = m[1].split('').map((x) => parseInt(x + x, 16));
    return `${r}-${g}-${b}`;
  }
  m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(s);
  if (m) {
    const v = m[1];
    return `${parseInt(v.slice(0, 2), 16)}-${parseInt(v.slice(2, 4), 16)}-${parseInt(v.slice(4, 6), 16)}`;
  }
  const r = /^rgba?\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)/.exec(s);
  if (r) return `${r[1]}-${r[2]}-${r[3]}`;
  return undefined;
}
