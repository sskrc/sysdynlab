import { compile, normalizeKey } from '@sysdynlab/engine';
import { applyModelPatch, applyOps, diagnose, EditError, parseOps, type Diagnosis, type LinkMode, type OpResult } from '@sysdynlab/edit';
import { parseMdl } from '@sysdynlab/mdl';
import { canonicalName, decodeModel, replaceDocContent, yDocToModel, type Model, type SimSettings } from '@sysdynlab/model';
import type { UserRow } from '../auth/users';
import type { AppContext } from '../context';
import { HttpError, badRequest } from '../lib/errors';
import { createSnapshot } from './snapshots';

/**
 * The model of a project as scripts and AI assistants use it: read, edit with
 * operations (@sysdynlab/edit), replace, simulate. Shared by the REST routes
 * (./routes.ts) and the MCP server (../mcp).
 */

type ModelCtx = Pick<AppContext, 'db' | 'collab'>;

/** Origin of changes made through the API (distinguishable from client edits). */
export const API_ORIGIN = { source: 'api' };

const displayName = (u: Pick<UserRow, 'name' | 'email'>) => u.name || u.email || 'someone';

/** How a change reached the server: REST API or an AI assistant over MCP. */
export type ApiVia = 'api' | 'mcp';

/** The current model: the live document when somebody has the project open, else the stored one. */
export async function currentModel(ctx: ModelCtx, projectId: string): Promise<Model> {
  const live = ctx.collab.liveDocument(projectId);
  if (live) return yDocToModel(live);
  const state = await ctx.collab.readState(projectId);
  if (!state) throw new HttpError(404, 'project_not_found', 'Project not found');
  return decodeModel(state);
}

/* ------------------------------------------------------------------ edit */

export interface EditRequest {
  ops: unknown;
  dryRun?: boolean;
  links?: LinkMode;
}

export interface EditResponse {
  changed: boolean;
  dryRun: boolean;
  results: OpResult[];
  warnings: string[];
  /** problems of the model after the edit (equations, units) */
  diagnosis: Diagnosis;
}

/** Throttles the automatic safety snapshots: one per project every 10 minutes of API edits. */
const AUTO_SNAPSHOT_MS = 10 * 60 * 1000;
const lastAutoSnapshot = new Map<string, number>();

async function autoSnapshot(ctx: ModelCtx, projectId: string, user: UserRow, via: ApiVia) {
  const now = Date.now();
  if (now - (lastAutoSnapshot.get(projectId) ?? 0) < AUTO_SNAPSHOT_MS) return;
  lastAutoSnapshot.set(projectId, now);
  if (lastAutoSnapshot.size > 5000) {
    for (const [k, t] of lastAutoSnapshot) if (now - t > AUTO_SNAPSHOT_MS) lastAutoSnapshot.delete(k);
  }
  const who = displayName(user);
  await createSnapshot(ctx, projectId, user.id, `Before ${via === 'mcp' ? 'AI assistant' : 'API'} edits by ${who}`);
}

function editError(e: unknown): never {
  if (e instanceof EditError) {
    throw new HttpError(400, 'invalid_op', e.message, e.index !== null ? { opIndex: e.index } : undefined);
  }
  throw e;
}

/**
 * Applies editing operations to a project's model. All operations are applied
 * in one transaction (collaborators see the change at once, as one update) or
 * none is. A snapshot of the previous state is kept (see autoSnapshot).
 * Operations that name no view use the one the user is looking at in the editor.
 */
export async function editProject(ctx: ModelCtx, user: UserRow, projectId: string, req: EditRequest, via: ApiVia): Promise<EditResponse> {
  const options = { links: req.links, defaultView: ctx.collab.openWindows(user.id, projectId)[0]?.view ?? undefined };
  if (req.dryRun) {
    let res;
    try {
      res = applyOps(await currentModel(ctx, projectId), req.ops, options);
    } catch (e) {
      editError(e);
    }
    return { changed: res.changed, dryRun: true, results: res.results, warnings: res.warnings, diagnosis: diagnose(res.model) };
  }
  try {
    parseOps(req.ops);
  } catch (e) {
    editError(e);
  }
  await autoSnapshot(ctx, projectId, user, via);
  let res: ReturnType<typeof applyOps> | undefined;
  try {
    await ctx.collab.mutate(projectId, (doc) => {
      // computed from the document itself, so that nothing changes between reading and writing
      res = applyOps(yDocToModel(doc), req.ops, options);
      if (res.changed) doc.transact(() => applyModelPatch(doc, res!.patch), API_ORIGIN);
    });
  } catch (e) {
    editError(e);
  }
  if (res!.changed) {
    ctx.collab.notify(projectId, { type: 'model-edited', by: { id: user.id, name: displayName(user) }, via, count: res!.results.length });
  }
  return { changed: res!.changed, dryRun: false, results: res!.results, warnings: res!.warnings, diagnosis: diagnose(res!.model) };
}

/* --------------------------------------------------------------- replace */

/** A model from Vensim .mdl text. */
export function modelFromMdl(text: string): { model: Model; warnings: string[] } {
  if (!text.trim()) throw badRequest('invalid_model', 'The .mdl text is empty');
  try {
    const res = parseMdl(text);
    return { model: res.model, warnings: res.warnings.map((w) => (w.line ? `line ${w.line}: ${w.message}` : w.message)) };
  } catch (err) {
    throw badRequest('invalid_model', `The .mdl text could not be read: ${(err as Error).message}`);
  }
}

/** Replaces the whole model (collaborators receive it as a normal update); the previous state is kept as a snapshot. */
export async function replaceProjectModel(ctx: ModelCtx, user: UserRow, projectId: string, model: Model, via: ApiVia): Promise<Diagnosis> {
  await createSnapshot(ctx, projectId, user.id, `Before the model was replaced via ${via === 'mcp' ? 'AI assistant' : 'API'} by ${displayName(user)}`);
  await ctx.collab.mutate(projectId, (doc) => replaceDocContent(doc, model, API_ORIGIN));
  ctx.collab.notify(projectId, { type: 'model-edited', by: { id: user.id, name: displayName(user) }, via, count: 1 });
  return diagnose(model);
}

/* -------------------------------------------------------------- simulate */

export interface SimulateRequest {
  overrides?: Record<string, number>;
  settings?: Partial<SimSettings>;
  /** only these variables (bare names of subscripted variables include all elements) */
  variables?: string[];
}

export interface SimulateResponse {
  time: number[];
  series: Record<string, number[]>;
  diagnostics: unknown[];
  error?: unknown;
  unknownOverrides?: string[];
}

const MAX_SIM_STEPS = 5_000_000;

export async function simulateProject(ctx: ModelCtx, projectId: string, req: SimulateRequest): Promise<SimulateResponse> {
  const model = await currentModel(ctx, projectId);
  const settings = { ...model.settings, ...req.settings };
  const steps = (settings.finalTime - settings.initialTime) / settings.timeStep;
  if (!Number.isFinite(steps) || steps < 0) throw badRequest('invalid_settings', 'Invalid simulation time settings');
  if (steps > MAX_SIM_STEPS) throw badRequest('too_many_steps', `Simulation would take more than ${MAX_SIM_STEPS} steps`);

  const compiled = compile(model);
  const diagnostics = compiled.diagnostics ?? [];
  if (!compiled.program) {
    throw new HttpError(422, 'model_invalid', 'The model has errors and cannot be simulated', { diagnostics });
  }
  const result = compiled.program.run({ overrides: req.overrides, settings: req.settings });
  let keys = Object.keys(result.series);
  if (req.variables?.length) {
    const wanted = new Set(req.variables.map((v) => normalizeKey(v)));
    const bases = new Set(req.variables.map((v) => canonicalName(v)));
    keys = keys.filter((k) => wanted.has(normalizeKey(k)) || bases.has(canonicalName(k.replace(/\[.*$/, ''))));
    const missing = req.variables.filter(
      (v) => !keys.some((k) => normalizeKey(k) === normalizeKey(v) || canonicalName(k.replace(/\[.*$/, '')) === canonicalName(v)),
    );
    if (missing.length) throw badRequest('unknown_variable', `Unknown variable(s): ${missing.join(', ')}`);
  }
  const series: Record<string, number[]> = {};
  for (const k of keys) series[k] = Array.from(result.series[k]!);
  return {
    time: Array.from(result.time),
    series,
    diagnostics,
    ...(result.error ? { error: result.error } : {}),
    ...(result.unknownOverrides?.length ? { unknownOverrides: result.unknownOverrides } : {}),
  };
}
