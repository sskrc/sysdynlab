import { and, eq } from 'drizzle-orm';
import type { Db } from '../db';
import { projectMembers, type Role } from '../db/schema';
import { HttpError, forbidden } from '../lib/errors';

export const ROLE_RANK: Record<Role, number> = { viewer: 1, editor: 2, owner: 3 };

/** Ids of all members of a project. */
export async function memberIds(db: Db, projectId: string): Promise<string[]> {
  const rows = await db.select({ userId: projectMembers.userId }).from(projectMembers).where(eq(projectMembers.projectId, projectId));
  return rows.map((r) => r.userId);
}

export async function getRole(db: Db, projectId: string, userId: string): Promise<Role | null> {
  const [row] = await db
    .select({ role: projectMembers.role })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)))
    .limit(1);
  return row?.role ?? null;
}

/**
 * Ensures the user is a member with at least `min` role.
 * Non-members get 404 so that project ids don't leak; insufficient roles get 403.
 */
export async function requireRole(db: Db, projectId: string, userId: string, min: Role = 'viewer'): Promise<Role> {
  const role = await getRole(db, projectId, userId);
  if (!role) throw new HttpError(404, 'project_not_found', 'Project not found');
  if (ROLE_RANK[role] < ROLE_RANK[min]) throw forbidden();
  return role;
}
