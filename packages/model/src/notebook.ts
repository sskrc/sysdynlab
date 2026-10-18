import * as Y from 'yjs';
import { newId } from './ids';

/**
 * Python notebooks (Jupyter-like) that belong to a project.
 *
 * They live in the project's Y.Doc next to the model, so collaborators edit
 * them together, but they are not part of the `Model` (not exported to .mdl,
 * not touched by snapshot restores):
 *
 *   doc.getMap('notebooks')  -> notebook id -> Y.Map {
 *     id, name: string, order: number, createdAt: number,
 *     cells: Y.Map<cell id, Y.Map {
 *       id, type: 'code' | 'markdown', order: number,
 *       source: Y.Text,                       // edited collaboratively
 *       outputs: NotebookOutput[],            // replaced as a whole after each execution
 *       executionCount: number | null,
 *       execution?: NotebookExecution,        // who ran it last, when, and how it went
 *     }>
 *   }
 *
 * Cells are ordered by their fractional `order` (moving a cell only changes
 * that number, so concurrent edits of a moved cell are kept). Outputs use the
 * nbformat 4 structure, which keeps .ipynb import/export lossless.
 */

export type NotebookCellType = 'code' | 'markdown';

/** MIME type -> data (strings; base64 for binary images; JSON values for application/json). */
export type MimeBundle = Record<string, unknown>;

export type NotebookOutput =
  | { output_type: 'stream'; name: 'stdout' | 'stderr'; text: string }
  | { output_type: 'display_data'; data: MimeBundle; metadata?: Record<string, unknown>; display_id?: string }
  | { output_type: 'execute_result'; data: MimeBundle; metadata?: Record<string, unknown>; execution_count: number | null }
  | { output_type: 'error'; ename: string; evalue: string; traceback: string[] };

export interface NotebookExecution {
  /** random id of the execution (tells local and shared outputs of the same run apart) */
  runId: string;
  by?: { id: string; name: string; color?: string };
  /** epoch ms when the execution started */
  at: number;
  durationMs?: number;
  ok: boolean;
}

export interface NotebookCell {
  id: string;
  type: NotebookCellType;
  order: number;
  source: string;
  outputs: NotebookOutput[];
  executionCount: number | null;
  execution?: NotebookExecution;
}

export interface NotebookMeta {
  id: string;
  name: string;
  order: number;
  createdAt: number;
}

export interface Notebook extends NotebookMeta {
  /** sorted by order */
  cells: NotebookCell[];
}

export interface NewCell {
  type: NotebookCellType;
  source: string;
  outputs?: NotebookOutput[];
  executionCount?: number | null;
}

export function getNotebooksMap(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap('notebooks') as Y.Map<Y.Map<unknown>>;
}

export function getNotebook(doc: Y.Doc, id: string): Y.Map<unknown> | undefined {
  return getNotebooksMap(doc).get(id);
}

export function getCells(nb: Y.Map<unknown>): Y.Map<Y.Map<unknown>> {
  let cells = nb.get('cells');
  if (!(cells instanceof Y.Map)) {
    cells = new Y.Map();
    nb.set('cells', cells);
  }
  return cells as Y.Map<Y.Map<unknown>>;
}

export function getCellSource(cell: Y.Map<unknown>): Y.Text {
  let text = cell.get('source');
  if (!(text instanceof Y.Text)) {
    text = new Y.Text(typeof text === 'string' ? text : '');
    cell.set('source', text);
  }
  return text as Y.Text;
}

/** An order value between two neighbours (either may be missing). */
export function orderBetween(before?: number, after?: number): number {
  if (before === undefined && after === undefined) return 1;
  if (before === undefined) return after! - 1;
  if (after === undefined) return before + 1;
  return (before + after) / 2;
}

function cellToYMap(id: string, cell: NewCell, order: number): Y.Map<unknown> {
  const m = new Y.Map<unknown>();
  m.set('id', id);
  m.set('type', cell.type);
  m.set('order', order);
  m.set('source', new Y.Text(cell.source));
  m.set('outputs', cell.outputs ?? []);
  m.set('executionCount', cell.executionCount ?? null);
  return m;
}

/** Adds a notebook (call inside a transaction to batch). Returns its id. */
export function createNotebook(doc: Y.Doc, init: { id?: string; name: string; order?: number; cells?: NewCell[] }): string {
  const id = init.id ?? newId('nb');
  const notebooks = getNotebooksMap(doc);
  let order = init.order;
  if (order === undefined) {
    let max = 0;
    notebooks.forEach((nb) => (max = Math.max(max, Number(nb.get('order')) || 0)));
    order = max + 1;
  }
  const nb = new Y.Map<unknown>();
  nb.set('id', id);
  nb.set('name', init.name);
  nb.set('order', order);
  nb.set('createdAt', Date.now());
  const cells = new Y.Map<Y.Map<unknown>>();
  (init.cells ?? []).forEach((c, i) => {
    const cid = newId('c');
    cells.set(cid, cellToYMap(cid, c, i + 1));
  });
  nb.set('cells', cells);
  notebooks.set(id, nb);
  return id;
}

/** Inserts a cell with the given order. Returns its id. */
export function insertCell(nb: Y.Map<unknown>, cell: NewCell, order: number, id = newId('c')): string {
  getCells(nb).set(id, cellToYMap(id, cell, order));
  return id;
}

export function readCell(m: Y.Map<unknown>): NotebookCell {
  const source = m.get('source');
  const outputs = m.get('outputs');
  const count = m.get('executionCount');
  const execution = m.get('execution');
  return {
    id: String(m.get('id')),
    type: m.get('type') === 'markdown' ? 'markdown' : 'code',
    order: Number(m.get('order')) || 0,
    source: source instanceof Y.Text ? source.toString() : typeof source === 'string' ? source : '',
    outputs: Array.isArray(outputs) ? (outputs as NotebookOutput[]) : [],
    executionCount: typeof count === 'number' ? count : null,
    ...(execution && typeof execution === 'object' ? { execution: execution as NotebookExecution } : {}),
  };
}

export function sortedCellMaps(nb: Y.Map<unknown>): Y.Map<unknown>[] {
  const list: Y.Map<unknown>[] = [];
  getCells(nb).forEach((c) => list.push(c));
  return list.sort((a, b) => (Number(a.get('order')) || 0) - (Number(b.get('order')) || 0) || String(a.get('id')).localeCompare(String(b.get('id'))));
}

export function readNotebookMeta(nb: Y.Map<unknown>): NotebookMeta {
  return {
    id: String(nb.get('id')),
    name: String(nb.get('name') ?? ''),
    order: Number(nb.get('order')) || 0,
    createdAt: Number(nb.get('createdAt')) || 0,
  };
}

export function readNotebook(nb: Y.Map<unknown>): Notebook {
  return { ...readNotebookMeta(nb), cells: sortedCellMaps(nb).map(readCell) };
}

export function listNotebooks(doc: Y.Doc): NotebookMeta[] {
  const out: NotebookMeta[] = [];
  getNotebooksMap(doc).forEach((nb) => out.push(readNotebookMeta(nb)));
  return out.sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
}

/* ------------------------------------------------------------------------ */
/* .ipynb (nbformat 4)                                                      */
/* ------------------------------------------------------------------------ */

type IpynbText = string | string[];

interface IpynbCell {
  cell_type: string;
  source: IpynbText;
  metadata?: Record<string, unknown>;
  outputs?: Record<string, unknown>[];
  execution_count?: number | null;
  id?: string;
}

/** nbformat stores multi-line strings as lists of lines (each keeping its "\n"). */
function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split(/(?<=\n)/);
  return lines;
}

function joinText(v: unknown): string {
  if (Array.isArray(v)) return v.map((x) => String(x)).join('');
  return typeof v === 'string' ? v : '';
}

const TEXT_MIME = /^(text\/|application\/(javascript|x-latex)|image\/svg\+xml)/;

function bundleToIpynb(data: MimeBundle): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [mime, v] of Object.entries(data)) out[mime] = typeof v === 'string' && TEXT_MIME.test(mime) ? splitLines(v) : v;
  return out;
}

function bundleFromIpynb(data: unknown): MimeBundle {
  const out: MimeBundle = {};
  if (!data || typeof data !== 'object') return out;
  for (const [mime, v] of Object.entries(data as Record<string, unknown>)) {
    if (Array.isArray(v) && (TEXT_MIME.test(mime) || mime.startsWith('image/'))) out[mime] = joinText(v);
    else if (typeof v === 'string' && mime.startsWith('image/') && !mime.includes('svg')) out[mime] = v.replace(/\s+/g, '');
    else out[mime] = v;
  }
  return out;
}

export function outputToIpynb(o: NotebookOutput): Record<string, unknown> {
  switch (o.output_type) {
    case 'stream':
      return { output_type: 'stream', name: o.name, text: splitLines(o.text) };
    case 'display_data':
      return { output_type: 'display_data', data: bundleToIpynb(o.data), metadata: o.metadata ?? {} };
    case 'execute_result':
      return { output_type: 'execute_result', data: bundleToIpynb(o.data), metadata: o.metadata ?? {}, execution_count: o.execution_count };
    case 'error':
      return { output_type: 'error', ename: o.ename, evalue: o.evalue, traceback: o.traceback };
  }
}

export function outputFromIpynb(o: Record<string, unknown>): NotebookOutput | null {
  switch (o.output_type) {
    case 'stream':
      return { output_type: 'stream', name: o.name === 'stderr' ? 'stderr' : 'stdout', text: joinText(o.text) };
    case 'display_data':
      return { output_type: 'display_data', data: bundleFromIpynb(o.data), metadata: (o.metadata as Record<string, unknown>) ?? {} };
    case 'execute_result':
      return {
        output_type: 'execute_result',
        data: bundleFromIpynb(o.data),
        metadata: (o.metadata as Record<string, unknown>) ?? {},
        execution_count: typeof o.execution_count === 'number' ? o.execution_count : null,
      };
    case 'error':
      return {
        output_type: 'error',
        ename: String(o.ename ?? 'Error'),
        evalue: String(o.evalue ?? ''),
        traceback: Array.isArray(o.traceback) ? o.traceback.map(String) : [],
      };
    default:
      return null;
  }
}

export interface IpynbOptions {
  /** e.g. "3.14.2" */
  pythonVersion?: string;
}

/** A notebook as an nbformat 4 document (JSON-serializable). */
export function notebookToIpynb(nb: Pick<Notebook, 'cells'>, opts: IpynbOptions = {}): Record<string, unknown> {
  return {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: { name: 'python3', display_name: 'Python 3 (ipykernel)', language: 'python' },
      language_info: { name: 'python', ...(opts.pythonVersion ? { version: opts.pythonVersion } : {}), file_extension: '.py', mimetype: 'text/x-python' },
    },
    cells: nb.cells.map((c) =>
      c.type === 'markdown'
        ? { cell_type: 'markdown', id: c.id.slice(0, 64), metadata: {}, source: splitLines(c.source) }
        : {
            cell_type: 'code',
            id: c.id.slice(0, 64),
            metadata: {},
            execution_count: c.executionCount,
            source: splitLines(c.source),
            outputs: c.outputs.map(outputToIpynb),
          },
    ),
  };
}

/** Reads the cells of an .ipynb document. Throws on anything that is not an nbformat 4 notebook. */
export function cellsFromIpynb(json: unknown): NewCell[] {
  const nb = json as { nbformat?: number; cells?: IpynbCell[]; worksheets?: { cells?: IpynbCell[] }[] };
  if (!nb || typeof nb !== 'object') throw new Error('Not a notebook');
  const cells = Array.isArray(nb.cells) ? nb.cells : null;
  if (!cells || (nb.nbformat !== undefined && nb.nbformat < 4)) throw new Error('Only nbformat 4 notebooks are supported');
  const out: NewCell[] = [];
  for (const c of cells) {
    if (!c || typeof c !== 'object') continue;
    const source = joinText(c.source);
    if (c.cell_type === 'markdown' || c.cell_type === 'raw') {
      out.push({ type: 'markdown', source });
    } else if (c.cell_type === 'code') {
      const outputs = (Array.isArray(c.outputs) ? c.outputs : [])
        .map((o) => outputFromIpynb(o))
        .filter((o): o is NotebookOutput => !!o);
      out.push({ type: 'code', source, outputs, executionCount: typeof c.execution_count === 'number' ? c.execution_count : null });
    }
  }
  return out;
}

/** The code cells as a Python script (markdown cells become comments). */
export function notebookToPython(nb: Pick<Notebook, 'cells'>): string {
  const parts = nb.cells.map((c) =>
    c.type === 'markdown'
      ? c.source
          .split('\n')
          .map((l) => (l ? `# ${l}` : '#'))
          .join('\n')
      : c.source
          .split('\n')
          .map((l) => (/^\s*[%!]/.test(l) ? `# ${l}` : l))
          .join('\n'),
  );
  return `${parts.join('\n\n\n')}\n`;
}
