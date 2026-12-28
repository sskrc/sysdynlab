import * as Y from 'yjs';
import { DEFAULT_SETTINGS } from './defaults';
import {
  ENTITY_COLLECTIONS,
  MODEL_SCHEMA_VERSION,
  type EntityCollection,
  type EntityTypeMap,
  type Model,
  type ModelInfo,
  type SimSettings,
} from './types';

/**
 * Y.Doc layout
 *
 *   doc.getMap('info')        -> ModelInfo fields (plain values)
 *   doc.getMap('settings')    -> SimSettings fields (plain values)
 *   doc.getMap('variables')   -> id -> Y.Map(Variable fields)
 *   doc.getMap('dimensions')  -> id -> Y.Map(Dimension fields)
 *   doc.getMap('views')       -> id -> Y.Map(View fields)
 *   doc.getMap('elements')    -> id -> Y.Map(SketchElement fields)
 *   doc.getMap('connectors')  -> id -> Y.Map(Connector fields)
 *   doc.getMap('scenarios')   -> id -> Y.Map(Scenario fields)
 *   doc.getMap('graphs')      -> id -> Y.Map(GraphDef fields)
 *   doc.getMap('liveTuning')   -> constant key -> number (shared Live Tuning slider values; not part of the Model)
 *   doc.getMap('notebooks')   -> id -> Y.Map(notebook with its cells; not part of the Model, see ./notebook.ts)
 *
 * Field values are JSON values (objects/arrays are replaced as a whole).
 */

export type EntityMap = Y.Map<unknown>;

export function getInfoMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap('info');
}

export function getSettingsMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap('settings');
}

export function getCollection(doc: Y.Doc, name: EntityCollection): Y.Map<EntityMap> {
  return doc.getMap(name) as Y.Map<EntityMap>;
}

/**
 * Live Tuning slider values shared by everybody who has the project open
 * (constant key, e.g. "contact rate" or "pop[north]", -> value). They override
 * the model's constants in simulations but do not change the model itself.
 */
export function getSharedSlidersMap(doc: Y.Doc): Y.Map<number> {
  return doc.getMap('liveTuning');
}

function cloneValue<T>(v: T): T {
  return v !== null && typeof v === 'object' ? structuredClone(v) : v;
}

/** Creates a Y.Map for an entity. Undefined fields are skipped. */
export function entityToYMap(entity: object): EntityMap {
  const m = new Y.Map<unknown>();
  for (const [k, v] of Object.entries(entity)) {
    if (v !== undefined) m.set(k, cloneValue(v));
  }
  return m;
}

export function readEntity<C extends EntityCollection>(m: EntityMap): EntityTypeMap[C] {
  return m.toJSON() as EntityTypeMap[C];
}

/** Inserts (or replaces) an entity. Must be called inside a transaction for batching. */
export function putEntity<C extends EntityCollection>(doc: Y.Doc, coll: C, entity: EntityTypeMap[C]): void {
  getCollection(doc, coll).set(entity.id, entityToYMap(entity));
}

/**
 * Applies a field patch. `undefined` values delete the field.
 * Unchanged values are not written (avoids useless updates).
 */
export function patchEntity<C extends EntityCollection>(
  doc: Y.Doc,
  coll: C,
  id: string,
  patch: Partial<EntityTypeMap[C]>,
): boolean {
  const m = getCollection(doc, coll).get(id);
  if (!m) return false;
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) {
      if (m.has(k)) m.delete(k);
    } else if (!jsonEqual(m.get(k), v)) {
      m.set(k, cloneValue(v));
    }
  }
  return true;
}

export function deleteEntity(doc: Y.Doc, coll: EntityCollection, id: string): void {
  getCollection(doc, coll).delete(id);
}

export function getEntity<C extends EntityCollection>(doc: Y.Doc, coll: C, id: string): EntityTypeMap[C] | undefined {
  const m = getCollection(doc, coll).get(id);
  return m ? readEntity<C>(m) : undefined;
}

export function readSettings(doc: Y.Doc): SimSettings {
  return { ...DEFAULT_SETTINGS, ...(getSettingsMap(doc).toJSON() as Partial<SimSettings>) };
}

export function readInfo(doc: Y.Doc): ModelInfo {
  return { schemaVersion: MODEL_SCHEMA_VERSION, ...(getInfoMap(doc).toJSON() as Partial<ModelInfo>) };
}

/** Plain JSON snapshot of the whole document. */
export function yDocToModel(doc: Y.Doc): Model {
  const model = {
    info: readInfo(doc),
    settings: readSettings(doc),
  } as Model;
  for (const coll of ENTITY_COLLECTIONS) {
    const out: Record<string, unknown> = {};
    getCollection(doc, coll).forEach((m, id) => {
      out[id] = m.toJSON();
    });
    (model as unknown as Record<string, unknown>)[coll] = out;
  }
  return model;
}

function writeModel(doc: Y.Doc, model: Model): void {
  const info = getInfoMap(doc);
  for (const [k, v] of Object.entries(model.info ?? {})) if (v !== undefined) info.set(k, cloneValue(v));
  if (!info.has('schemaVersion')) info.set('schemaVersion', MODEL_SCHEMA_VERSION);
  const settings = getSettingsMap(doc);
  for (const [k, v] of Object.entries({ ...DEFAULT_SETTINGS, ...model.settings })) {
    if (v !== undefined) settings.set(k, v);
  }
  for (const coll of ENTITY_COLLECTIONS) {
    const target = getCollection(doc, coll);
    const src = (model[coll] ?? {}) as Record<string, object>;
    for (const [id, entity] of Object.entries(src)) {
      target.set(id, entityToYMap({ ...entity, id }));
    }
  }
}

/** Writes a model into a (normally empty) Y.Doc. Returns the doc. */
export function modelToYDoc(model: Model, doc: Y.Doc = new Y.Doc(), origin?: unknown): Y.Doc {
  doc.transact(() => writeModel(doc, model), origin);
  return doc;
}

/**
 * Replaces the entire content of a (possibly live, shared) Y.Doc with `model`.
 * Used for restoring snapshots: connected clients receive the change as a normal update.
 */
export function replaceDocContent(doc: Y.Doc, model: Model, origin?: unknown): void {
  doc.transact(() => {
    getInfoMap(doc).clear();
    getSettingsMap(doc).clear();
    for (const coll of ENTITY_COLLECTIONS) getCollection(doc, coll).clear();
    writeModel(doc, model);
  }, origin);
}

/** Encodes a model as a Yjs update (the binary format stored by the server). */
export function encodeModel(model: Model): Uint8Array {
  return Y.encodeStateAsUpdate(modelToYDoc(model));
}

/** Decodes a Yjs update into a plain model. */
export function decodeModel(update: Uint8Array): Model {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, update);
  return yDocToModel(doc);
}

export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    if (a.length !== bb.length) return false;
    for (let i = 0; i < a.length; i++) if (!jsonEqual(a[i], bb[i])) return false;
    return true;
  }
  const ka = Object.keys(a as object).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b as object).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!jsonEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  }
  return true;
}
