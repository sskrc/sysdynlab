import {
  ENTITY_COLLECTIONS,
  canonicalName,
  type Connector,
  type EntityCollection,
  type Model,
  type SketchElement,
} from '@sysdynlab/model';

/**
 * Gives the entities of `incoming` the ids of the same entities in `reference`.
 *
 * Ids are not part of a `.mdl` file: every parse makes new ones. To apply a file that was
 * changed elsewhere to an open document as a patch (`diffModels(reference, aligned)`), so
 * that only what changed is touched — the selection, the views and the undo history of what
 * stayed keep working — the two versions have to agree on the ids first.
 *
 * "The same entity" is decided by what the file says about it:
 * - variables and dimensions by their canonical name, scenarios and graphs by their name;
 * - views by name, then the remaining ones by their order;
 * - a variable's element (stock, aux, flow, alias) by its view, type and variable; a comment
 *   by its view and text; a graph or table by its view, title and series;
 * - a cloud by the flow it is the source or sink of (else by its view);
 * - an arrow by its view and both ends.
 * When several are alike (two aliases of one variable on one view) they are paired in the
 * order of their position. Entities without a counterpart keep their own id; references
 * between entities (`view`, `varId`, a pipe's `from`/`to`, an arrow's ends) follow.
 */
export function alignIds(reference: Model, incoming: Model): Model {
  const ids: Record<EntityCollection, Map<string, string>> = {
    variables: matchBy(reference.variables, incoming.variables, (v) => canonicalName(v.name)),
    dimensions: matchBy(reference.dimensions, incoming.dimensions, (d) => canonicalName(d.name)),
    views: matchViews(reference, incoming),
    elements: new Map(),
    connectors: new Map(),
    scenarios: matchBy(reference.scenarios, incoming.scenarios, (s) => s.name),
    graphs: matchBy(reference.graphs, incoming.graphs, (g) => g.name),
  };
  const to = (coll: EntityCollection, id: string) => ids[coll].get(id) ?? id;

  // elements: keys in terms of the reference's view and variable ids
  const refElementKey = elementKeys(reference.elements, (id) => id, (id) => id);
  const inElementKey = elementKeys(
    incoming.elements,
    (id) => to('views', id),
    (id) => to('variables', id),
  );
  ids.elements = matchByKey(reference.elements, incoming.elements, refElementKey, inElementKey);

  const connectorKey = (c: Connector, view: (id: string) => string, el: (id: string) => string) => `${view(c.view)}|${el(c.from)}|${el(c.to)}`;
  ids.connectors = matchBy(
    reference.connectors,
    incoming.connectors,
    (c) => connectorKey(c, (id) => id, (id) => id),
    (c) => connectorKey(c, (id) => to('views', id), (id) => to('elements', id)),
    (c) => [c.curve?.x ?? 0, c.curve?.y ?? 0],
  );

  const out = { ...incoming } as Model;
  for (const coll of ENTITY_COLLECTIONS) {
    const src = (incoming[coll] ?? {}) as Record<string, { id: string }>;
    const next: Record<string, unknown> = {};
    for (const [id, entity] of Object.entries(src)) {
      const newId = to(coll, id);
      next[newId] = relink(coll, { ...entity, id: newId }, to);
    }
    (out as unknown as Record<string, unknown>)[coll] = next;
  }
  return out;
}

type Ids = (coll: EntityCollection, id: string) => string;

function relink(coll: EntityCollection, entity: Record<string, unknown>, to: Ids): unknown {
  if (coll === 'elements') {
    const el = entity as unknown as SketchElement;
    const next = { ...el, view: to('views', el.view) } as Record<string, unknown>;
    if ('varId' in el) next.varId = to('variables', el.varId);
    if (el.type === 'flow') {
      next.from = to('elements', el.from);
      next.to = to('elements', el.to);
    }
    return next;
  }
  if (coll === 'connectors') {
    const c = entity as unknown as Connector;
    return { ...c, view: to('views', c.view), from: to('elements', c.from), to: to('elements', c.to) };
  }
  return entity;
}

/** Pairs the entities with equal keys, alike ones in the order of `pos`. Returns incoming id -> reference id. */
function matchBy<T extends { id: string }>(
  reference: Record<string, T>,
  incoming: Record<string, T>,
  refKey: (e: T) => string,
  inKey: (e: T) => string = refKey,
  pos: (e: T) => [number, number] = () => [0, 0],
): Map<string, string> {
  const group = (all: Record<string, T>, key: (e: T) => string) => {
    const out = new Map<string, T[]>();
    for (const e of Object.values(all ?? {})) {
      const k = key(e);
      const list = out.get(k);
      if (list) list.push(e);
      else out.set(k, [e]);
    }
    for (const list of out.values()) list.sort((a, b) => cmpPos(pos(a), pos(b)) || (a.id < b.id ? -1 : 1));
    return out;
  };
  const refs = group(reference, refKey);
  const map = new Map<string, string>();
  for (const [k, list] of group(incoming, inKey)) {
    const candidates = refs.get(k);
    if (!candidates) continue;
    list.forEach((e, i) => {
      if (i < candidates.length) map.set(e.id, candidates[i].id);
    });
  }
  return map;
}

function matchByKey(
  reference: Record<string, SketchElement>,
  incoming: Record<string, SketchElement>,
  refKey: Map<string, string>,
  inKey: Map<string, string>,
): Map<string, string> {
  return matchBy(
    reference,
    incoming,
    (e) => refKey.get(e.id) ?? e.id,
    (e) => inKey.get(e.id) ?? e.id,
    (e) => [e.x, e.y],
  );
}

function cmpPos(a: [number, number], b: [number, number]): number {
  return a[1] - b[1] || a[0] - b[0];
}

function matchViews(reference: Model, incoming: Model): Map<string, string> {
  const map = matchBy(reference.views, incoming.views, (v) => v.name.trim().toLowerCase());
  const taken = new Set(map.values());
  const restRef = Object.values(reference.views ?? {})
    .filter((v) => !taken.has(v.id))
    .sort((a, b) => a.order - b.order);
  const restIn = Object.values(incoming.views ?? {})
    .filter((v) => !map.has(v.id))
    .sort((a, b) => a.order - b.order);
  restIn.forEach((v, i) => {
    if (i < restRef.length) map.set(v.id, restRef[i].id);
  });
  return map;
}

/**
 * The key of every element, with view and variable ids translated by `view` / `variable`.
 * A cloud's key comes from the flow it ends, so the flows are keyed first.
 */
function elementKeys(
  elements: Record<string, SketchElement>,
  view: (id: string) => string,
  variable: (id: string) => string,
): Map<string, string> {
  const keys = new Map<string, string>();
  const all = Object.values(elements ?? {});
  for (const el of all) {
    const v = view(el.view);
    switch (el.type) {
      case 'stock':
      case 'aux':
      case 'flow':
      case 'alias':
        keys.set(el.id, `${v}|${el.type}|${variable(el.varId)}`);
        break;
      case 'comment':
        keys.set(el.id, `${v}|comment|${el.text}`);
        break;
      case 'graph':
        keys.set(el.id, `${v}|graph|${el.display}|${el.title ?? ''}|${el.series.join('\u0001')}`);
        break;
      case 'cloud':
        break;
    }
  }
  for (const el of all) {
    if (el.type !== 'flow') continue;
    const flowKey = keys.get(el.id);
    for (const end of ['from', 'to'] as const) {
      const cloud = elements[el[end]];
      if (cloud?.type === 'cloud' && !keys.has(cloud.id)) keys.set(cloud.id, `${flowKey}|${end}`);
    }
  }
  for (const el of all) if (!keys.has(el.id)) keys.set(el.id, `${view(el.view)}|${el.type}`);
  return keys;
}
