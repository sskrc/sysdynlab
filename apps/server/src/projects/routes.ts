import { describeModel, diagnose } from '@sysdynlab/edit';
import { writeMdl } from '@sysdynlab/mdl';
import { createEmptyModel, encodeModel, type Model } from '@sysdynlab/model';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/sessions';
import { requireWriteAccess } from '../auth/tokens';
import type { AppContext } from '../context';
import { projectMembers, projects } from '../db/schema';
import { actor, notifyProjectChanged } from '../events/notify';
import { HttpError, badRequest } from '../lib/errors';
import { parseBody, parseUuid } from '../lib/validation';
import { memberIds, requireRole } from './access';
import { currentModel, editProject, modelFromMdl, replaceProjectModel, simulateProject } from './model';
import { openEditors } from './openEditors';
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

const MAX_MDL = 20 * 1024 * 1024;

const createBody = z.object({
  name: projectName,
  description: projectDescription.optional(),
  model: modelSchema.optional(),
  /** Vensim .mdl text (instead of `model`) */
  mdl: z.string().max(MAX_MDL).optional(),
});
const patchBody = z.object({ name: projectName.optional(), description: projectDescription.optional() });
const duplicateBody = z.object({ name: projectName.optional() });

const editBody = z.object({
  ops: z.array(z.unknown()),
  dryRun: z.boolean().optional(),
  links: z.enum(['sync', 'add', 'none']).optional(),
});

const simulateBody = z.object({
  overrides: z.record(z.string(), z.number()).optional(),
  variables: z.array(z.string().min(1).max(300)).max(1000).optional(),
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

async function insertProject(ctx: Pick<AppContext, 'db'>, ownerId: string, name: string, description: string, state: Uint8Array) {
  return ctx.db.transaction(async (tx) => {
    const [p] = await tx.insert(projects).values({ name, description, ownerId, ydoc: state }).returning({ id: projects.id });
    await tx.insert(projectMembers).values({ projectId: p!.id, userId: ownerId, role: 'owner' });
    return p!.id;
  });
}

/** Creates a project owned by `ownerId` and tells the owner's open project lists. */
export async function createProjectWithModel(ctx: AppContext, ownerId: string, name: string, description: string, model: Model) {
  const id = await insertProject(ctx, ownerId, name, description, encodeModelOrThrow(model));
  ctx.events.publish([ownerId], { type: 'project-added', projectId: id, projectName: name, by: null });
  return getProjectSummary(ctx.db, ownerId, id);
}

export function registerProjectRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, collab } = ctx;

  app.get('/api/projects', async (req) => {
    const user = requireUser(req);
    return { projects: await listProjectSummaries(db, user.id) };
  });

  /** What the user has open in SysDynLab (project, view or notebook, selection), most recently used window first. */
  app.get('/api/users/me/editors', async (req) => {
    const user = requireUser(req);
    return { editors: await openEditors(ctx, user.id) };
  });

  app.post('/api/projects', async (req) => {
    const user = requireUser(req);
    const body = parseBody(createBody, req.body);
    if (body.model && body.mdl !== undefined) throw badRequest('invalid_model', 'Give either model or mdl, not both');
    const model = body.mdl !== undefined ? modelFromMdl(body.mdl).model : (body.model ?? createEmptyModel());
    return { project: await createProjectWithModel(ctx, user.id, body.name, body.description ?? '', model) };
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
      await notifyProjectChanged(ctx, id, 'meta');
    }
    return { project: await getProjectSummary(db, user.id, id) };
  });

  app.delete<{ Params: { id: string } }>('/api/projects/:id', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'owner');
    const { name } = await getProjectSummary(db, user.id, id);
    const members = await memberIds(db, id);
    collab.closeProject(id);
    await db.delete(projects).where(eq(projects.id, id));
    ctx.events.publish(members, { type: 'project-removed', projectId: id, projectName: name, by: actor(user), deleted: true });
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
    const newId = await insertProject(ctx, user.id, name, source.description, state);
    ctx.events.publish([user.id], { type: 'project-added', projectId: newId, projectName: name, by: null });
    return { project: await getProjectSummary(db, user.id, newId) };
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/model', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'viewer');
    return currentModel(ctx, id);
  });

  /** Replaces the model: JSON body = a model (as GET .../model returns it), text/plain body = Vensim .mdl text. */
  app.put<{ Params: { id: string } }>('/api/projects/:id/model', { bodyLimit: MAX_MDL }, async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'editor');
    let model: Model;
    let warnings: string[] = [];
    if (typeof req.body === 'string') ({ model, warnings } = modelFromMdl(req.body));
    else model = parseBody(modelSchema, req.body);
    encodeModelOrThrow(model);
    const diagnosis = await replaceProjectModel(ctx, user, id, model, 'api');
    return { ok: true, warnings, diagnosis };
  });

  /** The model without diagram geometry, with its problems: what scripts and AI assistants work with. */
  app.get<{ Params: { id: string } }>('/api/projects/:id/summary', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'viewer');
    const model = await currentModel(ctx, id);
    return { ...describeModel(model), diagnosis: diagnose(model) };
  });

  /** Edits the model with operations (see @sysdynlab/edit). `dryRun` only checks them. */
  app.post<{ Params: { id: string } }>('/api/projects/:id/edit', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    const body = parseBody(editBody, req.body);
    if (!body.dryRun) requireWriteAccess(req);
    await requireRole(db, id, user.id, body.dryRun ? 'viewer' : 'editor');
    return editProject(ctx, user, id, body, 'api');
  });

  app.get<{ Params: { id: string }; Querystring: { format?: string } }>('/api/projects/:id/export', async (req, reply) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'viewer');
    const format = (req.query.format ?? 'json').toLowerCase();
    const summary = await getProjectSummary(db, user.id, id);
    const model = await currentModel(ctx, id);
    const base = safeFileName(summary.name);
    if (format === 'json') {
      reply.header('content-type', 'application/json; charset=utf-8');
      reply.header('content-disposition', contentDisposition(`${base}.json`));
      return reply.send(JSON.stringify(model, null, 2));
    }
    if (format === 'mdl') {
      reply.header('content-type', 'text/plain; charset=utf-8');
      reply.header('content-disposition', contentDisposition(`${base}.mdl`));
      return reply.send(writeMdl(model));
    }
    throw badRequest('invalid_format', 'format must be "json" or "mdl"');
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/simulate', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'viewer');
    return simulateProject(ctx, id, parseBody(simulateBody, req.body));
  });
}
