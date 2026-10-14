import { canonicalName } from './names';
import type { Connector, Model, SketchElement, Variable } from './types';

/** Index of variables by canonical name. */
export function variablesByName(model: Pick<Model, 'variables'>): Map<string, Variable> {
  const map = new Map<string, Variable>();
  for (const v of Object.values(model.variables)) map.set(canonicalName(v.name), v);
  return map;
}

export function elementsOfView(model: Pick<Model, 'elements'>, viewId: string): SketchElement[] {
  return Object.values(model.elements).filter((e) => e.view === viewId);
}

export function connectorsOfView(model: Pick<Model, 'connectors'>, viewId: string): Connector[] {
  return Object.values(model.connectors).filter((c) => c.view === viewId);
}

/** Sketch elements (any view) that display the given variable. */
export function elementsOfVariable(model: Pick<Model, 'elements'>, varId: string): SketchElement[] {
  return Object.values(model.elements).filter((e) => 'varId' in e && e.varId === varId);
}

export function sortedViews(model: Pick<Model, 'views'>) {
  return Object.values(model.views).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}
