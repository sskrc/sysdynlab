import { analyze, listFunctions, type Diagnostic } from '@sysdynlab/engine';
import { describeModel, diagnose, editOpSchema, editOptionsSchema } from '@sysdynlab/edit';
import { writeMdl } from '@sysdynlab/mdl';
import { canonicalName, createEmptyModel } from '@sysdynlab/model';
import { z } from 'zod';
import type { UserRow } from '../auth/users';
import type { AppContext } from '../context';
import type { Role } from '../db/schema';
import { HttpError } from '../lib/errors';
import { ROLE_RANK, requireRole } from '../projects/access';
import { currentModel, editProject, modelFromMdl, simulateProject } from '../projects/model';
import { createProjectWithModel } from '../projects/routes';
import { createSnapshot, listSnapshots, restoreSnapshot } from '../projects/snapshots';
import { openEditors } from '../projects/openEditors';
import { getProjectSummary, listProjectSummaries, type ProjectSummary } from '../projects/summaries';
import {
  DEFAULT_RUN_TIMEOUT_S,
  addCells,
  changeCell,
  listProjectNotebooks,
  notebookOfCell,
  readProjectNotebook,
  runCells,
  type RunCellsResponse,
} from '../notebooks/service';
import { McpServer, ToolContent, ToolError } from './protocol';

export interface CallContext {
  app: AppContext;
  user: UserRow;
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const projectRef = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .optional()
  .describe('The project: its id, its exact name, or its URL. Default: the project the user has open in SysDynLab (see get_current_context).');

const notebookRef = z.string().min(1).max(200).optional().describe('Notebook id or name. Default: the notebook the user has open in the editor.');

const NO_OPEN_PROJECT =
  'The user has no project open in SysDynLab right now (in a browser signed in with this account), so it is not clear which project is meant. Ask the user, or give `project` (list_projects shows them).';

function projectUrl(c: CallContext, id: string): string {
  return `${c.app.config.publicUrl}/p/${id}`;
}

/** Finds a project of the user by id, URL or exact name; by default the one open in the user's editor. */
async function resolveProject(c: CallContext, ref: string | undefined, min: Role = 'viewer'): Promise<ProjectSummary> {
  const { db } = c.app;
  if (ref === undefined) {
    const open = c.app.collab.openWindows(c.user.id)[0];
    if (!open) throw new ToolError(NO_OPEN_PROJECT);
    ref = open.projectId;
  }
  const id = ref.match(UUID_RE)?.[0];
  if (id) {
    await requireRole(db, id.toLowerCase(), c.user.id, min);
    return getProjectSummary(db, c.user.id, id.toLowerCase());
  }
  const name = ref.trim().toLowerCase();
  const matches = (await listProjectSummaries(db, c.user.id)).filter((p) => p.name.trim().toLowerCase() === name);
  if (!matches.length) throw new ToolError(`There is no project named "${ref}". list_projects shows the projects.`);
  if (matches.length > 1) throw new ToolError(`Several projects are named "${ref}" (${matches.map((p) => p.id).join(', ')}); give the id.`);
  const p = matches[0]!;
  if (ROLE_RANK[p.role] < ROLE_RANK[min]) throw new ToolError(`You are a ${p.role} of "${p.name}" and cannot change it.`);
  return p;
}

/**
 * The notebook to use when none is given: the one that has `cellId`, else the
 * one the user has open in the project.
 */
async function resolveNotebook(c: CallContext, projectId: string, ref: string | undefined, cellId?: string): Promise<string> {
  if (ref !== undefined) return ref;
  if (cellId) {
    const id = await notebookOfCell(c.app, projectId, cellId);
    if (!id) throw new ToolError(`There is no cell ${cellId} in this project's notebooks.`);
    return id;
  }
  const open = c.app.collab.openWindows(c.user.id, projectId).find((w) => w.notebook)?.notebook;
  if (open) return open;
  const names = (await listProjectNotebooks(c.app, projectId)).map((n) => `"${n.name}"`);
  throw new ToolError(`The user has no notebook of this project open, so give \`notebook\`. Notebooks: ${names.join(', ') || 'none'}.`);
}

/** Rounds to 6 significant digits (keeps tool results short). */
function round(v: number): number | null {
  if (!Number.isFinite(v)) return null;
  return v === 0 ? 0 : Number(v.toPrecision(6));
}

function sample<T>(values: ArrayLike<T>, points: number): T[] {
  const n = values.length;
  if (n <= points) return Array.from(values);
  const out: T[] = [];
  for (let i = 0; i < points; i++) out.push(values[Math.round((i * (n - 1)) / (points - 1))]!);
  return out;
}

/** Run results for the model: the text as JSON, plots as images it can look at. */
function runContent(res: RunCellsResponse, extra: Record<string, unknown> = {}): ToolContent {
  const cells = res.cells.map(({ images, ...c }) => ({ ...c, ...(images.length ? { images: images.length } : {}) }));
  const structured = { ...extra, ...res, cells };
  const images = res.cells.flatMap((c) => c.images.map((i) => ({ type: 'image' as const, data: i.data, mimeType: i.mimeType })));
  return new ToolContent([{ type: 'text', text: JSON.stringify(structured) }, ...images], structured);
}

const runTimeout = z
  .number()
  .int()
  .min(5)
  .max(600)
  .optional()
  .describe(`Seconds to wait for the outputs (default ${DEFAULT_RUN_TIMEOUT_S}). The first run starts Python in the browser, which can take a while.`);

function diagnosticsText(diags: Diagnostic[]): string {
  return diags
    .filter((d) => d.severity === 'error')
    .slice(0, 20)
    .map((d) => `- ${d.varName ? `${d.varName}: ` : ''}${d.message}`)
    .join('\n');
}

export function createMcpServer(app: AppContext, version: string, instructions: string): McpServer<CallContext> {
  const server = new McpServer<CallContext>({ name: 'sysdynlab', title: 'SysDynLab', version, instructions }, (e) => {
    if (e instanceof HttpError) {
      const diags = (e.extra?.diagnostics as Diagnostic[] | undefined) ?? [];
      return diags.length ? `${e.message}:\n${diagnosticsText(diags)}` : e.message;
    }
    return null;
  });

  server.tool({
    name: 'list_projects',
    title: 'List projects',
    description:
      'Lists the SysDynLab projects (models) you can open, most recently changed first, with your role and the URL of the editor. `open`: the user has the project open in SysDynLab now; `current`: the one they used last (the default project of the other tools).',
    input: z.strictObject({}),
    annotations: { readOnlyHint: true },
    async run(_, c) {
      const list = await listProjectSummaries(c.app.db, c.user.id);
      const windows = c.app.collab.openWindows(c.user.id);
      const open = new Set(windows.map((w) => w.projectId));
      return {
        projects: list.map((p) => ({
          id: p.id,
          name: p.name,
          ...(p.description ? { description: p.description } : {}),
          role: p.role,
          owner: p.owner.name || p.owner.email,
          updatedAt: p.updatedAt,
          url: projectUrl(c, p.id),
          ...(open.has(p.id) ? { open: true } : {}),
          ...(windows[0]?.projectId === p.id ? { current: true } : {}),
        })),
      };
    },
  });

  server.tool({
    name: 'get_current_context',
    title: 'What the user has open',
    description:
      'Tells which project the user has open in SysDynLab and what they are looking at: the view (diagram sheet) or notebook shown, the selected variables and the variable whose equation they are editing; `others` are further open editor windows. Call this first when the user does not name a project, or speaks of "this model", "this sheet", "this notebook" or "the selected variable". The other tools use this project and notebook when none is given, and edit_model draws new variables in this view.',
    input: z.strictObject({}),
    annotations: { readOnlyHint: true },
    async run(_, c) {
      const [current, ...others] = await openEditors(c.app, c.user.id);
      if (!current) return { current: null, message: NO_OPEN_PROJECT };
      return { current, ...(others.length ? { others } : {}) };
    },
  });

  server.tool({
    name: 'create_project',
    title: 'Create project',
    description:
      'Creates a new project with an empty model (or from the text of a Vensim .mdl file). Build the model afterwards with edit_model. Only when the user asks for a new project: to work on the model they have open, use the other tools without `project` (see get_current_context).',
    input: z.strictObject({
      name: z.string().trim().min(1).max(200),
      description: z.string().max(5000).optional(),
      mdl: z.string().max(20 * 1024 * 1024).optional().describe('Contents of a Vensim .mdl file to import.'),
    }),
    write: true,
    async run(args, c) {
      const model = args.mdl !== undefined ? modelFromMdl(args.mdl).model : createEmptyModel();
      const project = await createProjectWithModel(c.app, c.user.id, args.name, args.description ?? '', model);
      return { project: { id: project.id, name: project.name, url: projectUrl(c, project.id) } };
    },
  });

  server.tool({
    name: 'get_model',
    title: 'Read model',
    description:
      'Reads a model: settings, subscript ranges, all variables with kind, equation, initial value, units and documentation (flows with the stocks they connect), scenarios, and the problems found (diagnosis). detail "full" returns the complete JSON including the diagram layout (positions, arrows). `editor`: what the user looks at in this project (view, notebook, selected variables), if they have it open.',
    input: z.strictObject({
      project: projectRef,
      detail: z.enum(['summary', 'full']).optional().describe('Default: summary.'),
    }),
    annotations: { readOnlyHint: true },
    async run(args, c) {
      const p = await resolveProject(c, args.project);
      const model = await currentModel(c.app, p.id);
      const project = { id: p.id, name: p.name, role: p.role, url: projectUrl(c, p.id) };
      // what the user looks at in this project
      const [open] = await openEditors(c.app, c.user.id, p.id);
      const editor = open && { shows: open.shows, view: open.view?.name ?? null, notebook: open.notebook?.name ?? null, selected: open.selected, ...(open.editing ? { editing: open.editing } : {}) };
      if (args.detail === 'full') return { project, ...(editor ? { editor } : {}), model };
      return { project, ...(editor ? { editor } : {}), ...describeModel(model), diagnosis: diagnose(model, { sketch: true }) };
    },
  });

  server.tool({
    name: 'edit_model',
    title: 'Edit model',
    description:
      'Changes a model with a list of operations (add/update/rename/delete variables, flows between stocks, causal links, settings, views, subscripts, scenarios, comments, graphs). All operations are applied together or, if one is invalid, none (the error names the operation). Returns what each operation did and the diagnosis of the resulting model; fix reported errors with further edits. The diagram is laid out and the arrows are drawn automatically; new variables without `view` go into the view (sheet) the user is looking at. Collaborators see the change live.',
    input: z.strictObject({
      project: projectRef,
      ops: z.array(z.unknown()).min(1).max(2000),
      dryRun: z.boolean().optional(),
      links: editOptionsSchema.shape.links,
    }),
    schema: z.strictObject({
      project: projectRef,
      ops: z.array(editOpSchema).min(1).max(2000).describe('Operations, applied in order.'),
      dryRun: z.boolean().optional().describe('Only check the operations and report the diagnosis; change nothing.'),
      links: editOptionsSchema.shape.links,
    }),
    write: true,
    annotations: { destructiveHint: true },
    async run(args, c) {
      const p = await resolveProject(c, args.project, args.dryRun ? 'viewer' : 'editor');
      const res = await editProject(c.app, c.user, p.id, { ops: args.ops, dryRun: args.dryRun, links: args.links }, 'mcp');
      return { ...res, url: projectUrl(c, p.id) };
    },
  });

  server.tool({
    name: 'simulate',
    title: 'Simulate',
    description:
      'Runs a simulation of the current model and returns the time series of the requested variables (default: the stocks), sampled at `points` times, with initial/final/min/max of each. overrides set constants for this run only (the model is not changed).',
    input: z.strictObject({
      project: projectRef,
      variables: z.array(z.string().min(1).max(300)).max(50).optional().describe('Variables to return (default: the stocks, at most 12).'),
      overrides: z.record(z.string(), z.number()).optional().describe('Constant name -> value for this run.'),
      settings: z
        .strictObject({
          initialTime: z.number().optional(),
          finalTime: z.number().optional(),
          timeStep: z.number().positive().optional(),
          saveStep: z.number().positive().optional(),
          method: z.enum(['euler', 'rk2', 'rk4']).optional(),
        })
        .optional(),
      points: z.number().int().min(2).max(1000).optional().describe('Number of time points returned per series (default 21).'),
    }),
    annotations: { readOnlyHint: true },
    async run(args, c) {
      const p = await resolveProject(c, args.project);
      let variables = args.variables;
      let note: string | undefined;
      if (!variables?.length) {
        const model = await currentModel(c.app, p.id);
        const stocks = Object.values(model.variables).filter((v) => v.kind === 'stock');
        const pool = stocks.length ? stocks : Object.values(model.variables).filter((v) => v.kind === 'aux' || v.kind === 'flow');
        variables = pool.map((v) => v.name).slice(0, 12);
        if (pool.length > 12) note = `Showing 12 of ${pool.length} ${stocks.length ? 'stocks' : 'variables'}; ask for others with "variables".`;
      }
      const res = await simulateProject(c.app, p.id, { overrides: args.overrides, settings: args.settings, variables });
      const points = args.points ?? 21;
      const series: Record<string, (number | null)[]> = {};
      const summary: Record<string, { initial: number | null; final: number | null; min: number | null; max: number | null }> = {};
      for (const [k, values] of Object.entries(res.series)) {
        series[k] = sample(values, points).map(round);
        let min = Infinity;
        let max = -Infinity;
        for (const v of values) {
          if (!Number.isFinite(v)) continue;
          if (v < min) min = v;
          if (v > max) max = v;
        }
        summary[k] = {
          initial: round(values[0] ?? NaN),
          final: round(values.at(-1) ?? NaN),
          min: round(min),
          max: round(max),
        };
      }
      return {
        time: sample(res.time, points).map(round),
        series,
        summary,
        ...(res.error ? { error: res.error } : {}),
        ...(res.unknownOverrides ? { unknownOverrides: res.unknownOverrides } : {}),
        ...(note ? { note } : {}),
      };
    },
  });

  server.tool({
    name: 'analyze_loops',
    title: 'Feedback loops',
    description: 'Lists the feedback loops of a model (variables in causal order, polarity: + reinforcing, - balancing, ? unknown), optionally only those through one variable.',
    input: z.strictObject({
      project: projectRef,
      through: z.string().min(1).max(200).optional().describe('Only loops through this variable.'),
      max: z.number().int().min(1).max(500).optional().describe('At most this many loops (default 50).'),
    }),
    annotations: { readOnlyHint: true },
    async run(args, c) {
      const p = await resolveProject(c, args.project);
      const a = analyze(await currentModel(c.app, p.id));
      let through: string | undefined;
      if (args.through) {
        through = a.idOf(canonicalName(args.through));
        if (!through) throw new ToolError(`Unknown variable "${args.through}"`);
      }
      const loops = a.loops({ maxLoops: args.max ?? 50, through });
      return {
        loops: loops.map((l) => ({ polarity: l.polarity, length: l.length, variables: l.names })),
        ...(a.lastLoopsTruncated ? { truncated: true } : {}),
      };
    },
  });

  server.tool({
    name: 'export_mdl',
    title: 'Export as Vensim .mdl',
    description: 'Returns the model as the text of a Vensim .mdl file (equations and sketch), e.g. for PySD or Vensim.',
    input: z.strictObject({ project: projectRef }),
    annotations: { readOnlyHint: true },
    async run(args, c) {
      const p = await resolveProject(c, args.project);
      return writeMdl(await currentModel(c.app, p.id));
    },
  });

  server.tool({
    name: 'list_functions',
    title: 'List functions',
    description: 'Lists the functions that can be used in equations, with signature and description.',
    input: z.strictObject({
      category: z.enum(['math', 'logic', 'time', 'stock', 'delay', 'lookup', 'random', 'array', 'other']).optional(),
    }),
    annotations: { readOnlyHint: true },
    async run(args) {
      return {
        functions: listFunctions()
          .filter((f) => !args.category || f.category === args.category)
          .map((f) => ({ name: f.name, signature: f.signature, category: f.category, description: f.description.en })),
      };
    },
  });

  /* ------------------------------------------------------------ snapshots */

  server.tool({
    name: 'list_snapshots',
    title: 'List snapshots',
    description: 'Lists the saved versions (snapshots) of a project, newest first. Automatic snapshots are taken before edits through this server.',
    input: z.strictObject({ project: projectRef }),
    annotations: { readOnlyHint: true },
    async run(args, c) {
      const p = await resolveProject(c, args.project);
      return { snapshots: await listSnapshots(c.app, p.id) };
    },
  });

  server.tool({
    name: 'create_snapshot',
    title: 'Save snapshot',
    description: 'Saves the current state of a model as a named version that can be restored later.',
    input: z.strictObject({ project: projectRef, label: z.string().trim().min(1).max(200) }),
    write: true,
    async run(args, c) {
      const p = await resolveProject(c, args.project, 'editor');
      return { snapshot: await createSnapshot(c.app, p.id, c.user.id, args.label) };
    },
  });

  server.tool({
    name: 'restore_snapshot',
    title: 'Restore snapshot',
    description: 'Replaces the model with a saved version (the current state is saved as a snapshot first, so this can be undone).',
    input: z.strictObject({ project: projectRef, snapshotId: z.string().uuid() }),
    write: true,
    annotations: { destructiveHint: true },
    async run(args, c) {
      const p = await resolveProject(c, args.project, 'editor');
      await restoreSnapshot(c.app, p.id, c.user.id, args.snapshotId);
      return { ok: true };
    },
  });

  /* ------------------------------------------------------------ notebooks */

  server.tool({
    name: 'list_notebooks',
    title: 'List notebooks',
    description: 'Lists the Python notebooks of a project. Their code runs in the browser of the user (Pyodide, with PySD, pandas, matplotlib and the `sysdynlab` module).',
    input: z.strictObject({ project: projectRef }),
    annotations: { readOnlyHint: true },
    async run(args, c) {
      const p = await resolveProject(c, args.project);
      return { notebooks: await listProjectNotebooks(c.app, p.id) };
    },
  });

  server.tool({
    name: 'read_notebook',
    title: 'Read notebook',
    description: 'Reads the cells of a notebook: source code or Markdown, and the text of the outputs of their last run.',
    input: z.strictObject({ project: projectRef, notebook: notebookRef }),
    annotations: { readOnlyHint: true },
    async run(args, c) {
      const p = await resolveProject(c, args.project);
      return readProjectNotebook(c.app, p.id, await resolveNotebook(c, p.id, args.notebook));
    },
  });

  server.tool({
    name: 'add_notebook_cells',
    title: 'Add notebook cells',
    description:
      'Adds Python code or Markdown cells to a notebook (default: the one the user has open; a new notebook only with create: true). With run: true the new code cells are run right away and their outputs (text and plots) are returned. In the code, `import sysdynlab as sdl` gives the open model: sdl.simulate({...}), sdl.results(), sdl.variables(), sdl.constants(), sdl.pysd_model(), sdl.add_run(df, "name"), sdl.edit([...ops]); numpy, pandas, matplotlib and scipy are available.',
    input: z.strictObject({
      project: projectRef,
      notebook: notebookRef,
      create: z
        .boolean()
        .optional()
        .describe('Create the notebook named `notebook` when there is none of that name. Only when the user asked for a new notebook.'),
      cells: z
        .array(z.strictObject({ type: z.enum(['code', 'markdown']).optional().describe('Default: code.'), source: z.string().max(200_000) }))
        .min(1)
        .max(100),
      after: z.string().max(100).optional().describe('Insert after this cell id (default: at the end).'),
      run: z.boolean().optional().describe('Run the new code cells (in the user\'s browser, where the project must be open).'),
      timeoutSeconds: runTimeout,
    }),
    write: true,
    async run(args, c) {
      const p = await resolveProject(c, args.project, 'editor');
      if (args.create && args.notebook === undefined) throw new ToolError('Give the name of the new notebook in `notebook`.');
      const notebook = await resolveNotebook(c, p.id, args.notebook, args.after);
      const added = await addCells(c.app, p.id, notebook, args.cells, args.after, args.create === true);
      const extra = { ...added, url: projectUrl(c, p.id) };
      if (!args.run) return extra;
      const code = added.cellIds.filter((_, i) => (args.cells[i]!.type ?? 'code') === 'code');
      if (!code.length) return extra;
      return runContent(await runCells(c.app, c.user.id, p.id, added.notebook, code, (args.timeoutSeconds ?? DEFAULT_RUN_TIMEOUT_S) * 1000), extra);
    },
  });

  server.tool({
    name: 'update_notebook_cell',
    title: 'Change notebook cell',
    description: 'Replaces the source of a notebook cell (or deletes the cell with delete: true).',
    input: z.strictObject({
      project: projectRef,
      notebook: notebookRef.describe('Notebook id or name. Default: the notebook that has the cell.'),
      cellId: z.string().min(1).max(100),
      source: z.string().max(200_000).optional(),
      delete: z.boolean().optional(),
    }),
    write: true,
    async run(args, c) {
      const p = await resolveProject(c, args.project, 'editor');
      if (args.source === undefined && !args.delete) throw new ToolError('Give source or delete: true');
      const notebook = await resolveNotebook(c, p.id, args.notebook, args.cellId);
      await changeCell(c.app, p.id, notebook, args.cellId, args.delete ? { delete: true } : { source: args.source! });
      return { ok: true };
    },
  });

  server.tool({
    name: 'run_notebook_cells',
    title: 'Run notebook cells',
    description:
      'Runs cells of a notebook (default: all code cells, in order; it stops at the first error) and returns their outputs: text, errors and plots as images. Python runs in the browser of the user, so the project must be open there in SysDynLab with the same account; the cells run as if the user pressed Run, and everybody sees the outputs.',
    input: z.strictObject({
      project: projectRef,
      notebook: notebookRef.describe('Notebook id or name. Default: the notebook that has `cellIds`, else the one the user has open.'),
      cellIds: z.array(z.string().min(1).max(100)).max(500).optional().describe('Cells to run (default: all code cells).'),
      timeoutSeconds: runTimeout,
    }),
    write: true,
    async run(args, c) {
      const p = await resolveProject(c, args.project, 'editor');
      const notebook = await resolveNotebook(c, p.id, args.notebook, args.cellIds?.[0]);
      return runContent(await runCells(c.app, c.user.id, p.id, notebook, args.cellIds, (args.timeoutSeconds ?? DEFAULT_RUN_TIMEOUT_S) * 1000));
    },
  });

  return server;
}
