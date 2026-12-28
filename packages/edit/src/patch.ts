import * as Y from 'yjs';
import {
  ENTITY_COLLECTIONS,
  deleteEntity,
  getCollection,
  getInfoMap,
  getSettingsMap,
  jsonEqual,
  patchEntity,
  putEntity,
  type EntityCollection,
  type Model,
} from '@sysdynlab/model';

/**
 * The difference between two versions of a model, as field-level changes.
 *
 * Edits are computed on a plain copy of the model (see ./apply.ts) and then
 * written to the shared Y.Doc as a patch: unchanged fields are not touched,
 * so concurrent edits of other fields by collaborators are kept.
 */
export interface ModelPatch {
  info?: FieldChanges;
  settings?: FieldChanges;
  entities: EntityChange[];
}

export interface FieldChanges {
  set: Record<string, unknown>;
  unset: string[];
}

export type EntityChange =
  | { coll: EntityCollection; id: string; op: 'put'; value: Record<string, unknown> }
  | { coll: EntityCollection; id: string; op: 'patch'; set: Record<string, unknown>; unset: string[] }
  | { coll: EntityCollection; id: string; op: 'delete' };

function fieldChanges(before: object | undefined, after: object | undefined): FieldChanges | undefined {
  const a = (before ?? {}) as Record<string, unknown>;
  const b = (after ?? {}) as Record<string, unknown>;
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  for (const [k, v] of Object.entries(b)) {
    if (v === undefined) continue;
    if (!jsonEqual(a[k], v)) set[k] = v;
  }
  for (const [k, v] of Object.entries(a)) {
    if (v !== undefined && b[k] === undefined) unset.push(k);
  }
  return Object.keys(set).length || unset.length ? { set, unset } : undefined;
}

/** Field-level changes that turn `before` into `after`. */
export function diffModels(before: Model, after: Model): ModelPatch {
  const patch: ModelPatch = { entities: [] };
  const info = fieldChanges(before.info, after.info);
  if (info) patch.info = info;
  const settings = fieldChanges(before.settings, after.settings);
  if (settings) patch.settings = settings;
  for (const coll of ENTITY_COLLECTIONS) {
    const a = (before[coll] ?? {}) as unknown as Record<string, Record<string, unknown>>;
    const b = (after[coll] ?? {}) as unknown as Record<string, Record<string, unknown>>;
    for (const [id, value] of Object.entries(b)) {
      const old = a[id];
      if (!old || old.type !== value.type) {
        patch.entities.push({ coll, id, op: 'put', value: JSON.parse(JSON.stringify(value)) as Record<string, unknown> });
        continue;
      }
      const ch = fieldChanges(old, value);
      if (ch) patch.entities.push({ coll, id, op: 'patch', set: JSON.parse(JSON.stringify(ch.set)) as Record<string, unknown>, unset: ch.unset });
    }
    for (const id of Object.keys(a)) if (!b[id]) patch.entities.push({ coll, id, op: 'delete' });
  }
  return patch;
}

export function isEmptyPatch(patch: ModelPatch): boolean {
  return !patch.info && !patch.settings && patch.entities.length === 0;
}

function applyFields(map: Y.Map<unknown>, ch: FieldChanges | undefined) {
  if (!ch) return;
  for (const [k, v] of Object.entries(ch.set)) if (!jsonEqual(map.get(k), v)) map.set(k, v !== null && typeof v === 'object' ? structuredClone(v) : v);
  for (const k of ch.unset) map.delete(k);
}

/**
 * Writes a patch to a Y.Doc. Call it inside `doc.transact(..., origin)` so
 * that the whole patch is one update (and one undo step for local edits).
 */
export function applyModelPatch(doc: Y.Doc, patch: ModelPatch): void {
  applyFields(getInfoMap(doc), patch.info);
  applyFields(getSettingsMap(doc), patch.settings);
  for (const ch of patch.entities) {
    if (ch.op === 'delete') deleteEntity(doc, ch.coll, ch.id);
    else if (ch.op === 'put') putEntity(doc, ch.coll, { ...ch.value, id: ch.id } as never);
    else if (getCollection(doc, ch.coll).has(ch.id)) {
      const p: Record<string, unknown> = { ...ch.set };
      for (const k of ch.unset) p[k] = undefined;
      delete p.id;
      patchEntity(doc, ch.coll, ch.id, p as never);
    }
    // a patch of an entity that a collaborator deleted in the meantime is dropped
  }
}

const COLLECTIONS = new Set<string>(ENTITY_COLLECTIONS);
const MAX_PATCH_ENTITIES = 20_000;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFieldChanges(v: unknown): v is FieldChanges {
  return isPlainObject(v) && isPlainObject(v.set) && Array.isArray(v.unset) && v.unset.every((k) => typeof k === 'string');
}

/**
 * Structural check of a patch from an untrusted source (e.g. code running in
 * a notebook's Web Worker). It does not validate the model semantics.
 */
export function isModelPatch(v: unknown): v is ModelPatch {
  if (!isPlainObject(v) || !Array.isArray(v.entities) || v.entities.length > MAX_PATCH_ENTITIES) return false;
  if (v.info !== undefined && !isFieldChanges(v.info)) return false;
  if (v.settings !== undefined && !isFieldChanges(v.settings)) return false;
  return v.entities.every((e: unknown) => {
    if (!isPlainObject(e) || typeof e.id !== 'string' || !e.id || e.id.length > 200 || !COLLECTIONS.has(e.coll as string)) return false;
    if (e.op === 'delete') return true;
    if (e.op === 'put') return isPlainObject(e.value);
    if (e.op === 'patch') return isFieldChanges(e);
    return false;
  });
}
