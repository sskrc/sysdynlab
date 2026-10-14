import { and, desc, eq, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from '../db';
import { projectMembers, projects, users, type Role } from '../db/schema';
import { HttpError } from '../lib/errors';

export interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  role: Role;
  owner: { id: string; name: string; email: string };
  updatedAt: string;
  createdAt: string;
  memberCount: number;
}

/** Projects visible to `userId` (optionally a single one), most recently updated first. */
export async function listProjectSummaries(db: Db, userId: string, projectId?: string): Promise<ProjectSummary[]> {
  const owner = alias(users, 'owner');
  const rows = await db
    .select({
      id: projects.id,
      name: projects.name,
      description: projects.description,
      createdAt: projects.createdAt,
      updatedAt: projects.updatedAt,
      role: projectMembers.role,
      ownerId: owner.id,
      ownerName: owner.name,
      ownerEmail: owner.email,
      memberCount: sql<number>`(select count(*) from "project_members" pm where pm.project_id = ${projects.id})`.mapWith(
        Number,
      ),
    })
    .from(projectMembers)
    .innerJoin(projects, eq(projects.id, projectMembers.projectId))
    .innerJoin(owner, eq(owner.id, projects.ownerId))
    .where(and(eq(projectMembers.userId, userId), projectId ? eq(projects.id, projectId) : undefined))
    .orderBy(desc(projects.updatedAt));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    role: r.role,
    owner: { id: r.ownerId, name: r.ownerName, email: r.ownerEmail ?? '' },
    updatedAt: r.updatedAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
    memberCount: r.memberCount,
  }));
}

export async function getProjectSummary(db: Db, userId: string, projectId: string): Promise<ProjectSummary> {
  const [p] = await listProjectSummaries(db, userId, projectId);
  if (!p) throw new HttpError(404, 'project_not_found', 'Project not found');
  return p;
}
