/** Pleasant, distinguishable avatar/cursor colors (good contrast with white text). */
export const AVATAR_COLORS = [
  '#e11d48', // rose
  '#db2777', // pink
  '#c026d3', // fuchsia
  '#9333ea', // purple
  '#7c3aed', // violet
  '#4f46e5', // indigo
  '#2563eb', // blue
  '#0284c7', // sky
  '#0891b2', // cyan
  '#0d9488', // teal
  '#059669', // emerald
  '#16a34a', // green
  '#65a30d', // lime
  '#ca8a04', // yellow
  '#d97706', // amber
  '#ea580c', // orange
  '#dc2626', // red
];

export function randomColor(): string {
  return AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)]!;
}

export function isColor(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value);
}
