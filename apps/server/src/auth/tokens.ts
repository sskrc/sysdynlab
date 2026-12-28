import { and, desc, eq, gt, isNull, or } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import type { Db } from '../db';
import { apiTokens, users } from '../db/schema';
import { randomToken, sha256Hex } from '../lib/crypto';
import { HttpError, notFound } from '../lib/errors';
import { parseBody, parseUuid } from '../lib/validation';
import { requireUser } from './sessions';

/** Personal API tokens look like `sdlt_<43 url-safe chars>`. */
export const API_TOKEN_PREFIX = 'sdlt_';
const MAX_TOKENS_PER_USER = 50;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

const createBody = z.object({
  name: z.string().trim().min(1).max(100),
  /** optional lifetime in days (1..3650); omitted = no expiry */
  expiresInDays: z.number().int().min(1).max(3650).optional(),
  /** the token can read and simulate, but not change anything */
  readOnly: z.boolean().optional(),
});

declare module 'fastify' {
  interface FastifyRequest {
    /** set when the request was authenticated with an API token */
    apiToken: { id: string; readOnly: boolean } | null;
  }
}

/**
 * Write requests that a read-only token may still make: they compute
 * something without changing the project (the routes check the details).
 */
const READ_ONLY_POSTS = [/^\/api\/projects\/[^/]+\/simulate$/, /^\/api\/projects\/[^/]+\/edit$/, /^\/api\/mcp$/];

/** onRequest helper: rejects changes made with a read-only token. */
export function enforceReadOnlyToken(req: FastifyRequest): void {
  if (!req.apiToken?.readOnly || req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
  const path = req.url.split('?')[0]!.replace(/\/+$/, '');
  if (req.method === 'POST' && READ_ONLY_POSTS.some((re) => re.test(path))) return;
  throw new HttpError(403, 'read_only_token', 'This API token is read-only');
}

/** Throws when the request was made with a read-only token (for routes that allow both). */
export function requireWriteAccess(req: FastifyRequest): void {
  if (req.apiToken?.readOnly) throw new HttpError(403, 'read_only_token', 'This API token is read-only');
}

function toDto(t: typeof apiTokens.$inferSelect) {
  return {
    id: t.id,
    name: t.name,
    prefix: t.prefix,
    readOnly: t.readOnly,
    createdAt: t.createdAt.toISOString(),
    lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
    expiresAt: t.expiresAt?.toISOString() ?? null,
  };
}

const TOKEN_RE = /^sdlt_[A-Za-z0-9_-]{20,100}$/;

/** A token of `userId` given in full (e.g. to write it into a download); null if it is not theirs or expired. */
export async function findUserToken(db: Db, userId: string, token: string): Promise<{ id: string; name: string; readOnly: boolean } | null> {
  if (!TOKEN_RE.test(token)) return null;
  const [row] = await db
    .select({ id: apiTokens.id, name: apiTokens.name, readOnly: apiTokens.readOnly })
    .from(apiTokens)
    .where(
      and(
        eq(apiTokens.tokenHash, sha256Hex(token)),
        eq(apiTokens.userId, userId),
        or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, new Date())),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * onRequest helper: authenticates `Authorization: Bearer sdlt_...` when no
 * session cookie identified the user. Token requests have `req.sessionId === null`.
 */
export async function loadApiToken(db: Db, req: FastifyRequest): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return;
  const token = header.slice(7).trim();
  if (!token.startsWith(API_TOKEN_PREFIX)) return;
  const now = new Date();
  const [row] = await db
    .select({ token: apiTokens, user: users })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(and(eq(apiTokens.tokenHash, sha256Hex(token)), or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, now))))
    .limit(1);
  if (!row) throw new HttpError(401, 'invalid_token', 'Invalid or expired API token');
  req.user = row.user;
  req.apiToken = { id: row.token.id, readOnly: row.token.readOnly };
  if (!row.token.lastUsedAt || now.getTime() - row.token.lastUsedAt.getTime() > TOUCH_INTERVAL_MS) {
    await db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, row.token.id));
  }
}

export function registerTokenRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  /** Token management needs an interactive (cookie) session: a token cannot mint tokens. */
  const requireSessionUser = (req: FastifyRequest) => {
    const user = requireUser(req);
    if (!req.sessionId) throw new HttpError(403, 'session_required', 'Log in with a browser session to manage API tokens');
    return user;
  };

  app.get('/api/users/me/tokens', async (req) => {
    const user = requireSessionUser(req);
    const rows = await db.select().from(apiTokens).where(eq(apiTokens.userId, user.id)).orderBy(desc(apiTokens.createdAt));
    return { tokens: rows.map(toDto) };
  });

  app.post('/api/users/me/tokens', async (req) => {
    const user = requireSessionUser(req);
    const body = parseBody(createBody, req.body);
    const existing = await db.select({ id: apiTokens.id }).from(apiTokens).where(eq(apiTokens.userId, user.id));
    if (existing.length >= MAX_TOKENS_PER_USER) throw new HttpError(400, 'too_many_tokens', 'Too many API tokens');
    const token = `${API_TOKEN_PREFIX}${randomToken(32)}`;
    const [row] = await db
      .insert(apiTokens)
      .values({
        userId: user.id,
        name: body.name,
        tokenHash: sha256Hex(token),
        prefix: token.slice(0, API_TOKEN_PREFIX.length + 6),
        readOnly: body.readOnly ?? false,
        expiresAt: body.expiresInDays ? new Date(Date.now() + body.expiresInDays * 86_400_000) : null,
      })
      .returning();
    return { token, info: toDto(row!) };
  });

  app.delete<{ Params: { id: string } }>('/api/users/me/tokens/:id', async (req) => {
    const user = requireSessionUser(req);
    const id = parseUuid(req.params.id);
    const deleted = await db
      .delete(apiTokens)
      .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, user.id)))
      .returning({ id: apiTokens.id });
    if (!deleted.length) throw notFound('token_not_found', 'API token not found');
    return { ok: true };
  });
}
