import * as Y from 'yjs';
import {
  getCells,
  getNotebooksMap,
  readCell,
  readNotebookMeta,
  sortedCellMaps,
  type NotebookCell,
  type NotebookMeta,
} from '@sysdynlab/model';

/** A cell without its source (the source is a Y.Text edited in place, see CellEditor). */
export type CellMeta = Omit<NotebookCell, 'source'>;

export interface NotebooksSnapshot {
  list: NotebookMeta[];
  cells: Record<string, CellMeta[]>;
}

function readMeta(m: Y.Map<unknown>): CellMeta {
  const { source: _source, ...meta } = readCell(m);
  return meta;
}

/**
 * Immutable snapshot of the project's notebooks (see packages/model/src/notebook.ts),
 * updated incrementally. Typing in a cell does not produce a new snapshot.
 */
export class NotebookDocStore {
  private readonly map: Y.Map<Y.Map<unknown>>;
  private snap: NotebooksSnapshot;
  private dirtyNotebooks = new Set<string>();
  private dirtyCells = new Set<string>();
  private listDirty = false;
  private listeners = new Set<() => void>();

  constructor(private readonly doc: Y.Doc) {
    this.map = getNotebooksMap(doc);
    const cells: Record<string, CellMeta[]> = {};
    this.map.forEach((nb, id) => (cells[id] = sortedCellMaps(nb).map(readMeta)));
    this.snap = { list: this.readList(), cells };
    this.map.observeDeep(this.onEvents);
    doc.on('afterTransaction', this.flush);
  }

  private readList(): NotebookMeta[] {
    const out: NotebookMeta[] = [];
    this.map.forEach((nb) => out.push(readNotebookMeta(nb)));
    return out.sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
  }

  private onEvents = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
    for (const e of events) {
      if (e.target instanceof Y.Text) continue;
      if (e.target === this.map) {
        this.listDirty = true;
        for (const k of (e as Y.YMapEvent<unknown>).keysChanged) this.dirtyNotebooks.add(k);
        continue;
      }
      const [nbId, , cellId] = e.path.map(String);
      this.dirtyNotebooks.add(nbId);
      if (e.path.length === 1) this.listDirty = true; // name / order
      if (e.path.length === 2) for (const k of (e as Y.YMapEvent<unknown>).keysChanged) this.dirtyCells.add(k);
      if (cellId) this.dirtyCells.add(cellId);
    }
  };

  private flush = () => {
    if (!this.dirtyNotebooks.size && !this.listDirty) return;
    const cells = { ...this.snap.cells };
    for (const id of this.dirtyNotebooks) {
      const nb = this.map.get(id);
      if (!nb) {
        delete cells[id];
        continue;
      }
      const prev = new Map((cells[id] ?? []).map((c) => [c.id, c]));
      cells[id] = sortedCellMaps(nb).map((m) => {
        const cid = String(m.get('id'));
        const old = prev.get(cid);
        return old && !this.dirtyCells.has(cid) && old.order === Number(m.get('order')) ? old : readMeta(m);
      });
    }
    this.snap = { list: this.listDirty ? this.readList() : this.snap.list, cells };
    this.dirtyNotebooks.clear();
    this.dirtyCells.clear();
    this.listDirty = false;
    this.listeners.forEach((l) => l());
  };

  getSnapshot = (): NotebooksSnapshot => this.snap;

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  cellMap(nbId: string, cellId: string): Y.Map<unknown> | undefined {
    const nb = this.map.get(nbId);
    return nb ? getCells(nb).get(cellId) : undefined;
  }

  destroy(): void {
    this.map.unobserveDeep(this.onEvents);
    this.doc.off('afterTransaction', this.flush);
    this.listeners.clear();
  }
}
