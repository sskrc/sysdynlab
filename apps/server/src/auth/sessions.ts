import { and, eq, gt, lt } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config';
import type { Db } from '../db';
import { sessions, users } from '../db/schema';
import { deriveToken, randomToken, safeEqual, sha256Hex } from '../lib/crypto';
import { unauthorized } from '../lib/errors';
import type { UserRow } from './users';

export const SESSION_COOKIE = 'wv_session';
/**
 * Requests authenticated by the session cookie must also send the session's proof in this
 * header. The page reads it from the CSRF_COOKIE (not httpOnly); code that runs elsewhere in
 * the browser with the cookies attached but without access to them (e.g. Python in a notebook,
 * which runs in a Web Worker and can be written by any collaborator) cannot, so the server
 * treats its requests as anonymous.
 */
export const PROOF_HEADER = 'x-wv-csrf';
export const CSRF_COOKIE = 'wv_csrf';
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

/** The value the page sends in PROOF_HEADER for a session token. */
export function sessionProof(config: Config, sessionToken: string): string {
  return deriveToken(config.sessionSecret, 'session-proof', sessionToken);
}

function setSessionCookies(config: Config, reply: FastifyReply, token: string) {
  reply.setCookie(SESSION_COOKIE, token, cookieOptions(config));
  reply.setCookie(CSRF_COOKIE, sessionProof(config, token), { ...cookieOptions(config), httpOnly: false });
}

/** Requests that may use the session without the proof header. */
function proofNotNeeded(req: FastifyRequest): 'oidc' | 'bootstrap' | null {
  const path = req.url.split('?')[0]!;
  // top-level navigations (linking a provider to the signed-in account)
  if (req.method === 'GET' && path.startsWith('/api/auth/oidc/')) return 'oidc';
  // sessions created before the proof existed: the page's first request gets the cookie
  if (req.method === 'GET' && path === '/api/auth/me' && !req.cookies?.[CSRF_COOKIE]) return 'bootstrap';
  return null;
}

function sentProof(req: FastifyRequest): string | undefined {
  const header = req.headers[PROOF_HEADER];
  if (typeof header === 'string') return header;
  // EventSource cannot send headers
  if (req.method === 'GET' && req.url.split('?')[0] === '/api/events') {
    const q = (req.query as Record<string, unknown> | undefined)?.csrf;
    if (typeof q === 'string') return q;
  }
  return undefined;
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
  setSessionCookies(config, reply, token);
  req.sessionId = id;
}

export async function destroySession(db: Db, config: Config, req: FastifyRequest, reply: FastifyReply) {
  if (req.sessionId) await db.delete(sessions).where(eq(sessions.id, req.sessionId));
  reply.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: config.secureCookies });
  reply.clearCookie(CSRF_COOKIE, { path: '/', sameSite: 'lax', secure: config.secureCookies });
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
  const exempt = proofNotNeeded(req);
  const proof = sessionProof(config, token);
  const sent = sentProof(req);
  if (!exempt && !(sent && safeEqual(sent, proof))) return; // anonymous (see PROOF_HEADER)
  req.user = row.user;
  req.sessionId = id;
  if (exempt === 'bootstrap') reply.setCookie(CSRF_COOKIE, proof, { ...cookieOptions(config), httpOnly: false });
  if (now.getTime() - row.session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    await db
      .update(sessions)
      .set({ lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_TTL_MS) })
      .where(eq(sessions.id, id));
    setSessionCookies(config, reply, token);
  }
}

export function requireUser(req: FastifyRequest): UserRow {
  if (!req.user) throw unauthorized();
  return req.user;
}

export async function purgeExpiredSessions(db: Db) {
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}
