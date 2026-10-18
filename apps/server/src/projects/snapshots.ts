import { decodeModel, replaceDocContent } from '@webvensim/model';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/sessions';
import type { AppContext } from '../context';
import { projectSnapshots, users } from '../db/schema';
import { HttpError } from '../lib/errors';
import { parseBody, parseUuid } from '../lib/validation';
import { requireRole } from './access';

const createBody = z.object({ label: z.string().trim().min(1).max(200) });

export interface SnapshotDto {
  id: string;
  label: string;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
}

/** Origin used for server-side document changes (distinguishable from client edits). */
export const RESTORE_ORIGIN = { source: 'snapshot-restore' };

type SnapshotCtx = Pick<AppContext, 'db' | 'collab'>;

export async function listSnapshots({ db }: SnapshotCtx, projectId: string, snapshotId?: string): Promise<SnapshotDto[]> {
  const rows = await db
    .select({
      id: projectSnapshots.id,
      label: projectSnapshots.label,
      createdAt: projectSnapshots.createdAt,
      userId: users.id,
      userName: users.name,
    })
    .from(projectSnapshots)
    .leftJoin(users, eq(users.id, projectSnapshots.createdBy))
    .where(and(eq(projectSnapshots.projectId, projectId), snapshotId ? eq(projectSnapshots.id, snapshotId) : undefined))
    .orderBy(desc(projectSnapshots.createdAt));
  return rows.map((r) => ({
    id: r.id,
    label: r.label,
    createdAt: r.createdAt.toISOString(),
    createdBy: r.userId ? { id: r.userId, name: r.userName ?? '' } : null,
  }));
}

async function snapshotState({ db }: SnapshotCtx, projectId: string, snapshotId: string): Promise<Uint8Array> {
  const [row] = await db
    .select({ ydoc: projectSnapshots.ydoc })
    .from(projectSnapshots)
    .where(and(eq(projectSnapshots.projectId, projectId), eq(projectSnapshots.id, snapshotId)))
    .limit(1);
  if (!row) throw new HttpError(404, 'snapshot_not_found', 'Snapshot not found');
  return row.ydoc;
}

/** Saves the current state of a project as a named version. */
export async function createSnapshot(ctx: SnapshotCtx, projectId: string, userId: string, label: string): Promise<SnapshotDto> {
  const state = await ctx.collab.readState(projectId);
  if (!state) throw new HttpError(404, 'project_not_found', 'Project not found');
  const [row] = await ctx.db
    .insert(projectSnapshots)
    .values({ projectId, label: label.slice(0, 200), ydoc: state, createdBy: userId })
    .returning({ id: projectSnapshots.id });
  const [dto] = await listSnapshots(ctx, projectId, row!.id);
  return dto!;
}

/** The model of a snapshot. */
export async function snapshotModel(ctx: SnapshotCtx, projectId: string, snapshotId: string) {
  return decodeModel(await snapshotState(ctx, projectId, snapshotId));
}

/** Replaces the project's model with a snapshot; the current state is saved first, so that the restore can be undone. */
export async function restoreSnapshot(ctx: SnapshotCtx, projectId: string, userId: string, snapshotId: string): Promise<void> {
  const target = await snapshotModel(ctx, projectId, snapshotId);
  const [snap] = await listSnapshots(ctx, projectId, snapshotId);
  await createSnapshot(ctx, projectId, userId, `Before restore: ${snap?.label ?? snapshotId}`);
  await ctx.collab.mutate(projectId, (doc) => replaceDocContent(doc, target, RESTORE_ORIGIN));
}

export function registerSnapshotRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  app.get<{ Params: { id: string } }>('/api/projects/:id/snapshots', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'viewer');
    return { snapshots: await listSnapshots(ctx, id) };
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/snapshots', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'editor');
    const body = parseBody(createBody, req.body);
    return { snapshot: await createSnapshot(ctx, id, user.id, body.label) };
  });

  app.get<{ Params: { id: string; sid: string } }>('/api/projects/:id/snapshots/:sid/model', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    const sid = parseUuid(req.params.sid, 'snapshot_not_found');
    await requireRole(db, id, user.id, 'viewer');
    return snapshotModel(ctx, id, sid);
  });

  app.post<{ Params: { id: string; sid: string } }>('/api/projects/:id/snapshots/:sid/restore', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    const sid = parseUuid(req.params.sid, 'snapshot_not_found');
    await requireRole(db, id, user.id, 'editor');
    await restoreSnapshot(ctx, id, user.id, sid);
    return { ok: true };
  });

  app.delete<{ Params: { id: string; sid: string } }>('/api/projects/:id/snapshots/:sid', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    const sid = parseUuid(req.params.sid, 'snapshot_not_found');
    await requireRole(db, id, user.id, 'editor');
    const deleted = await db
      .delete(projectSnapshots)
      .where(and(eq(projectSnapshots.projectId, id), eq(projectSnapshots.id, sid)))
      .returning({ id: projectSnapshots.id });
    if (!deleted.length) throw new HttpError(404, 'snapshot_not_found', 'Snapshot not found');
    return { ok: true };
  });
}
