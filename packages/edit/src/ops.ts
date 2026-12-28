import { z } from 'zod';

/**
 * Editing operations: the vocabulary shared by the REST API
 * (`POST /api/projects/:id/edit`), the MCP server (tool `edit_model`) and the
 * notebooks' Python module (`sysdynlab.edit`). Variables are addressed by
 * name (case, spaces and underscores do not matter), so a script or an AI
 * never needs to know internal ids.
 *
 * Unknown fields are rejected (strict objects), so that a typo such as
 * `initialValue` is reported instead of being silently ignored.
 */

const MAX_TEXT = 20_000;

const varName = z.string().trim().min(1).max(200);
const expression = z.string().max(MAX_TEXT);
const coord = z.number().min(-1_000_000).max(1_000_000);
const viewRef = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe('View (diagram sheet) name or id. Default: the view the user is looking at in the editor, else the first view.');

const lookupSchema = z.strictObject({
  points: z
    .array(z.tuple([z.number(), z.number()]))
    .min(1)
    .max(10_000)
    .describe('(x, y) pairs sorted by x, e.g. [[0, 0], [1, 0.5], [2, 1]]. For data variables x is the time.'),
  range: z.strictObject({ xMin: z.number(), xMax: z.number(), yMin: z.number(), yMax: z.number() }).optional(),
  extrapolate: z.boolean().optional().describe('Extrapolate linearly outside the table instead of holding the end values.'),
  interpolation: z.enum(['linear', 'hold-backward', 'look-forward']).optional(),
});

const sliderRange = z
  .strictObject({ min: z.number().optional(), max: z.number().optional(), step: z.number().positive().optional() })
  .describe('Slider range of a constant (Live Tuning, sensitivity analysis).');

const elementEquation = z.strictObject({
  subscripts: z.array(z.string().trim().min(1)).min(1).describe('Subscript elements of this definition, e.g. ["north"]'),
  equation: expression,
  initial: expression.optional(),
  lookup: lookupSchema.optional(),
});

const units = z.string().max(500).describe('Units, e.g. "people", "people/Month", "1/Month", "dmnl".');
const doc = z.string().max(MAX_TEXT).describe('Documentation (comment) of the variable.');
const KIND_HELP = 'stock: level (integrated); flow: rate drawn as a valve on a pipe; aux: auxiliary or constant; lookup: graphical function; data: time series.';
const kind = z.enum(['stock', 'flow', 'aux', 'lookup', 'data']);

/** Variable fields that `updateVariable` can change (`null` removes an optional field). */
const variableFields = {
  equation: expression
    .describe(
      'Vensim-syntax expression. aux/flow: the value (a number makes a constant). stock: the net rate, e.g. "births - deaths" (filled in automatically from the connected flows when omitted).',
    )
    .optional(),
  initial: expression.describe('stock only: initial value expression.').optional(),
  units: units.optional(),
  doc: doc.optional(),
  lookup: lookupSchema
    .describe('Table of a lookup/data variable, or of an aux/flow "WITH LOOKUP" (then equation is the input of the table).')
    .optional(),
  subscripts: z.array(z.string().trim().min(1)).max(10).describe('Subscript ranges (dimensions) of the variable, e.g. ["region"].').optional(),
  elementEquations: z.array(elementEquation).max(10_000).describe('Additional per-element definitions of a subscripted variable.').optional(),
  range: sliderRange.optional(),
  nonNegative: z.boolean().describe('stock only: never let the stock become negative.').optional(),
  group: z.string().max(200).optional(),
  supplementary: z.boolean().optional(),
};

type Nullable<T extends Record<string, z.ZodOptional<z.ZodType>>> = {
  [K in keyof T]: z.ZodOptional<z.ZodNullable<T[K] extends z.ZodOptional<infer U> ? U : never>>;
};

function nullableFields<T extends Record<string, z.ZodOptional<z.ZodType>>>(fields: T): Nullable<T> {
  return Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.unwrap().nullable().optional()])) as unknown as Nullable<T>;
}

const flowEnd = z
  .union([varName, z.null()])
  .describe('Name of a stock, or null for a cloud (outside the model boundary).');

export const opSchemas = {
  addVariable: z
    .strictObject({
      op: z.literal('addVariable'),
      name: varName.describe('Unique variable name, e.g. "Population" or "birth rate".'),
      kind: kind.describe(`${KIND_HELP} Default: aux (flow when from/to are given).`).optional(),
      ...variableFields,
      from: flowEnd.optional().describe('flow only: the stock the flow drains (null/omitted = a cloud).'),
      to: flowEnd.optional().describe('flow only: the stock the flow fills (null/omitted = a cloud).'),
      view: viewRef.optional(),
      x: coord.optional().describe('Position in the diagram (pixels). Omit to let SysDynLab place the variable next to related ones.'),
      y: coord.optional(),
      shape: z.enum(['none', 'circle', 'box', 'diamond']).optional().describe('aux only: outline drawn around the name.'),
    })
    .describe('Adds a variable and draws it in the diagram. A flow is drawn as a pipe between `from` and `to` and is added to (subtracted from) the stocks\' net rate.'),
  updateVariable: z
    .strictObject({
      op: z.literal('updateVariable'),
      name: varName.describe('Variable to change.'),
      kind: kind.describe(`New kind: aux <-> stock <-> lookup <-> data (flows keep their kind). ${KIND_HELP}`).optional(),
      ...nullableFields(variableFields),
    })
    .describe('Changes fields of a variable. null removes an optional field (e.g. "units": null).'),
  renameVariable: z
    .strictObject({ op: z.literal('renameVariable'), name: varName, newName: varName })
    .describe('Renames a variable and every reference to it in equations, scenarios and graphs.'),
  deleteVariable: z
    .strictObject({ op: z.literal('deleteVariable'), name: varName })
    .describe('Deletes a variable and its diagram elements (a deleted flow leaves the stocks\' equations; equations that use it must be fixed).'),
  connectFlow: z
    .strictObject({
      op: z.literal('connectFlow'),
      name: varName.describe('The flow.'),
      from: flowEnd.optional(),
      to: flowEnd.optional(),
    })
    .describe('Reconnects the ends of a flow\'s pipe (only the given ends change). Stock equations are updated.'),
  addLink: z
    .strictObject({
      op: z.literal('addLink'),
      from: varName.describe('Cause (source) variable.'),
      to: varName.describe('Effect (target) variable.'),
      polarity: z.enum(['+', '-', '?', '']).optional(),
      delay: z.boolean().optional().describe('Draw a delay mark on the arrow.'),
      view: viewRef.optional(),
    })
    .describe('Draws an information arrow (causal link). Arrows for the variables an equation uses are drawn automatically; use this to set a polarity.'),
  deleteLink: z
    .strictObject({ op: z.literal('deleteLink'), from: varName, to: varName })
    .describe('Removes the arrows from one variable to another (in all views).'),
  moveVariable: z
    .strictObject({ op: z.literal('moveVariable'), name: varName, x: coord, y: coord, view: viewRef.optional() })
    .describe('Moves the diagram element of a variable (in the given view; default: the view the user is looking at, else its first view).'),
  moveElement: z
    .strictObject({ op: z.literal('moveElement'), elementId: z.string().min(1).max(200), x: coord, y: coord })
    .describe('Moves any diagram element (comment, graph, cloud, ...) by id.'),
  deleteElement: z
    .strictObject({ op: z.literal('deleteElement'), elementId: z.string().min(1).max(200) })
    .describe('Deletes a diagram element by id (comments, graphs, aliases, ...; a variable goes with its last element).'),
  addComment: z
    .strictObject({
      op: z.literal('addComment'),
      text: z.string().min(1).max(MAX_TEXT),
      shape: z.enum(['none', 'box', 'loop-cw', 'loop-ccw']).optional().describe('loop-cw/loop-ccw: loop marker, text "R" or "B".'),
      view: viewRef.optional(),
      x: coord.optional(),
      y: coord.optional(),
    })
    .describe('Adds a text (comment, box or loop marker) to the diagram.'),
  addGraph: z
    .strictObject({
      op: z.literal('addGraph'),
      series: z.array(varName).min(1).max(20).describe('Variables to plot, e.g. ["Population", "births"].'),
      title: z.string().max(200).optional(),
      display: z.enum(['graph', 'table']).optional(),
      xAxis: varName.optional().describe('Variable on the horizontal axis (phase plot). Default: time.'),
      view: viewRef.optional(),
      x: coord.optional(),
      y: coord.optional(),
      w: z.number().min(80).max(4000).optional(),
      h: z.number().min(60).max(4000).optional(),
    })
    .describe('Places a live graph or table of simulation results in the diagram.'),
  addView: z.strictObject({ op: z.literal('addView'), name: z.string().trim().min(1).max(200) }).describe('Adds a view (diagram sheet).'),
  renameView: z.strictObject({ op: z.literal('renameView'), view: viewRef, newName: z.string().trim().min(1).max(200) }),
  deleteView: z.strictObject({ op: z.literal('deleteView'), view: viewRef }).describe('Deletes a view and the variables only drawn there.'),
  setSettings: z
    .strictObject({
      op: z.literal('setSettings'),
      initialTime: z.number().optional(),
      finalTime: z.number().optional(),
      timeStep: z.number().positive().optional(),
      saveStep: z.number().positive().optional(),
      timeUnits: z.string().trim().min(1).max(100).optional(),
      method: z.enum(['euler', 'rk2', 'rk4']).optional(),
    })
    .describe('Changes the simulation settings (time horizon, step, units of time, integration method).'),
  setInfo: z.strictObject({ op: z.literal('setInfo'), description: z.string().max(MAX_TEXT) }).describe('Sets the model description.'),
  addDimension: z
    .strictObject({
      op: z.literal('addDimension'),
      name: varName,
      elements: z.array(z.string().trim().min(1).max(200)).min(1).max(10_000),
      mappings: z.array(z.strictObject({ to: varName, elements: z.array(z.string()).optional() })).optional(),
      equivalentTo: varName.optional(),
      doc: doc.optional(),
    })
    .describe('Adds a subscript range, e.g. region: north, south.'),
  updateDimension: z
    .strictObject({
      op: z.literal('updateDimension'),
      name: varName,
      newName: varName.optional(),
      elements: z.array(z.string().trim().min(1).max(200)).min(1).max(10_000).optional(),
      mappings: z.array(z.strictObject({ to: varName, elements: z.array(z.string()).optional() })).nullable().optional(),
      equivalentTo: varName.nullable().optional(),
      doc: doc.nullable().optional(),
    })
    .describe('Changes a subscript range (renaming updates all references).'),
  deleteDimension: z.strictObject({ op: z.literal('deleteDimension'), name: varName }),
  setScenario: z
    .strictObject({
      op: z.literal('setScenario'),
      name: z.string().trim().min(1).max(200),
      overrides: z.record(z.string(), z.number()).describe('Constant name -> value.'),
      color: z.string().max(50).optional(),
      settings: z
        .strictObject({
          initialTime: z.number().optional(),
          finalTime: z.number().optional(),
          timeStep: z.number().positive().optional(),
          saveStep: z.number().positive().optional(),
        })
        .optional(),
    })
    .describe('Creates or replaces a named scenario (a set of constant values shared with collaborators).'),
  deleteScenario: z.strictObject({ op: z.literal('deleteScenario'), name: z.string().trim().min(1).max(200) }),
} as const;

export type OpName = keyof typeof opSchemas;
export const OP_NAMES = Object.keys(opSchemas) as OpName[];

export const editOpSchema = z.discriminatedUnion(
  'op',
  Object.values(opSchemas) as unknown as [(typeof opSchemas)[OpName], ...(typeof opSchemas)[OpName][]],
);

/** A validated operation. */
export type EditOp = z.output<typeof editOpSchema>;
/** An operation as written by callers. */
export type EditOpInput = z.input<typeof editOpSchema>;
export type OpOf<N extends OpName> = z.output<(typeof opSchemas)[N]>;

export type LinkMode = 'sync' | 'add' | 'none';

export const editOptionsSchema = z.strictObject({
  links: z
    .enum(['sync', 'add', 'none'])
    .optional()
    .describe(
      'Arrows of variables whose equations changed: sync (default) draws missing arrows and removes arrows the equation no longer uses; add only draws missing ones; none leaves the diagram alone.',
    ),
});

export type EditOptions = z.output<typeof editOptionsSchema>;

/**
 * Writes tuples the way every model server understands. Zod gives a tuple as
 * `prefixItems` plus `"items": false`, and some servers fail on the whole request when a
 * tool has a boolean schema (llama.cpp's grammar of the tool calls: the AI-Router
 * answers "upstream_error"). A tuple whose members are alike becomes a plain array of
 * that length; any other only loses `"items": false` (the ops are validated anyway).
 */
function plainTuples(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(plainTuples);
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) out[k] = plainTuples(v);
  const prefix = out.prefixItems;
  if (Array.isArray(prefix)) {
    if (out.items === false) delete out.items;
    const first = JSON.stringify(prefix[0]);
    if (prefix.length && prefix.every((p) => JSON.stringify(p) === first)) {
      delete out.prefixItems;
      out.items = prefix[0];
      out.minItems ??= prefix.length;
      out.maxItems ??= prefix.length;
    }
  }
  return out;
}

/** JSON Schema of one operation (for MCP tool definitions and the docs). */
export function editOpJsonSchema(): Record<string, unknown> {
  const schema = plainTuples(z.toJSONSchema(editOpSchema, { io: 'input', unrepresentable: 'any' })) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}
