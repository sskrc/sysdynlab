import { editOpJsonSchema } from './ops';

/**
 * The built-in AI assistant of the editor (an optional feature that uses an
 * AI-Router): the tools the language model may call and the compact text of
 * the open model it reads (see ./modelText.ts). The server sends both to the language model; the
 * editor in the browser runs the tools on the model the user has open, so
 * edits are ordinary undo steps of the user.
 */

/** A function tool in the OpenAI Chat Completions format. */
export interface AssistantTool {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export type AssistantToolName = 'get_variables' | 'edit_model' | 'simulate' | 'analyze_loops' | 'list_functions';

/** Tools that change the model (left out for viewers). */
export const ASSISTANT_WRITE_TOOLS: readonly AssistantToolName[] = ['edit_model'];

const FUNCTION_CATEGORIES = ['math', 'logic', 'time', 'stock', 'delay', 'lookup', 'random', 'array', 'other'];

function tool(name: AssistantToolName, description: string, properties: Record<string, unknown>, required: string[] = []): AssistantTool {
  return {
    type: 'function',
    function: { name, description, parameters: { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false } },
  };
}

let opSchema: Record<string, unknown> | null = null;

/** The tools offered to the language model; `canEdit` false leaves out the ones that change the model. */
export function assistantTools(opts: { canEdit: boolean }): AssistantTool[] {
  opSchema ??= editOpJsonSchema();
  const tools = [
    tool(
      'get_variables',
      'Reads variables of the open model in full: kind, equation, initial value, units, documentation, lookup table, subscripts, the stocks a flow connects. Use it when the model overview in the instructions shortens an equation or leaves variables out.',
      { names: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 50, description: 'Variable names.' } },
      ['names'],
    ),
    tool(
      'edit_model',
      'Changes the open model with a list of operations (add/update/rename/delete variables, flows between stocks, causal links, settings, views, subscripts, scenarios, comments, graphs). All operations are applied together or, if one is invalid, none (the error names the operation). The diagram is laid out and the arrows for the variables an equation uses are drawn automatically; new variables go into the view the user is looking at. Returns what each operation did and the problems of the resulting model; fix reported errors with further edits. The user can undo the change.',
      { ops: { type: 'array', items: opSchema, minItems: 1, maxItems: 200, description: 'Operations, applied in order.' } },
      ['ops'],
    ),
    tool(
      'simulate',
      'Simulates the open model and returns the time series of the requested variables (default: the stocks) at a few times, with initial/final/min/max values. overrides set constants for this run only (the model is not changed).',
      {
        variables: { type: 'array', items: { type: 'string' }, maxItems: 20, description: 'Variables to return (default: the stocks, at most 12).' },
        overrides: { type: 'object', additionalProperties: { type: 'number' }, description: 'Constant name -> value for this run.' },
        points: { type: 'integer', minimum: 2, maximum: 101, description: 'Time points per series (default 11).' },
      },
    ),
    tool(
      'analyze_loops',
      'Lists the feedback loops of the open model (variables in causal order; polarity + reinforcing, - balancing, ? unknown).',
      {
        through: { type: 'string', description: 'Only loops through this variable.' },
        max: { type: 'integer', minimum: 1, maximum: 100, description: 'At most this many loops (default 20).' },
      },
    ),
    tool(
      'list_functions',
      'Lists the functions that can be used in equations (Vensim syntax), with signature and description.',
      { category: { type: 'string', enum: FUNCTION_CATEGORIES } },
    ),
  ];
  return opts.canEdit ? tools : tools.filter((t) => !ASSISTANT_WRITE_TOOLS.includes(t.function.name as AssistantToolName));
}
