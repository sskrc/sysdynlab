import * as Y from 'yjs';
import {
  ENTITY_COLLECTIONS,
  getCollection,
  getInfoMap,
  getSettingsMap,
  readInfo,
  readSettings,
  yDocToModel,
  type EntityCollection,
  type Model,
} from '@webvensim/model';

/**
 * Keeps an immutable plain-JSON snapshot of the Y.Doc up to date incrementally.
 * Unchanged entities keep their object identity, so React components can memoize.
 */
export class ModelStore {
  private model: Model;
  private listeners = new Set<() => void>();
  private dirty = new Map<EntityCollection, Set<string>>();
  private settingsDirty = false;
  private infoDirty = false;
  private cleanups: (() => void)[] = [];

  constructor(public readonly doc: Y.Doc) {
    this.model = yDocToModel(doc);
    for (const coll of ENTITY_COLLECTIONS) {
      const ymap = getCollection(doc, coll);
      const handler = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
        let set = this.dirty.get(coll);
        if (!set) this.dirty.set(coll, (set = new Set()));
        for (const e of events) {
          if (e.target === ymap) {
            for (const key of (e as Y.YMapEvent<unknown>).keysChanged) set.add(key);
          } else if (e.path.length > 0) {
            set.add(String(e.path[0]));
          }
        }
      };
      ymap.observeDeep(handler);
      this.cleanups.push(() => ymap.unobserveDeep(handler));
    }
    const sHandler = () => (this.settingsDirty = true);
    const iHandler = () => (this.infoDirty = true);
    getSettingsMap(doc).observe(sHandler);
    getInfoMap(doc).observe(iHandler);
    this.cleanups.push(() => getSettingsMap(doc).unobserve(sHandler));
    this.cleanups.push(() => getInfoMap(doc).unobserve(iHandler));
    const after = () => this.flush();
    doc.on('afterTransaction', after);
    this.cleanups.push(() => doc.off('afterTransaction', after));
  }

  private flush() {
    if (this.dirty.size === 0 && !this.settingsDirty && !this.infoDirty) return;
    let next: Model = { ...this.model };
    for (const [coll, ids] of this.dirty) {
      if (ids.size === 0) continue;
      const ymap = getCollection(this.doc, coll);
      const copy = { ...(next[coll] as Record<string, unknown>) };
      for (const id of ids) {
        const m = ymap.get(id);
        if (m instanceof Y.Map) copy[id] = { ...m.toJSON(), id };
        else delete copy[id];
      }
      next = { ...next, [coll]: copy };
    }
    if (this.settingsDirty) next.settings = readSettings(this.doc);
    if (this.infoDirty) next.info = readInfo(this.doc);
    this.dirty.clear();
    this.settingsDirty = false;
    this.infoDirty = false;
    this.model = next;
    for (const l of this.listeners) l();
  }

  getModel = (): Model => this.model;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  destroy(): void {
    this.cleanups.forEach((c) => c());
    this.listeners.clear();
  }
}
