import type * as Y from 'yjs';
import type { Model } from '@sysdynlab/model';
import { decodeMdlBytes, parseMdl, writeMdl } from '@sysdynlab/mdl';
import { alignIds, applyModelPatch, diffModels, isEmptyPatch } from '@sysdynlab/edit';
import type { EditorSession } from '../editor/session/collab';
import { EXTERNAL_ORIGIN, LOAD_ORIGIN, SYSTEM_ORIGIN } from '../editor/session/origins';

/**
 * One file open in the embedded editor: whether the document differs from the file, what to
 * save, and how to take a change made to the file elsewhere.
 *
 * `base` is the file as the document last agreed with it (loaded, saved, or changed
 * elsewhere), in the document's ids. A change from elsewhere is applied as the difference
 * between `base` and the new file, so the user's unsaved changes to other things stay.
 */
export class EmbeddedFile {
  private base: Model;
  private baseText: string;
  /** model changes made in the editor so far, and how many of them the file holds */
  private changes = 0;
  private savedChanges = 0;
  private seen: Model;
  private pending = new Map<string, { changes: number; text: string; model: Model }>();

  constructor(
    private readonly session: EditorSession,
    /** the text of the file the session was loaded from */
    text: string,
    private readonly onDirty: (dirty: boolean) => void,
  ) {
    this.base = session.store.getModel();
    this.baseText = text;
    this.seen = this.base;
    session.doc.on('afterTransaction', this.afterTransaction);
  }

  get dirty(): boolean {
    return this.changes !== this.savedChanges;
  }

  // registered after the ModelStore's handler, so the store has taken the transaction in
  private afterTransaction = (tr: Y.Transaction) => {
    const model = this.session.store.getModel();
    if (model === this.seen) return;
    this.seen = model;
    if (tr.origin === EXTERNAL_ORIGIN || tr.origin === LOAD_ORIGIN) return;
    if (tr.origin === SYSTEM_ORIGIN) {
      // automatic fix-ups (the first view of a file without one) are not the user's changes
      this.base = model;
      return;
    }
    const was = this.dirty;
    this.changes++;
    if (!was) this.onDirty(true);
  };

  /** The file as it is now. `saved(requestId)` makes it the file. */
  serialize(requestId: string): Uint8Array {
    const model = this.session.store.getModel();
    const text = writeMdl(model);
    this.pending.set(requestId, { changes: this.changes, text, model });
    return new TextEncoder().encode(text);
  }

  saved(requestId: string): void {
    const p = this.pending.get(requestId);
    if (!p) return;
    this.pending.delete(requestId);
    this.base = p.model;
    this.baseText = p.text;
    const was = this.dirty;
    // changes made while the page was storing the file are still unsaved
    this.savedChanges = Math.max(this.savedChanges, p.changes);
    if (was !== this.dirty) this.onDirty(this.dirty);
  }

  saveFailed(requestId: string): void {
    this.pending.delete(requestId);
  }

  /** Applies a change made to the file elsewhere. Returns whether the document changed. */
  applyExternal(bytes: Uint8Array): boolean {
    const text = decodeMdlBytes(bytes);
    if (text === this.baseText) return false;
    const theirs = alignIds(this.base, parseMdl(text).model);
    const patch = diffModels(this.base, theirs);
    this.base = theirs;
    this.baseText = text;
    if (isEmptyPatch(patch)) return false;
    const doc = this.session.doc;
    doc.transact(() => applyModelPatch(doc, patch), EXTERNAL_ORIGIN);
    if (!this.dirty) this.base = this.session.store.getModel();
    return true;
  }

  destroy(): void {
    this.session.doc.off('afterTransaction', this.afterTransaction);
  }
}

/** Reads a `.mdl` file's bytes. */
export function readMdl(bytes: Uint8Array, viewNameFallback?: string): { model: Model; text: string; warnings: ReturnType<typeof parseMdl>['warnings'] } {
  const text = decodeMdlBytes(bytes);
  const { model, warnings } = parseMdl(text, viewNameFallback ? { viewNameFallback } : {});
  return { model, text, warnings };
}
