import type { Model } from '@sysdynlab/model';
import { writeMdl } from '@sysdynlab/mdl';
import { downloadBlob, downloadText, safeFilename } from '@/lib/utils';
import { canvasCommands } from '../canvas/commands';
import { useSim, visibleRuns } from '../sim/simStore';
import { useUI } from '../state/uiStore';
import type { ExporterPlugin } from '@/plugins/registry';

export function exportMdl(model: Model, name: string): void {
  downloadText(writeMdl(model), `${safeFilename(name)}.mdl`, 'text/plain');
}

export function exportJson(model: Model, name: string): void {
  downloadText(JSON.stringify(model, null, 2), `${safeFilename(name)}.json`, 'application/json');
}

/** Converts any CSS color (incl. oklch / var()) to an rgb() string. */
function toRgb(color: string, ctx: CanvasRenderingContext2D): string {
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = '#000';
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return a === 255 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${(a / 255).toFixed(3)})`;
}

async function buildSvg(): Promise<{ svg: string; width: number; height: number }> {
  const cmds = canvasCommands.current;
  const src = cmds?.svg();
  const bounds = cmds?.contentBounds();
  if (!src || !bounds) throw new Error('Nothing to export');
  // hide transient UI (selection, highlights) while cloning
  const ui = useUI.getState();
  const saved = { selection: ui.selection, highlight: ui.highlight };
  ui.set({ selection: [], highlight: null });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const clone = src.cloneNode(true) as SVGSVGElement;
  ui.set(saved);

  const pad = 24;
  const width = Math.ceil(bounds.w + pad * 2);
  const height = Math.ceil(bounds.h + pad * 2);
  clone.querySelectorAll('pattern, rect[fill^="url("]').forEach((n) => n.remove());
  const root = clone.querySelector(':scope > g');
  root?.setAttribute('transform', `translate(${pad - bounds.x},${pad - bounds.y})`);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  clone.setAttribute('viewBox', `0 0 ${width} ${height}`);
  clone.removeAttribute('class');
  clone.removeAttribute('style');

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const rootStyle = getComputedStyle(document.documentElement);
  const resolve = (v: string) => {
    const m = /^var\((--[\w-]+)\)$/.exec(v.trim());
    const raw = m ? rootStyle.getPropertyValue(m[1]).trim() : v;
    return raw === 'transparent' || raw === 'none' ? raw : toRgb(raw, ctx);
  };
  clone.querySelectorAll('*').forEach((n) => {
    for (const attr of ['fill', 'stroke']) {
      const v = n.getAttribute(attr);
      if (v && v !== 'none' && v !== 'transparent' && !v.startsWith('url(')) n.setAttribute(attr, resolve(v));
    }
    n.removeAttribute('data-hit');
    n.removeAttribute('data-id');
    (n as SVGElement).style?.removeProperty('cursor');
  });
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('width', '100%');
  bg.setAttribute('height', '100%');
  bg.setAttribute('fill', resolve('var(--canvas)'));
  clone.insertBefore(bg, clone.firstChild);
  clone.setAttribute('font-family', "Inter, 'Noto Sans JP', 'Hiragino Sans', 'Yu Gothic UI', sans-serif");
  return { svg: new XMLSerializer().serializeToString(clone), width, height };
}

export async function exportDiagramSvg(name: string): Promise<void> {
  const { svg } = await buildSvg();
  downloadText(svg, `${safeFilename(name)}.svg`, 'image/svg+xml');
}

export async function exportDiagramPng(name: string, scale = 2): Promise<void> {
  const { svg, width, height } = await buildSvg();
  const img = new Image();
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Could not render the diagram'));
    img.src = url;
  });
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0);
  URL.revokeObjectURL(url);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!blob) throw new Error('PNG encoding failed');
  downloadBlob(blob, `${safeFilename(name)}.png`);
}

function csvCell(v: string | number): string {
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Exports all series of the visible runs (current + compared) as CSV. */
export function exportResultsCsv(name: string, keys?: string[]): void {
  const s = useSim.getState();
  const runs = visibleRuns(s);
  if (!runs.length) throw new Error('No simulation results');
  const outputKeys = keys ?? s.outputs.map((o) => o.key);
  const header = ['Time'];
  const cols: Float64Array[] = [];
  for (const r of runs) {
    for (const k of outputKeys) {
      const series = r.series[k];
      if (!series) continue;
      header.push(runs.length > 1 ? `${k} (${r.name})` : k);
      cols.push(series);
    }
  }
  const time = runs[0].time;
  const lines = [header.map(csvCell).join(',')];
  for (let i = 0; i < time.length; i++) {
    lines.push([time[i], ...cols.map((c) => c[i])].map(csvCell).join(','));
  }
  downloadText('﻿' + lines.join('\n'), `${safeFilename(name)}-results.csv`, 'text/csv');
}

export async function exportWithPlugin(ex: ExporterPlugin, model: Model, name: string): Promise<void> {
  const out = await ex.export(model, { projectName: name });
  const blob = typeof out === 'string' ? new Blob([out], { type: `${ex.mime ?? 'text/plain'};charset=utf-8` }) : out;
  downloadBlob(blob, `${safeFilename(name)}.${ex.extension}`);
}
