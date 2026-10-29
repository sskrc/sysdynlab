import {
  createNotebook,
  getCellSource,
  getCells,
  getNotebook,
  insertCell,
  listNotebooks,
  orderBetween,
  readNotebook,
  sortedCellMaps,
  type NotebookCellType,
  type NotebookOutput,
} from '@webvensim/model';
import * as Y from 'yjs';
import type { AppContext } from '../context';
import { HttpError } from '../lib/errors';
import type { CellRunResult } from './runs';

/**
 * The Python notebooks of a project for scripts and AI assistants (REST routes
 * in ./routes.ts, MCP tools in ../mcp/tools.ts). Notebooks live in the
 * project's Y.Doc (see packages/model/src/notebook.ts); changes go through
 * the collaboration server so that open editors see them at once.
 */

type Ctx = Pick<AppContext, 'collab' | 'notebookRuns' | 'config'>;

/** Origin of notebook changes made through the API. */
const API_ORIGIN = { source: 'api' };

export interface NewCellInput {
  type?: NotebookCellType;
  source: string;
}

async function loadDoc(ctx: Ctx, projectId: string): Promise<Y.Doc> {
  const state = await ctx.collab.readState(projectId);
  if (!state) throw new HttpError(404, 'project_not_found', 'Project not found');
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc;
}

function notebookNotFound(ref: string, list: { name: string }[], hint = '') {
  return new HttpError(404, 'notebook_not_found', `There is no notebook "${ref}". Notebooks: ${list.map((n) => `"${n.name}"`).join(', ') || 'none'}.${hint}`);
}

/** A notebook by id or by name (case-insensitive). */
function findNotebook(doc: Y.Doc, ref: string): Y.Map<unknown> {
  const byId = getNotebook(doc, ref);
  if (byId) return byId;
  const list = listNotebooks(doc);
  const meta = list.find((n) => n.name.trim().toLowerCase() === ref.trim().toLowerCase());
  if (!meta) throw notebookNotFound(ref, list);
  return getNotebook(doc, meta.id)!;
}

/** How long a run waits for the browser's outputs by default. */
export const DEFAULT_RUN_TIMEOUT_S = 60;

const TEXT_LIMIT = 8000;
const IMAGE_LIMIT = 4;
const IMAGE_BYTES = 3 * 1024 * 1024;

export interface CellImage {
  mimeType: string;
  /** base64 */
  data: string;
}

/** The text of a cell's outputs (stdout/stderr, results, errors), shortened. */
export function outputText(outputs: NotebookOutput[], limit = TEXT_LIMIT): string {
  const parts: string[] = [];
  for (const o of outputs) {
    if (o.output_type === 'stream') parts.push(o.text.replace(/\n$/, ''));
    else if (o.output_type === 'error') {
      // the last lines of the traceback say where it failed (ANSI colors removed)
      const tb = o.traceback.slice(-3).join('\n').replace(/\x1b\[[0-9;]*m/g, '');
      parts.push(tb || `${o.ename}: ${o.evalue}`);
    } else {
      const data = o.data as Record<string, unknown>;
      const raw = data['text/plain'];
      const text = Array.isArray(raw) ? raw.join('') : raw;
      if (typeof text === 'string') parts.push(text);
      if (Object.keys(data).some((k) => k.startsWith('image/'))) parts.push('[image]');
      else if (typeof text !== 'string') parts.push(`[${Object.keys(data).join(', ')}]`);
    }
  }
  const s = parts.join('\n').replace(/\n{3,}/g, '\n\n');
  return s.length > limit ? `${s.slice(0, limit)}\n… (${s.length - limit} more characters)` : s;
}

/** Images (PNG/JPEG) among the outputs, for assistants that can look at them. */
export function outputImages(outputs: NotebookOutput[], max = IMAGE_LIMIT): CellImage[] {
  const out: CellImage[] = [];
  for (const o of outputs) {
    if (o.output_type !== 'display_data' && o.output_type !== 'execute_result') continue;
    for (const mimeType of ['image/png', 'image/jpeg']) {
      const raw = (o.data as Record<string, unknown>)[mimeType];
      const data = Array.isArray(raw) ? raw.join('') : raw;
      if (typeof data === 'string' && data.length <= IMAGE_BYTES && out.length < max) out.push({ mimeType, data: data.replace(/\s+/g, '') });
    }
  }
  return out;
}

/** The id of the notebook that has the cell (null: none has). */
export async function notebookOfCell(ctx: Ctx, projectId: string, cellId: string): Promise<string | null> {
  const doc = await loadDoc(ctx, projectId);
  return listNotebooks(doc).find((n) => getCells(getNotebook(doc, n.id)!).has(cellId))?.id ?? null;
}

export async function listProjectNotebooks(ctx: Ctx, projectId: string) {
  const doc = await loadDoc(ctx, projectId);
  return listNotebooks(doc).map((n) => ({ id: n.id, name: n.name, cells: getCells(getNotebook(doc, n.id)!).size }));
}

/** A notebook with its cells and the text of their last outputs. */
export async function readProjectNotebook(ctx: Ctx, projectId: string, ref: string) {
  const nb = readNotebook(findNotebook(await loadDoc(ctx, projectId), ref));
  let budget = 60_000;
  return {
    id: nb.id,
    name: nb.name,
    cells: nb.cells.map((cell) => {
      const text = cell.type === 'code' ? outputText(cell.outputs, Math.max(0, Math.min(TEXT_LIMIT, budget))) : '';
      budget -= text.length;
      return {
        id: cell.id,
        type: cell.type,
        source: cell.source,
        ...(cell.executionCount !== null ? { executionCount: cell.executionCount } : {}),
        ...(text ? { output: text } : {}),
        ...(cell.execution ? { lastRun: { ok: cell.execution.ok, at: new Date(cell.execution.at).toISOString(), by: cell.execution.by?.name } } : {}),
      };
    }),
  };
}

/** Adds cells (creating the notebook when `ref` names none, if `create`). */
export async function addCells(ctx: Ctx, projectId: string, ref: string, cells: NewCellInput[], after: string | undefined, create: boolean) {
  let result: { notebook: string; cellIds: string[]; created: boolean } | undefined;
  await ctx.collab.mutate(projectId, (doc) =>
    doc.transact(() => {
      const list = listNotebooks(doc);
      const meta = list.find((n) => n.id === ref || n.name.trim().toLowerCase() === ref.trim().toLowerCase());
      const newCells = cells.map((c) => ({ type: c.type ?? ('code' as const), source: c.source }));
      if (!meta) {
        if (!create || after) throw notebookNotFound(ref, list, after ? '' : ' Set create to true to make a new notebook of that name.');
        const id = createNotebook(doc, { name: ref.trim(), cells: newCells });
        result = { notebook: id, cellIds: sortedCellMaps(getNotebook(doc, id)!).map((m) => String(m.get('id'))), created: true };
        return;
      }
      const nb = getNotebook(doc, meta.id)!;
      const sorted = sortedCellMaps(nb);
      let idx = sorted.length - 1;
      if (after) {
        idx = sorted.findIndex((m) => m.get('id') === after);
        if (idx < 0) throw new HttpError(404, 'cell_not_found', `There is no cell ${after} in this notebook`);
      }
      let before = idx >= 0 ? Number(sorted[idx]!.get('order')) : undefined;
      const next = sorted[idx + 1] ? Number(sorted[idx + 1]!.get('order')) : undefined;
      const ids: string[] = [];
      for (const cell of newCells) {
        const order = orderBetween(before, next);
        ids.push(insertCell(nb, cell, order));
        before = order;
      }
      result = { notebook: meta.id, cellIds: ids, created: false };
    }, API_ORIGIN),
  );
  return result!;
}

/** Replaces the source of a cell, or deletes it. */
export async function changeCell(ctx: Ctx, projectId: string, ref: string, cellId: string, change: { source: string } | { delete: true }) {
  await ctx.collab.mutate(projectId, (doc) =>
    doc.transact(() => {
      const nb = findNotebook(doc, ref);
      const cell = getCells(nb).get(cellId);
      if (!cell) throw new HttpError(404, 'cell_not_found', `There is no cell ${cellId} in this notebook`);
      if ('delete' in change) {
        getCells(nb).delete(cellId);
        return;
      }
      const text = getCellSource(cell);
      text.delete(0, text.length);
      text.insert(0, change.source);
    }, API_ORIGIN),
  );
}

export interface RunCellsResponse {
  status: 'done' | 'timeout';
  notebook: string;
  cells: { id: string; ran: boolean; ok: boolean; executionCount: number | null; output: string; images: CellImage[] }[];
  message?: string;
}

/**
 * Runs cells (default: all code cells, in order) in a browser of the user that
 * has the project open, and returns their outputs (see ./runs.ts).
 */
export async function runCells(ctx: Ctx, userId: string, projectId: string, ref: string, cellIds: string[] | undefined, timeoutMs: number): Promise<RunCellsResponse> {
  const nb = readNotebook(findNotebook(await loadDoc(ctx, projectId), ref));
  const ids = cellIds?.length ? cellIds : nb.cells.filter((c) => c.type === 'code').map((c) => c.id);
  const known = new Set(nb.cells.map((c) => c.id));
  const missing = ids.filter((id) => !known.has(id));
  if (missing.length) throw new HttpError(404, 'cell_not_found', `Unknown cell(s) in "${nb.name}": ${missing.join(', ')}`);
  // in notebook order, however they were listed
  const order = new Map(nb.cells.map((c, i) => [c.id, i]));
  ids.sort((a, b) => order.get(a)! - order.get(b)!);
  const outcome = await ctx.notebookRuns.run(userId, projectId, nb.id, ids, timeoutMs, `${ctx.config.publicUrl}/p/${projectId}`);
  if (outcome.status === 'timeout') {
    return {
      status: 'timeout',
      notebook: nb.id,
      cells: [],
      message: 'The cells are still running in the browser. Read the notebook later to see their outputs.',
    };
  }
  let images = IMAGE_LIMIT;
  const byId = new Map(outcome.results.map((r: CellRunResult) => [r.cellId, r]));
  return {
    status: 'done',
    notebook: nb.id,
    cells: ids.map((id) => {
      const r = byId.get(id);
      const imgs = r ? outputImages(r.outputs, Math.max(0, images)) : [];
      images -= imgs.length;
      return { id, ran: !!r?.ran, ok: !!r?.ok, executionCount: r?.executionCount ?? null, output: r ? outputText(r.outputs) : '', images: imgs };
    }),
  };
}
