import { and, asc, desc, eq, gt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/sessions';
import { findUserByEmail } from '../auth/users';
import type { AppContext } from '../context';
import { invites, projectMembers, projects, users, type Role } from '../db/schema';
import { actor, notifyProjectChanged } from '../events/notify';
import { randomToken } from '../lib/crypto';
import { HttpError, badRequest, conflict } from '../lib/errors';
import { emailSchema, normalizeEmail, parseBody, parseUuid } from '../lib/validation';
import { ROLE_RANK, getRole, requireRole } from './access';
import { getProjectSummary } from './summaries';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const addMemberBody = z.object({ email: emailSchema, role: z.enum(['editor', 'viewer']) });
const patchMemberBody = z.object({ role: z.enum(['owner', 'editor', 'viewer']) });
const inviteBody = z.object({ role: z.enum(['editor', 'viewer']) });

export interface MemberDto {
  userId: string;
  email: string;
  name: string;
  color: string;
  avatarUrl: string | null;
  role: Role;
  joinedAt: string;
}

export interface InviteDto {
  token: string;
  role: Role;
  createdAt: string;
  expiresAt: string;
}

export function registerMemberRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, collab } = ctx;

  async function listMembers(projectId: string, userId?: string): Promise<MemberDto[]> {
    const rows = await db
      .select({
        userId: users.id,
        email: users.email,
        name: users.name,
        color: users.color,
        avatarUrl: users.avatarUrl,
        role: projectMembers.role,
        joinedAt: projectMembers.createdAt,
      })
      .from(projectMembers)
      .innerJoin(users, eq(users.id, projectMembers.userId))
      .where(and(eq(projectMembers.projectId, projectId), userId ? eq(projectMembers.userId, userId) : undefined))
      .orderBy(asc(projectMembers.createdAt));
    const rank = (r: Role) => -ROLE_RANK[r];
    return rows
      .map((r) => ({ ...r, email: r.email ?? '', joinedAt: r.joinedAt.toISOString() }))
      .sort((a, b) => rank(a.role) - rank(b.role) || a.joinedAt.localeCompare(b.joinedAt));
  }

  async function memberOrThrow(projectId: string, userId: string): Promise<MemberDto> {
    const [m] = await listMembers(projectId, userId);
    if (!m) throw new HttpError(404, 'member_not_found', 'Member not found');
    return m;
  }

  const toInvite = (r: typeof invites.$inferSelect): InviteDto => ({
    token: r.token,
    role: r.role,
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
  });

  /* ------------------------------------------------------------- members */

  app.get<{ Params: { id: string } }>('/api/projects/:id/members', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'viewer');
    return { members: await listMembers(id) };
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/members', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'owner');
    const body = parseBody(addMemberBody, req.body);
    const target = await findUserByEmail(db, normalizeEmail(body.email));
    if (!target) throw new HttpError(404, 'user_not_found', 'No user with this email address');
    if (await getRole(db, id, target.id)) throw conflict('already_member', 'This user is already a member');
    await db.insert(projectMembers).values({ projectId: id, userId: target.id, role: body.role });
    const project = await getProjectSummary(db, user.id, id);
    ctx.events.publish([target.id], { type: 'project-added', projectId: id, projectName: project.name, by: actor(user) });
    await notifyProjectChanged(ctx, id, 'members', [target.id]);
    return { member: await memberOrThrow(id, target.id) };
  });

  app.patch<{ Params: { id: string; userId: string } }>('/api/projects/:id/members/:userId', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    const targetId = parseUuid(req.params.userId, 'member_not_found');
    await requireRole(db, id, user.id, 'owner');
    const body = parseBody(patchMemberBody, req.body);
    if (targetId === user.id) throw badRequest('cannot_change_own_role', 'You cannot change your own role');
    const current = await getRole(db, id, targetId);
    if (!current) throw new HttpError(404, 'member_not_found', 'Member not found');

    if (body.role === 'owner') {
      // Ownership transfer: the previous owner becomes an editor.
      await db.transaction(async (tx) => {
        await tx
          .update(projectMembers)
          .set({ role: 'owner' })
          .where(and(eq(projectMembers.projectId, id), eq(projectMembers.userId, targetId)));
        await tx
          .update(projectMembers)
          .set({ role: 'editor' })
          .where(and(eq(projectMembers.projectId, id), eq(projectMembers.userId, user.id)));
        await tx.update(projects).set({ ownerId: targetId }).where(eq(projects.id, id));
      });
      collab.refreshUserAccess(id, user.id);
    } else {
      await db
        .update(projectMembers)
        .set({ role: body.role })
        .where(and(eq(projectMembers.projectId, id), eq(projectMembers.userId, targetId)));
    }
    if (current !== body.role) {
      collab.refreshUserAccess(id, targetId);
      await notifyProjectChanged(ctx, id, 'members');
    }
    return { member: await memberOrThrow(id, targetId) };
  });

  app.delete<{ Params: { id: string; userId: string } }>('/api/projects/:id/members/:userId', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    const targetId = parseUuid(req.params.userId, 'member_not_found');
    const myRole = await requireRole(db, id, user.id, 'viewer');
    if (targetId === user.id) {
      if (myRole === 'owner') {
        throw badRequest('owner_cannot_leave', 'The owner cannot leave the project; transfer ownership or delete it');
      }
    } else if (myRole !== 'owner') {
      throw new HttpError(403, 'forbidden', 'Only the owner can remove members');
    }
    const targetRole = await getRole(db, id, targetId);
    if (!targetRole) throw new HttpError(404, 'member_not_found', 'Member not found');
    const { name } = await getProjectSummary(db, user.id, id);
    await db.delete(projectMembers).where(and(eq(projectMembers.projectId, id), eq(projectMembers.userId, targetId)));
    collab.refreshUserAccess(id, targetId);
    const by = targetId === user.id ? null : actor(user);
    ctx.events.publish([targetId], { type: 'project-removed', projectId: id, projectName: name, by, deleted: false });
    await notifyProjectChanged(ctx, id, 'members');
    return { ok: true };
  });

  /* ------------------------------------------------------------- invites */

  app.get<{ Params: { id: string } }>('/api/projects/:id/invites', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'owner');
    const rows = await db
      .select()
      .from(invites)
      .where(and(eq(invites.projectId, id), eq(invites.revoked, false), gt(invites.expiresAt, new Date())))
      .orderBy(desc(invites.createdAt));
    return { invites: rows.map(toInvite) };
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/invites', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'owner');
    const body = parseBody(inviteBody, req.body);
    const [row] = await db
      .insert(invites)
      .values({
        token: randomToken(24),
        projectId: id,
        role: body.role,
        createdBy: user.id,
        expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      })
      .returning();
    return { invite: toInvite(row!) };
  });

  app.delete<{ Params: { id: string; token: string } }>('/api/projects/:id/invites/:token', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'owner');
    await db.delete(invites).where(and(eq(invites.projectId, id), eq(invites.token, req.params.token)));
    return { ok: true };
  });

  async function validInvite(token: string) {
    const [row] = await db
      .select({ invite: invites, projectName: projects.name, inviterName: users.name })
      .from(invites)
      .innerJoin(projects, eq(projects.id, invites.projectId))
      .leftJoin(users, eq(users.id, invites.createdBy))
      .where(and(eq(invites.token, token), eq(invites.revoked, false), gt(invites.expiresAt, new Date())))
      .limit(1);
    if (!row) throw new HttpError(404, 'invite_invalid', 'This invitation link is invalid or has expired');
    return row;
  }

  /** Preview for the invite landing page (not in the original contract; additive). */
  app.get<{ Params: { token: string } }>('/api/invites/:token', async (req) => {
    requireUser(req);
    const row = await validInvite(req.params.token);
    return {
      invite: {
        projectId: row.invite.projectId,
        projectName: row.projectName,
        role: row.invite.role,
        invitedBy: row.inviterName,
        expiresAt: row.invite.expiresAt.toISOString(),
      },
    };
  });

  app.post<{ Params: { token: string } }>('/api/invites/:token/accept', async (req) => {
    const user = requireUser(req);
    const row = await validInvite(req.params.token);
    const projectId = row.invite.projectId;
    const current = await getRole(db, projectId, user.id);
    if (!current) {
      await db.insert(projectMembers).values({ projectId, userId: user.id, role: row.invite.role });
      ctx.events.publish([user.id], { type: 'project-added', projectId, projectName: row.projectName, by: null });
      await notifyProjectChanged(ctx, projectId, 'members', [user.id]);
    } else if (ROLE_RANK[row.invite.role] > ROLE_RANK[current]) {
      await db
        .update(projectMembers)
        .set({ role: row.invite.role })
        .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, user.id)));
      collab.refreshUserAccess(projectId, user.id);
      await notifyProjectChanged(ctx, projectId, 'members');
    }
    return { project: await getProjectSummary(db, user.id, projectId) };
  });
}
