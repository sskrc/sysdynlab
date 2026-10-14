import { createEmptyModel, decodeModel, encodeModel, yDocToModel, type Model } from '@webvensim/model';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/sessions';
import type { AppContext } from '../context';
import { projectMembers, projects } from '../db/schema';
import { HttpError, badRequest } from '../lib/errors';
import { parseBody, parseUuid } from '../lib/validation';
import { requireRole } from './access';
import { getProjectSummary, listProjectSummaries } from './summaries';

const projectName = z.string().trim().min(1).max(200);
const projectDescription = z.string().max(5000);

const MODEL_COLLECTIONS = ['variables', 'dimensions', 'views', 'elements', 'connectors', 'scenarios', 'graphs'] as const;

/** Light structural validation; the model schema itself is enforced by the editor/engine. */
const modelSchema = z
  .looseObject({
    info: z.looseObject({}).optional(),
    settings: z.looseObject({}).optional(),
    ...Object.fromEntries(MODEL_COLLECTIONS.map((c) => [c, z.record(z.string(), z.looseObject({})).optional()])),
  })
  .transform((m) => m as unknown as Model);

const createBody = z.object({
  name: projectName,
  description: projectDescription.optional(),
  model: modelSchema.optional(),
});
const patchBody = z.object({ name: projectName.optional(), description: projectDescription.optional() });
const duplicateBody = z.object({ name: projectName.optional() });

const simulateBody = z.object({
  overrides: z.record(z.string(), z.number()).optional(),
  settings: z
    .object({
      initialTime: z.number(),
      finalTime: z.number(),
      timeStep: z.number().positive(),
      saveStep: z.number().positive(),
      timeUnits: z.string(),
      method: z.enum(['euler', 'rk2', 'rk4']),
    })
    .partial()
    .optional(),
});

const MAX_SIM_STEPS = 5_000_000;

export function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function safeFileName(name: string): string {
  return name.replace(/[/\\?%*:|"<>\x00-\x1f]/g, '_').trim().slice(0, 120) || 'model';
}

export function encodeModelOrThrow(model: Model): Uint8Array {
  try {
    return encodeModel(model);
  } catch (err) {
    throw badRequest('invalid_model', `Model could not be stored: ${(err as Error).message}`);
  }
}

export function registerProjectRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, collab } = ctx;

  async function currentModel(projectId: string): Promise<Model> {
    const live = collab.liveDocument(projectId);
    if (live) return yDocToModel(live);
    const state = await collab.readState(projectId);
    if (!state) throw new HttpError(404, 'project_not_found', 'Project not found');
    return decodeModel(state);
  }

  async function createProject(ownerId: string, name: string, description: string, state: Uint8Array) {
    return db.transaction(async (tx) => {
      const [p] = await tx.insert(projects).values({ name, description, ownerId, ydoc: state }).returning({ id: projects.id });
      await tx.insert(projectMembers).values({ projectId: p!.id, userId: ownerId, role: 'owner' });
      return p!.id;
    });
  }

  app.get('/api/projects', async (req) => {
    const user = requireUser(req);
    return { projects: await listProjectSummaries(db, user.id) };
  });

  app.post('/api/projects', async (req) => {
    const user = requireUser(req);
    const body = parseBody(createBody, req.body);
    const state = encodeModelOrThrow(body.model ?? createEmptyModel());
    const id = await createProject(user.id, body.name, body.description ?? '', state);
    return { project: await getProjectSummary(db, user.id, id) };
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'viewer');
    return { project: await getProjectSummary(db, user.id, id) };
  });

  app.patch<{ Params: { id: string } }>('/api/projects/:id', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'editor');
    const body = parseBody(patchBody, req.body);
    const patch: Partial<typeof projects.$inferInsert> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.description !== undefined) patch.description = body.description;
    if (Object.keys(patch).length) {
      patch.updatedAt = new Date();
      await db.update(projects).set(patch).where(eq(projects.id, id));
    }
    return { project: await getProjectSummary(db, user.id, id) };
  });

  app.delete<{ Params: { id: string } }>('/api/projects/:id', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'owner');
    collab.closeProject(id);
    await db.delete(projects).where(eq(projects.id, id));
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/duplicate', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'viewer');
    const body = parseBody(duplicateBody, req.body);
    const source = await getProjectSummary(db, user.id, id);
    const state = await collab.readState(id);
    if (!state) throw new HttpError(404, 'project_not_found', 'Project not found');
    const name = body.name ?? `${source.name} (copy)`.slice(0, 200);
    const newId = await createProject(user.id, name, source.description, state);
    return { project: await getProjectSummary(db, user.id, newId) };
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/model', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'viewer');
    return currentModel(id);
  });

  app.get<{ Params: { id: string }; Querystring: { format?: string } }>('/api/projects/:id/export', async (req, reply) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'viewer');
    const format = (req.query.format ?? 'json').toLowerCase();
    const summary = await getProjectSummary(db, user.id, id);
    const model = await currentModel(id);
    const base = safeFileName(summary.name);
    if (format === 'json') {
      reply.header('content-type', 'application/json; charset=utf-8');
      reply.header('content-disposition', contentDisposition(`${base}.json`));
      return reply.send(JSON.stringify(model, null, 2));
    }
    if (format === 'mdl') {
      const mdl = (await import('@webvensim/mdl').catch(() => null)) as Record<string, unknown> | null;
      const writeMdl = mdl?.writeMdl as ((m: Model, opts?: unknown) => unknown) | undefined;
      if (typeof writeMdl !== 'function') throw new HttpError(501, 'not_implemented', 'MDL export is not available');
      const out = writeMdl(model);
      const text =
        typeof out === 'string'
          ? out
          : ((out as { text?: string; mdl?: string; content?: string })?.text ??
            (out as { mdl?: string })?.mdl ??
            (out as { content?: string })?.content);
      if (typeof text !== 'string') throw new HttpError(500, 'export_failed', 'MDL export returned no text');
      reply.header('content-type', 'text/plain; charset=utf-8');
      reply.header('content-disposition', contentDisposition(`${base}.mdl`));
      return reply.send(text);
    }
    throw badRequest('invalid_format', 'format must be "json" or "mdl"');
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/simulate', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'viewer');
    const body = parseBody(simulateBody, req.body);
    const engine = (await import('@webvensim/engine').catch(() => null)) as Record<string, unknown> | null;
    const compile = engine?.compile as ((m: Model, opts?: unknown) => EngineCompileResult) | undefined;
    if (typeof compile !== 'function') throw new HttpError(501, 'not_implemented', 'Simulation engine is not available');

    const model = await currentModel(id);
    const settings = { ...model.settings, ...body.settings };
    const steps = (settings.finalTime - settings.initialTime) / settings.timeStep;
    if (!Number.isFinite(steps) || steps < 0) throw badRequest('invalid_settings', 'Invalid simulation time settings');
    if (steps > MAX_SIM_STEPS) throw badRequest('too_many_steps', `Simulation would take more than ${MAX_SIM_STEPS} steps`);

    const compiled = compile(model);
    const diagnostics = compiled.diagnostics ?? [];
    if (!compiled.program) {
      throw new HttpError(422, 'model_invalid', 'The model has errors and cannot be simulated', { diagnostics });
    }
    const result = compiled.program.run({ overrides: body.overrides, settings: body.settings });
    const series: Record<string, number[]> = {};
    for (const [k, v] of Object.entries(result.series)) series[k] = Array.from(v);
    return { time: Array.from(result.time), series, diagnostics, ...(result.error ? { error: result.error } : {}) };
  });
}

interface EngineCompileResult {
  diagnostics: unknown[];
  program: {
    run(opts?: unknown): {
      time: ArrayLike<number>;
      series: Record<string, ArrayLike<number>>;
      error?: unknown;
    };
  } | null;
}
