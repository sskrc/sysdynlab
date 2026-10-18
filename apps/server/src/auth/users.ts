import { eq } from 'drizzle-orm';
import type { Db } from '../db';
import { identities, users } from '../db/schema';

export type UserRow = typeof users.$inferSelect;

export interface UserDto {
  id: string;
  email: string;
  name: string;
  color: string;
  avatarUrl: string | null;
  locale: string | null;
  hasPassword: boolean;
  providers: string[];
  createdAt: string;
}

export async function userProviders(db: Db, userId: string): Promise<string[]> {
  const rows = await db.select({ provider: identities.provider }).from(identities).where(eq(identities.userId, userId));
  return [...new Set(rows.map((r) => r.provider))].sort();
}

export async function toUserDto(db: Db, user: UserRow): Promise<UserDto> {
  return {
    id: user.id,
    email: user.email ?? '',
    name: user.name,
    color: user.color,
    avatarUrl: user.avatarUrl,
    locale: user.locale,
    hasPassword: !!user.passwordHash,
    providers: await userProviders(db, user.id),
    createdAt: user.createdAt.toISOString(),
  };
}

export async function findUserByEmail(db: Db, email: string): Promise<UserRow | undefined> {
  const [row] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  return row;
}

export async function findUserById(db: Db, id: string): Promise<UserRow | undefined> {
  const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return row;
}

/** Postgres unique violation */
export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === '23505' || e?.cause?.code === '23505';
}
