import { newId } from './ids';
import { MODEL_SCHEMA_VERSION, type Model, type SimSettings, type View } from './types';

export const DEFAULT_SETTINGS: SimSettings = {
  initialTime: 0,
  finalTime: 100,
  timeStep: 1,
  saveStep: 1,
  timeUnits: 'Month',
  method: 'euler',
};

/** Default sizes of sketch elements (Vensim-like). */
export const DEFAULT_SIZES = {
  stock: { w: 80, h: 48 },
  aux: { w: 60, h: 24 },
  flow: { w: 18, h: 18 },
  cloud: { w: 34, h: 22 },
  alias: { w: 60, h: 24 },
  comment: { w: 120, h: 40 },
  graph: { w: 340, h: 210 },
} as const;

export function createEmptyModel(viewName = 'View 1'): Model {
  const view: View = { id: newId('v'), name: viewName, order: 0 };
  return {
    info: { schemaVersion: MODEL_SCHEMA_VERSION },
    settings: { ...DEFAULT_SETTINGS },
    variables: {},
    dimensions: {},
    views: { [view.id]: view },
    elements: {},
    connectors: {},
    scenarios: {},
    graphs: {},
  };
}
