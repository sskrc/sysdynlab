import * as Y from 'yjs';
import { create } from 'zustand';
import {
  cellsFromIpynb,
  createNotebook,
  getCells,
  getCellSource,
  getNotebook,
  getNotebooksMap,
  insertCell,
  newId,
  notebookToIpynb,
  notebookToPython,
  orderBetween,
  readNotebook,
  type Model,
  type NewCell,
  type Notebook,
  type NotebookCellType,
  type NotebookExecution,
  type NotebookOutput,
} from '@webvensim/model';
import { isModelPatch } from '@webvensim/edit/patch';
import { numericLiteral, parseExpression } from '@webvensim/engine';
import i18n, { currentLanguage } from '@/i18n';
import { api, type NotebookRunResult } from '@/lib/api';
import type { EditorSession } from '../session/collab';
import type { EditorActions } from '../session/actions';
import { useSim, type Run, type SimController } from '../sim/simStore';
import { useUI } from '../state/uiStore';
import { NotebookDocStore, type CellMeta } from './docStore';
import { KernelClient, type KernelInfo } from './kernel/KernelClient';
import type { KernelAction, KernelContext } from './kernel/protocol';
import { appendOutput, outputsForDoc, type OutputState } from './outputs';
import { starterCells } from './templates';

/** Origin of notebook structure edits (cells added, moved, deleted): undoable by their author. */
export const NOTEBOOK_ORIGIN = { source: 'notebook' };
/** Origin of outputs written after executions (not undoable). */
const OUTPUT_ORIGIN = { source: 'notebook-output' };

/** Outputs of an execution in this browser (complete; the shared copy may be trimmed). */
export interface LocalRun {
  runId: string;
  startedAt: number;
  outputs: NotebookOutput[];
  executionCount: number | null;
  done: boolean;
  ok?: boolean;
  durationMs?: number;
}

interface NotebookRuntimeState {
  kernels: Record<string, KernelInfo>;
  /** cells waiting for or running in this browser's kernels */
  runs: Record<string, 'queued' | 'running'>;
  local: Record<string, LocalRun>;
}

export const useNotebookRuntime = create<NotebookRuntimeState>(() => ({ kernels: {}, runs: {}, local: {} }));

function patchRuns(patch: Record<string, 'queued' | 'running' | null>) {
  const runs = { ...useNotebookRuntime.getState().runs };
  for (const [k, v] of Object.entries(patch)) {
    if (v) runs[k] = v;
    else delete runs[k];
  }
  useNotebookRuntime.setState({ runs });
}

function patchLocal(cellId: string, patch: Partial<LocalRun> | null) {
  const local = { ...useNotebookRuntime.getState().local };
  if (patch === null) delete local[cellId];
  else local[cellId] = { ...(local[cellId] as LocalRun), ...patch };
  useNotebookRuntime.setState({ local });
}

/** The outputs to show: those of the latest execution, local or shared. */
export function displayedOutputs(cell: CellMeta, local: LocalRun | undefined): { outputs: NotebookOutput[]; executionCount: number | null; local: boolean } {
  if (local && (!local.done || local.runId === cell.execution?.runId || local.startedAt > (cell.execution?.at ?? 0))) {
    return { outputs: local.outputs, executionCount: local.executionCount, local: true };
  }
  return { outputs: cell.outputs, executionCount: cell.executionCount, local: false };
}

const ASSISTANT_TEXT = 20_000;
const ASSISTANT_IMAGE = 3 * 1024 * 1024;

/** Outputs as an assistant can use them: text, errors and plots (no HTML, no huge data). */
function outputsForAssistant(outputs: NotebookOutput[]): NotebookOutput[] {
  const cut = (t: string) => (t.length > ASSISTANT_TEXT ? `${t.slice(0, ASSISTANT_TEXT)}…` : t);
  return outputs.map((o) => {
    if (o.output_type === 'stream') return { ...o, text: cut(o.text) };
    if (o.output_type === 'error') return { ...o, traceback: o.traceback.slice(-20).map(cut) };
    const data: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o.data)) {
      const text = Array.isArray(v) ? v.join('') : v;
      if (typeof text !== 'string') continue;
      if (k === 'text/plain') data[k] = cut(text);
      else if ((k === 'image/png' || k === 'image/jpeg') && text.length <= ASSISTANT_IMAGE) data[k] = text;
    }
    return o.output_type === 'execute_result'
      ? { output_type: 'execute_result', data, execution_count: o.execution_count }
      : { output_type: 'display_data', data };
  });
}

/** Waits (briefly) until the editor's simulation reflects the latest model. */
async function simSettled(maxMs = 3000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    const s = useSim.getState();
    if (!s.stale && !s.compiling && !s.running) return;
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Notebooks of one open project: document edits, kernels (one per notebook) and executions. */
export class NotebookController {
  readonly docStore: NotebookDocStore;
  readonly undoManager: Y.UndoManager;
  private kernels = new Map<string, KernelClient>();
  private queues = new Map<string, Promise<unknown>>();
  /** bumped by restarts: queued cells of an older kernel are dropped */
  private generations = new Map<string, number>();
  private sent = new Map<string, { model?: Model; run?: Run | null; info?: string }>();
  private destroyed = false;

  constructor(
    private readonly session: EditorSession,
    private readonly actions: EditorActions,
    private readonly sim: SimController,
    private readonly projectName: () => string,
    private readonly notify: (n: { kind: 'runAdded'; name: string } | { kind: 'error'; message: string }) => void,
  ) {
    this.docStore = new NotebookDocStore(session.doc);
    this.undoManager = new Y.UndoManager(getNotebooksMap(session.doc), { trackedOrigins: new Set([NOTEBOOK_ORIGIN]), captureTimeout: 0 });
    useNotebookRuntime.setState({ kernels: {}, runs: {}, local: {} });
  }

  get readOnly(): boolean {
    return this.session.readOnly;
  }

  private transact(fn: () => void, origin: object = NOTEBOOK_ORIGIN): boolean {
    if (this.session.readOnly) return false;
    this.session.doc.transact(fn, origin);
    return true;
  }

  private cells(nbId: string): CellMeta[] {
    return this.docStore.getSnapshot().cells[nbId] ?? [];
  }

  /* ------------------------------------------------------------ notebooks */

  createNotebook(name?: string, cells?: NewCell[]): string | null {
    let id: string | null = null;
    const list = this.docStore.getSnapshot().list;
    const base = name?.trim() || i18n.t('notebook.defaultName');
    let unique = base;
    for (let i = 2; list.some((n) => n.name === unique); i++) unique = `${base} ${i}`;
    this.transact(() => {
      id = createNotebook(this.session.doc, { name: unique, cells: cells ?? starterCells(currentLanguage()) });
    });
    return id;
  }

  renameNotebook(id: string, name: string): void {
    const n = name.trim();
    if (!n) return;
    this.transact(() => getNotebook(this.session.doc, id)?.set('name', n));
  }

  deleteNotebook(id: string): void {
    this.shutdown(id);
    this.transact(() => getNotebooksMap(this.session.doc).delete(id));
  }

  /** Imports an .ipynb file as a new notebook. Throws if the file is not a notebook. */
  importIpynb(text: string, name: string): string | null {
    const cells = cellsFromIpynb(JSON.parse(text));
    return this.createNotebook(name, cells);
  }

  /** The notebook with the outputs shown in this browser. */
  snapshot(nbId: string): Notebook | null {
    const nb = getNotebook(this.session.doc, nbId);
    if (!nb) return null;
    const data = readNotebook(nb);
    const local = useNotebookRuntime.getState().local;
    return {
      ...data,
      cells: data.cells.map((c) => {
        const shown = displayedOutputs(c, local[c.id]);
        return { ...c, outputs: shown.outputs, executionCount: shown.executionCount };
      }),
    };
  }

  exportIpynb(nbId: string): string | null {
    const nb = this.snapshot(nbId);
    if (!nb) return null;
    const python = useNotebookRuntime.getState().kernels[nbId]?.python;
    return `${JSON.stringify(notebookToIpynb(nb, { pythonVersion: python }), null, 1)}\n`;
  }

  exportPython(nbId: string): string | null {
    const nb = this.snapshot(nbId);
    return nb ? notebookToPython(nb) : null;
  }

  /* ---------------------------------------------------------------- cells */

  /** Inserts a cell next to `refId` (or at the end). Returns its id. */
  insertCell(nbId: string, refId: string | null, where: 'above' | 'below', type: NotebookCellType, source = ''): string | null {
    const cells = this.cells(nbId);
    const i = refId ? cells.findIndex((c) => c.id === refId) : -1;
    let before: number | undefined;
    let after: number | undefined;
    if (i < 0) before = cells[cells.length - 1]?.order;
    else if (where === 'above') {
      before = cells[i - 1]?.order;
      after = cells[i].order;
    } else {
      before = cells[i].order;
      after = cells[i + 1]?.order;
    }
    let id: string | null = null;
    this.undoManager.stopCapturing();
    this.transact(() => {
      const nb = getNotebook(this.session.doc, nbId);
      if (nb) id = insertCell(nb, { type, source }, orderBetween(before, after));
    });
    return id;
  }

  deleteCells(nbId: string, ids: string[]): void {
    this.undoManager.stopCapturing();
    this.transact(() => {
      const nb = getNotebook(this.session.doc, nbId);
      if (!nb) return;
      const cells = getCells(nb);
      for (const id of ids) cells.delete(id);
    });
    for (const id of ids) patchLocal(id, null);
  }

  moveCell(nbId: string, cellId: string, delta: -1 | 1): void {
    const cells = this.cells(nbId);
    const i = cells.findIndex((c) => c.id === cellId);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= cells.length) return;
    // place it on the far side of its neighbour
    const order = delta < 0 ? orderBetween(cells[j - 1]?.order, cells[j].order) : orderBetween(cells[j].order, cells[j + 1]?.order);
    this.undoManager.stopCapturing();
    this.transact(() => this.cellMap(nbId, cellId)?.set('order', order));
  }

  setCellType(nbId: string, cellId: string, type: NotebookCellType): void {
    this.undoManager.stopCapturing();
    this.transact(() => {
      const m = this.cellMap(nbId, cellId);
      if (!m || m.get('type') === type) return;
      m.set('type', type);
      if (type === 'markdown') {
        m.set('outputs', []);
        m.set('executionCount', null);
      }
    });
    if (type === 'markdown') patchLocal(cellId, null);
  }

  clearOutputs(nbId: string, cellIds?: string[]): void {
    const ids = cellIds ?? this.cells(nbId).map((c) => c.id);
    const execution: NotebookExecution = { runId: `clear:${newId()}`, at: Date.now(), ok: true };
    this.transact(() => {
      for (const id of ids) {
        const m = this.cellMap(nbId, id);
        if (!m || (Array.isArray(m.get('outputs')) && !(m.get('outputs') as unknown[]).length && m.get('executionCount') === null)) continue;
        m.set('outputs', []);
        m.set('executionCount', null);
        m.set('execution', execution);
      }
    }, OUTPUT_ORIGIN);
    for (const id of ids) if (!useNotebookRuntime.getState().runs[id]) patchLocal(id, null);
  }

  cellMap(nbId: string, cellId: string): Y.Map<unknown> | undefined {
    return this.docStore.cellMap(nbId, cellId);
  }

  cellSource(nbId: string, cellId: string): Y.Text | undefined {
    const m = this.cellMap(nbId, cellId);
    return m ? getCellSource(m) : undefined;
  }

  /* -------------------------------------------------------------- kernels */

  /** The notebook's kernel (started on first use). */
  kernel(nbId: string): KernelClient {
    let k = this.kernels.get(nbId);
    if (!k || k.info.status === 'dead') {
      k?.terminate();
      const client = new KernelClient({
        status: (info) => {
          if (this.kernels.get(nbId) !== client) return;
          useNotebookRuntime.setState((s) => ({ kernels: { ...s.kernels, [nbId]: info } }));
        },
        action: (a) => this.onAction(a),
      });
      k = client;
      this.kernels.set(nbId, client);
      this.sent.delete(nbId);
      useNotebookRuntime.setState((s) => ({ kernels: { ...s.kernels, [nbId]: client.info } }));
      void client.start().catch(() => {});
    }
    return k;
  }

  hasKernel(nbId: string): boolean {
    return this.kernels.has(nbId);
  }

  /** Stops the running cell. Returns false when this page cannot interrupt (restart instead). */
  interrupt(nbId: string): boolean {
    return this.kernels.get(nbId)?.interrupt() ?? true;
  }

  restart(nbId: string): void {
    this.shutdown(nbId);
    this.kernel(nbId);
  }

  shutdown(nbId: string): void {
    this.generations.set(nbId, (this.generations.get(nbId) ?? 0) + 1);
    const k = this.kernels.get(nbId);
    this.kernels.delete(nbId);
    this.queues.delete(nbId);
    this.sent.delete(nbId);
    k?.terminate();
    useNotebookRuntime.setState((s) => {
      const kernels = { ...s.kernels };
      delete kernels[nbId];
      const ids = new Set(this.cells(nbId).map((c) => c.id));
      const runs = Object.fromEntries(Object.entries(s.runs).filter(([id]) => !ids.has(id)));
      return { kernels, runs };
    });
  }

  /** Requests of the Python code. Checked again here: any code can post messages from the worker. */
  private onAction(a: KernelAction) {
    if (a.kind === 'setConstant') {
      const v = this.session.store.getModel().variables[a.varId];
      const parsed = v ? parseExpression(v.equation) : null;
      const constant = !!v && (v.kind === 'aux' || v.kind === 'flow') && !v.subscripts?.length && !v.elementEquations?.length && !v.lookup;
      if (this.session.readOnly || !constant || !parsed?.ast || numericLiteral(parsed.ast) === undefined) return;
      if (typeof a.value !== 'number' || !Number.isFinite(a.value)) return;
      this.actions.updateVariable(a.varId, { equation: String(a.value) });
    } else if (a.kind === 'applyPatch') {
      // webvensim.edit(): the same rights as editing in the diagram (one undo step)
      if (this.session.readOnly || !isModelPatch(a.patch)) return;
      this.actions.applyPatch(a.patch);
    } else if (a.kind === 'addRun') {
      if (!(a.time instanceof Float64Array) || typeof a.name !== 'string') return;
      const series: Record<string, Float64Array> = {};
      for (const [k, v] of Object.entries(a.series ?? {})) if (v instanceof Float64Array && v.length === a.time.length) series[k] = v;
      const name = a.name.slice(0, 120) || 'Python';
      const color = typeof a.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(a.color) ? a.color : undefined;
      this.sim.addExternalRun('python', name, a.time, series, color);
      this.notify({ kind: 'runAdded', name });
    }
  }

  private async syncContext(nbId: string, kernel: KernelClient) {
    await simSettled();
    const model = this.session.store.getModel();
    const run = useSim.getState().current;
    // webvensim.edit() draws new variables in the view the user is looking at
    const info = { projectName: this.projectName(), readOnly: this.session.readOnly, viewId: useUI.getState().viewId };
    const infoKey = JSON.stringify(info);
    const sent = this.sent.get(nbId) ?? {};
    const ctx: KernelContext = {};
    if (sent.model !== model) ctx.model = model;
    if (sent.run !== run) ctx.results = run && !run.error ? { time: run.time, series: run.series } : run ? { time: run.time, series: run.series, error: run.error?.message } : null;
    if (sent.info !== infoKey) ctx.info = info;
    if (!Object.keys(ctx).length) return;
    await kernel.setContext(ctx);
    this.sent.set(nbId, { model, run, info: infoKey });
  }

  /* ------------------------------------------------------------ execution */

  /** Queues cells for execution. Stops at the first cell that fails. Resolves to false if one failed. */
  run(nbId: string, cellIds: string[]): Promise<boolean> {
    const kernel = this.kernel(nbId);
    const gen = this.generations.get(nbId) ?? 0;
    const ids = cellIds.filter((id) => {
      const c = this.cells(nbId).find((x) => x.id === id);
      return c?.type === 'code' && !useNotebookRuntime.getState().runs[id];
    });
    if (!ids.length) return Promise.resolve(true);
    patchRuns(Object.fromEntries(ids.map((id) => [id, 'queued' as const])));
    const prev = this.queues.get(nbId) ?? Promise.resolve();
    const job = prev.then(async () => {
      for (let i = 0; i < ids.length; i++) {
        const current = () => !this.destroyed && this.kernels.get(nbId) === kernel && (this.generations.get(nbId) ?? 0) === gen;
        if (!current() || !this.cellMap(nbId, ids[i])) {
          patchRuns({ [ids[i]]: null });
          continue;
        }
        const ok = await this.runCell(nbId, ids[i], kernel, current);
        if (!ok) {
          patchRuns(Object.fromEntries(ids.slice(i + 1).map((id) => [id, null])));
          return false;
        }
      }
      return true;
    });
    this.queues.set(nbId, job.catch(() => false));
    return job;
  }

  private async runCell(nbId: string, cellId: string, kernel: KernelClient, current: () => boolean): Promise<boolean> {
    const code = this.cellSource(nbId, cellId)?.toString() ?? '';
    const runId = newId('r');
    const startedAt = Date.now();
    patchRuns({ [cellId]: 'running' });
    patchLocal(cellId, { runId, startedAt, outputs: [], executionCount: null, done: false });
    this.session.setPresence({ nbRun: cellId });
    let state: OutputState = { outputs: [], clearPending: false };
    let timer: ReturnType<typeof setTimeout> | null = null;
    // outputs can arrive thousands of times per second: redraw at most every 50 ms
    let redraw: ReturnType<typeof setTimeout> | null = null;
    const share = (final: Partial<NotebookExecution> & { count: number | null }) => {
      const by = this.session.user;
      this.writeOutputs(nbId, cellId, state.outputs, final.count, {
        runId,
        at: startedAt,
        by: { id: by.id, name: by.name || by.email, color: by.color },
        ok: final.ok ?? true,
        ...(final.durationMs !== undefined ? { durationMs: final.durationMs } : {}),
      });
    };
    let ok = false;
    let count: number | null = null;
    try {
      if (code.trim()) {
        await this.syncContext(nbId, kernel);
        const res = await kernel.execute(code, (o) => {
          state = appendOutput(state, o);
          if (o.output_type === 'execute_result') count = o.execution_count;
          redraw ??= setTimeout(() => {
            redraw = null;
            patchLocal(cellId, { outputs: state.outputs });
          }, 50);
          // let collaborators follow long runs
          timer ??= setTimeout(() => {
            timer = null;
            if (current()) share({ count: null });
          }, 1500);
        });
        ok = res.ok;
        count = res.executionCount;
      } else ok = true;
    } catch (e) {
      ok = false;
      if (current()) {
        state = appendOutput(state, { output_type: 'error', ename: 'KernelError', evalue: e instanceof Error ? e.message : String(e), traceback: [] });
      } else {
        state = appendOutput(state, { output_type: 'stream', name: 'stderr', text: `${i18n.t('notebook.kernelRestarted')}\n` });
      }
    } finally {
      if (timer) clearTimeout(timer);
      if (redraw) clearTimeout(redraw);
      const durationMs = Date.now() - startedAt;
      patchLocal(cellId, { outputs: state.outputs, executionCount: count, done: true, ok, durationMs });
      patchRuns({ [cellId]: null });
      this.session.setPresence({ nbRun: null });
      if (code.trim()) share({ count, ok, durationMs });
    }
    return ok;
  }

  private writeOutputs(nbId: string, cellId: string, outputs: NotebookOutput[], count: number | null, execution: NotebookExecution) {
    if (this.destroyed) return;
    this.transact(() => {
      const m = this.cellMap(nbId, cellId);
      if (!m) return;
      // somebody else ran the cell after us: keep theirs
      const cur = m.get('execution') as NotebookExecution | undefined;
      if (cur && cur.runId !== execution.runId && cur.at > execution.at) return;
      m.set('outputs', outputsForDoc(outputs, i18n.t('notebook.outputTooLarge')));
      m.set('executionCount', count);
      m.set('execution', execution);
    }, OUTPUT_ORIGIN);
  }

  /**
   * Runs cells for an AI assistant or script of this user (apps/server/src/notebooks/runs.ts). The
   * notice only carries an id: what to run comes from the server, claimed with this page's session
   * (other windows of the user get nothing). The outputs go back to the server.
   */
  async runRequested(requestId: string, onStart: (nb: { id: string; name: string; cells: number }) => void): Promise<void> {
    if (this.session.readOnly || this.destroyed) return;
    let req;
    try {
      req = await api.claimNotebookRun(requestId);
    } catch {
      return; // another window took it, or it is not (any more) for us
    }
    const results: NotebookRunResult[] = req.cellIds.map((cellId) => ({ cellId, ran: false, ok: false, executionCount: null, outputs: [] }));
    const nb = req.projectId === this.session.projectId ? getNotebook(this.session.doc, req.notebookId) : undefined;
    if (nb) {
      onStart({ id: req.notebookId, name: String(nb.get('name') ?? ''), cells: req.cellIds.length });
      const startedAt = Date.now();
      await this.run(req.notebookId, req.cellIds).catch(() => false);
      const local = useNotebookRuntime.getState().local;
      for (const r of results) {
        const l = local[r.cellId];
        if (!l?.done || l.startedAt < startedAt) continue;
        Object.assign(r, { ran: true, ok: !!l.ok, executionCount: l.executionCount, outputs: outputsForAssistant(l.outputs) });
      }
    }
    await api.notebookRunResult(requestId, results).catch(() => {});
  }

  /** Cells from the first one up to (but excluding) `cellId`, or all of them. */
  cellIdsBefore(nbId: string, cellId?: string): string[] {
    const cells = this.cells(nbId);
    const i = cellId ? cells.findIndex((c) => c.id === cellId) : cells.length;
    return cells.slice(0, i < 0 ? cells.length : i).map((c) => c.id);
  }

  destroy(): void {
    this.destroyed = true;
    for (const k of this.kernels.values()) k.terminate();
    this.kernels.clear();
    this.docStore.destroy();
    this.undoManager.destroy();
    useNotebookRuntime.setState({ kernels: {}, runs: {}, local: {} });
  }
}
