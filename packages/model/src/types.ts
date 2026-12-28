/**
 * SysDynLab model schema.
 *
 * This is the single source of truth shared by the editor (apps/web), the
 * collaboration/persistence server (apps/server), the simulation engine
 * (packages/engine) and the Vensim .mdl importer/exporter (packages/mdl).
 *
 * The model is stored in a Yjs document (see ./ydoc.ts) so that several users
 * can edit it at the same time. Every entity (variable, element, ...) lives in
 * its own Y.Map, which gives field-level last-writer-wins merging.
 *
 * Equations are stored as Vensim-syntax text that references other variables
 * by *name* (case/whitespace/underscore-insensitive, see ./names.ts).
 */

export const MODEL_SCHEMA_VERSION = 1;

/* ------------------------------------------------------------------------ */
/* Equations                                                                */
/* ------------------------------------------------------------------------ */

/**
 * - stock:  level, integrated over time. `equation` = net rate, `initial` = initial value.
 * - flow:   rate drawn as a valve on a pipe. Same semantics as aux.
 * - aux:    auxiliary/constant. A constant is just an aux with a numeric equation.
 * - lookup: standalone graphical function (table) called like `my table(x)`.
 * - data:   exogenous time series (`lookup.points` are (time, value) pairs).
 */
export type VariableKind = 'stock' | 'flow' | 'aux' | 'lookup' | 'data';

export type LookupInterpolation = 'linear' | 'hold-backward' | 'look-forward';

export interface LookupTable {
  /** (x, y) pairs sorted by x */
  points: [number, number][];
  /** Explicit axis range, Vensim's `[(xmin,ymin)-(xmax,ymax)]` */
  range?: { xMin: number; xMax: number; yMin: number; yMax: number };
  /** Extrapolate linearly outside the table instead of clamping (Vensim default: clamp) */
  extrapolate?: boolean;
  interpolation?: LookupInterpolation;
}

/** A subscript-specific definition, e.g. `pop[north] = 10` next to `pop[south] = 20`. */
export interface ElementEquation {
  /** LHS subscripts, e.g. ["north"] or ["region", "male"] */
  subscripts: string[];
  equation: string;
  initial?: string;
  lookup?: LookupTable;
}

export interface Variable {
  id: string;
  /** Display name, e.g. "Birth Rate". Must be unique (canonically) within a model. */
  name: string;
  kind: VariableKind;
  /**
   * - stock: net rate expression (first argument of INTEG), e.g. "births - deaths"
   * - aux/flow: the expression. If `lookup` is set, this is the *input* of the
   *   lookup (Vensim `WITH LOOKUP(equation, lookup)`).
   * - lookup/data: unused (empty string)
   */
  equation: string;
  /** stock only: initial value expression */
  initial?: string;
  /** lookup table (kind lookup/data, or aux/flow "with lookup") */
  lookup?: LookupTable;
  /** LHS subscripts of the main definition, e.g. ["region"]. Empty/undefined for scalars. */
  subscripts?: string[];
  /** Additional subscript-specific definitions (main definition comes first). */
  elementEquations?: ElementEquation[];
  units?: string;
  /** Documentation / comment */
  doc?: string;
  /** Slider range for Live Tuning / sensitivity (Vensim `[min,max,step]` in units). */
  range?: { min?: number; max?: number; step?: number };
  /** Stock only: prevent the stock from becoming negative (outflows are limited). */
  nonNegative?: boolean;
  /** Free-form group name (Vensim `.groupname` sections) */
  group?: string;
  /** Vensim "supplementary" flag (not part of the feedback structure) */
  supplementary?: boolean;
}

/** Subscript range (Vensim `region: north, south ~~|`). */
export interface Dimension {
  id: string;
  name: string;
  /**
   * Elements in order. Entries may also be the names of other dimensions
   * (subranges), which are expanded by the engine. Numeric ranges such as
   * `(a1-a5)` are stored already expanded.
   */
  elements: string[];
  /** Vensim mapping `-> other dim` (optionally with an explicit element list). */
  mappings?: { to: string; elements?: string[] }[];
  /** Vensim equivalence `this <-> other` */
  equivalentTo?: string;
  doc?: string;
}

/* ------------------------------------------------------------------------ */
/* Sketch (diagram)                                                          */
/* ------------------------------------------------------------------------ */

export interface View {
  id: string;
  name: string;
  order: number;
}

export type ElementType = 'stock' | 'aux' | 'flow' | 'cloud' | 'alias' | 'comment' | 'graph';

export type LabelPosition = 'bottom' | 'top' | 'left' | 'right' | 'center';

export interface ElementStyle {
  /** text/outline color (CSS color) */
  color?: string;
  /** fill color (CSS color) */
  fill?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
}

interface ElementBase {
  id: string;
  /** View (sheet) id this element belongs to */
  view: string;
  /** Center position in sketch coordinates (pixels at 100% zoom) */
  x: number;
  y: number;
  /** Half-extents are NOT used; w/h are the full width/height when meaningful */
  w?: number;
  h?: number;
  labelPos?: LabelPosition;
  style?: ElementStyle;
}

export interface StockElement extends ElementBase {
  type: 'stock';
  varId: string;
}

/** Auxiliary, constant, lookup or data variable shown as text (optionally with a shape). */
export interface AuxElement extends ElementBase {
  type: 'aux';
  varId: string;
  shape?: 'none' | 'circle' | 'box' | 'diamond';
}

/**
 * A flow: a valve at (x, y) on a pipe from `from` to `to` (stock or cloud elements).
 * `points` are optional intermediate bend points of the pipe (excluding ends & valve).
 */
export interface FlowElement extends ElementBase {
  type: 'flow';
  varId: string;
  from: string;
  to: string;
  points?: [number, number][];
}

/** Source/sink of a flow outside of the model boundary. */
export interface CloudElement extends ElementBase {
  type: 'cloud';
}

/** Shadow (ghost) variable: another view's/elsewhere's variable shown as `<name>`. */
export interface AliasElement extends ElementBase {
  type: 'alias';
  varId: string;
}

/** Free text, box, or loop marker (R/B with rotation arrow). */
export interface CommentElement extends ElementBase {
  type: 'comment';
  text: string;
  shape?: 'none' | 'box' | 'loop-cw' | 'loop-ccw';
}

/**
 * A live graph or table of simulation results placed on the diagram
 * (Vensim "input/output objects"). (x, y) is the center, w/h its size.
 */
export interface GraphElement extends ElementBase {
  type: 'graph';
  display: 'graph' | 'table';
  title?: string;
  /** Variable names, optionally subscripted ("Population[north]"); a bare subscripted name shows all elements. */
  series: string[];
  /** Variable on the horizontal axis (phase plot, Vensim `:X-AXIS`). Undefined = Time. */
  xAxis?: string;
  yMin?: number;
  yMax?: number;
  /** also draw the runs/scenarios selected for comparison */
  showCompared?: boolean;
}

export type SketchElement =
  | StockElement
  | AuxElement
  | FlowElement
  | CloudElement
  | AliasElement
  | CommentElement
  | GraphElement;

export type Polarity = '+' | '-' | '?' | '';

/** Information arrow (causal link) between two elements of the same view. */
export interface Connector {
  id: string;
  view: string;
  /** source element id */
  from: string;
  /** target element id */
  to: string;
  /**
   * Arc control point (sketch coords) that the arc passes through.
   * Undefined = straight line.
   */
  curve?: { x: number; y: number };
  polarity?: Polarity;
  /** Draw a delay mark (//) on the arrow */
  delay?: boolean;
  color?: string;
  /** dashed line, e.g. for initial-value-only links */
  dashed?: boolean;
}

/* ------------------------------------------------------------------------ */
/* Simulation settings, scenarios & shared graphs                           */
/* ------------------------------------------------------------------------ */

export type IntegrationMethod = 'euler' | 'rk2' | 'rk4';

export interface SimSettings {
  initialTime: number;
  finalTime: number;
  timeStep: number;
  /** Output interval (Vensim SAVEPER). Defaults to timeStep. */
  saveStep?: number;
  timeUnits: string;
  method: IntegrationMethod;
}

/** Named set of constant overrides shared with collaborators. */
export interface Scenario {
  id: string;
  name: string;
  color?: string;
  /** canonical-or-display variable name -> value */
  overrides: Record<string, number>;
  /** Optional settings override (e.g. longer horizon) */
  settings?: Partial<SimSettings>;
}

export interface GraphSeries {
  /** Variable name, optionally subscripted e.g. "Population[north]" */
  variable: string;
  color?: string;
  /** Which runs to show. Undefined = current run (+ compared runs selected in UI). */
  runs?: string[];
}

export interface GraphDef {
  id: string;
  name: string;
  kind: 'line' | 'stacked' | 'table' | 'scatter';
  series: GraphSeries[];
  /** scatter: x variable */
  xVariable?: string;
  yMin?: number;
  yMax?: number;
}

/* ------------------------------------------------------------------------ */
/* Whole model                                                               */
/* ------------------------------------------------------------------------ */

export interface ModelInfo {
  schemaVersion: number;
  /** Free text shown in the model properties dialog */
  description?: string;
  /** Where the model came from, e.g. "vensim-mdl" */
  source?: string;
}

/** Plain-JSON snapshot of the whole model (what the Y.Doc holds). */
export interface Model {
  info: ModelInfo;
  settings: SimSettings;
  variables: Record<string, Variable>;
  dimensions: Record<string, Dimension>;
  views: Record<string, View>;
  elements: Record<string, SketchElement>;
  connectors: Record<string, Connector>;
  scenarios: Record<string, Scenario>;
  graphs: Record<string, GraphDef>;
}

/** Names of the entity collections stored as Y.Map<Y.Map> in the Y.Doc. */
export const ENTITY_COLLECTIONS = [
  'variables',
  'dimensions',
  'views',
  'elements',
  'connectors',
  'scenarios',
  'graphs',
] as const;

export type EntityCollection = (typeof ENTITY_COLLECTIONS)[number];

export interface EntityTypeMap {
  variables: Variable;
  dimensions: Dimension;
  views: View;
  elements: SketchElement;
  connectors: Connector;
  scenarios: Scenario;
  graphs: GraphDef;
}
