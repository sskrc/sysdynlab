import { and, eq, gt, lt } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config';
import type { Db } from '../db';
import { sessions, users } from '../db/schema';
import { randomToken, sha256Hex } from '../lib/crypto';
import { unauthorized } from '../lib/errors';
import type { UserRow } from './users';

export const SESSION_COOKIE = 'wv_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Extend the session at most once per hour (sliding expiry). */
const TOUCH_INTERVAL_MS = 60 * 60 * 1000;

declare module 'fastify' {
  interface FastifyRequest {
    user: UserRow | null;
    sessionId: string | null;
  }
}

function cookieOptions(config: Config) {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.secureCookies,
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  };
}

export async function createSession(db: Db, config: Config, req: FastifyRequest, reply: FastifyReply, userId: string) {
  const token = randomToken(32);
  const id = sha256Hex(token);
  await db.insert(sessions).values({
    id,
    userId,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    userAgent: (req.headers['user-agent'] ?? '').slice(0, 500) || null,
    ip: req.ip ?? null,
  });
  reply.setCookie(SESSION_COOKIE, token, cookieOptions(config));
  req.sessionId = id;
}

export async function destroySession(db: Db, config: Config, req: FastifyRequest, reply: FastifyReply) {
  if (req.sessionId) await db.delete(sessions).where(eq(sessions.id, req.sessionId));
  reply.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: config.secureCookies });
  req.user = null;
  req.sessionId = null;
}

/** Deletes all sessions of a user except (optionally) one. */
export async function destroyOtherSessions(db: Db, userId: string, keepId: string | null) {
  const rows = await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId));
  for (const r of rows) if (r.id !== keepId) await db.delete(sessions).where(eq(sessions.id, r.id));
}

/** onRequest hook body: resolves the current user from the session cookie. */
export async function loadSession(db: Db, config: Config, req: FastifyRequest, reply: FastifyReply) {
  req.user = null;
  req.sessionId = null;
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return;
  const id = sha256Hex(token);
  const now = new Date();
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, now)))
    .limit(1);
  if (!row) {
    reply.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: config.secureCookies });
    return;
  }
  req.user = row.user;
  req.sessionId = id;
  if (now.getTime() - row.session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    await db
      .update(sessions)
      .set({ lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_TTL_MS) })
      .where(eq(sessions.id, id));
    reply.setCookie(SESSION_COOKIE, token, cookieOptions(config));
  }
}

export function requireUser(req: FastifyRequest): UserRow {
  if (!req.user) throw unauthorized();
  return req.user;
}

export async function purgeExpiredSessions(db: Db) {
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}
