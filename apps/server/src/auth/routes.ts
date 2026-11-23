import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { identities, users } from '../db/schema';
import { isColor, randomColor } from '../lib/colors';
import { HttpError, conflict } from '../lib/errors';
import { RateLimiter } from '../lib/rateLimit';
import { emailSchema, nameSchema, normalizeEmail, parseBody, passwordSchema } from '../lib/validation';
import { OIDC_COOKIE, type OidcClaims } from './oidc';
import { dummyVerify, hashPassword, verifyPassword } from './password';
import { createSession, destroyOtherSessions, destroySession, requireUser } from './sessions';
import { findUserByEmail, isUniqueViolation, toUserDto, type UserRow } from './users';

const registerBody = z.object({ email: emailSchema, password: passwordSchema, name: nameSchema });
const loginBody = z.object({ email: z.string().trim().min(1).max(320), password: z.string().min(1).max(200) });
const profileBody = z.object({
  name: nameSchema.optional(),
  locale: z.string().trim().max(16).nullable().optional(),
  color: z.string().refine(isColor, 'must be a #rrggbb color').optional(),
});
const passwordBody = z.object({ currentPassword: z.string().max(200).optional(), newPassword: passwordSchema });

/** Only allow same-origin relative paths as post-login redirect targets. */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return '/';
  return value.slice(0, 2000);
}

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, config, oidc } = ctx;
  const loginLimiter = new RateLimiter(10, 15 * 60 * 1000);
  const ipLimiter = new RateLimiter(100, 15 * 60 * 1000);
  const registerLimiter = new RateLimiter(config.registrationLimit, 60 * 60 * 1000);

  app.get('/api/auth/config', async () => ({
    local: config.authLocal,
    registration: config.authLocal && config.authRegistration,
    oidc: oidc.providers,
    /** the optional AI features (assistant, equation predictions) through an AI-Router */
    ai: config.ai ? { suggest: config.ai.suggest } : null,
  }));

  app.post('/api/auth/register', async (req, reply) => {
    if (!config.authLocal || !config.authRegistration) {
      throw new HttpError(403, 'registration_disabled', 'Registration is disabled');
    }
    if (!registerLimiter.hit(`reg:${req.ip}`)) throw new HttpError(429, 'rate_limited', 'Too many attempts, try again later');
    const body = parseBody(registerBody, req.body);
    const email = normalizeEmail(body.email);
    if (await findUserByEmail(db, email)) throw conflict('email_taken', 'An account with this email already exists');
    let user: UserRow;
    try {
      [user] = await db
        .insert(users)
        .values({ email, name: body.name, passwordHash: await hashPassword(body.password), color: randomColor() })
        .returning();
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('email_taken', 'An account with this email already exists');
      throw err;
    }
    await createSession(db, config, req, reply, user!.id);
    return { user: await toUserDto(db, user!) };
  });

  app.post('/api/auth/login', async (req, reply) => {
    if (!config.authLocal) throw new HttpError(403, 'local_auth_disabled', 'Password login is disabled');
    const body = parseBody(loginBody, req.body);
    const email = normalizeEmail(body.email);
    if (!ipLimiter.hit(`ip:${req.ip}`) || !loginLimiter.hit(`login:${req.ip}:${email}`)) {
      throw new HttpError(429, 'rate_limited', 'Too many attempts, try again later');
    }
    const user = await findUserByEmail(db, email);
    if (!user || !user.passwordHash) {
      await dummyVerify(body.password);
      throw new HttpError(401, 'invalid_credentials', 'Invalid email or password');
    }
    if (!(await verifyPassword(user.passwordHash, body.password))) {
      throw new HttpError(401, 'invalid_credentials', 'Invalid email or password');
    }
    loginLimiter.reset(`login:${req.ip}:${email}`);
    await createSession(db, config, req, reply, user.id);
    return { user: await toUserDto(db, user) };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    await destroySession(db, config, req, reply);
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => {
    const user = requireUser(req);
    return { user: await toUserDto(db, user) };
  });

  app.patch('/api/users/me', async (req) => {
    const user = requireUser(req);
    const body = parseBody(profileBody, req.body);
    const patch: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };
    if (body.name !== undefined) patch.name = body.name;
    if (body.locale !== undefined) patch.locale = body.locale || null;
    if (body.color !== undefined) patch.color = body.color.toLowerCase();
    const [updated] = await db.update(users).set(patch).where(eq(users.id, user.id)).returning();
    return { user: await toUserDto(db, updated!) };
  });

  app.post('/api/users/me/password', async (req) => {
    const user = requireUser(req);
    const body = parseBody(passwordBody, req.body);
    if (user.passwordHash) {
      if (!body.currentPassword || !(await verifyPassword(user.passwordHash, body.currentPassword))) {
        throw new HttpError(400, 'invalid_password', 'Current password is incorrect');
      }
    }
    await db
      .update(users)
      .set({ passwordHash: await hashPassword(body.newPassword), updatedAt: new Date() })
      .where(eq(users.id, user.id));
    await destroyOtherSessions(db, user.id, req.sessionId);
    return { ok: true };
  });

  /* ---------------------------------------------------------------- OIDC */

  const oidcCookieOpts = () => ({
    path: '/api/auth/oidc',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.secureCookies,
  });

  const loginErrorRedirect = (reply: FastifyReply, code: string) =>
    reply.redirect(`${config.publicUrl}/login?error=${encodeURIComponent(code)}`, 302);

  app.get<{ Params: { provider: string }; Querystring: { returnTo?: string } }>(
    '/api/auth/oidc/:provider/login',
    async (req, reply) => {
      const providerId = req.params.provider;
      oidc.provider(providerId); // 404 for unknown providers
      let result: { url: string; cookie: string };
      try {
        result = await oidc.beginLogin(providerId, safeReturnTo(req.query.returnTo));
      } catch (err) {
        ctx.log.error({ err }, 'OIDC login initiation failed');
        return loginErrorRedirect(reply, 'oidc_unavailable');
      }
      reply.setCookie(OIDC_COOKIE, result.cookie, { ...oidcCookieOpts(), maxAge: 600 });
      return reply.redirect(result.url, 302);
    },
  );

  app.get<{ Params: { provider: string }; Querystring: Record<string, string> }>(
    '/api/auth/oidc/:provider/callback',
    async (req, reply) => {
      const providerId = req.params.provider;
      oidc.provider(providerId);
      const state = oidc.readState(req.cookies[OIDC_COOKIE]);
      reply.clearCookie(OIDC_COOKIE, oidcCookieOpts());
      if (!state || state.p !== providerId) return loginErrorRedirect(reply, 'oidc_state');
      if (req.query.error) {
        ctx.log.warn({ error: req.query.error, desc: req.query.error_description }, 'OIDC provider returned an error');
        return loginErrorRedirect(reply, req.query.error === 'access_denied' ? 'oidc_denied' : 'oidc_failed');
      }
      let claims: OidcClaims;
      try {
        const callbackUrl = new URL(`${config.publicUrl}${req.url}`);
        claims = await oidc.finishLogin(providerId, state, callbackUrl);
      } catch (err) {
        ctx.log.warn({ err: (err as Error).message }, 'OIDC callback failed');
        return loginErrorRedirect(reply, 'oidc_failed');
      }
      try {
        const user = await resolveOidcUser(ctx, providerId, claims, req);
        await createSession(db, config, req, reply, user.id);
      } catch (err) {
        if (err instanceof HttpError) return loginErrorRedirect(reply, err.code);
        throw err;
      }
      return reply.redirect(`${config.publicUrl}${safeReturnTo(state.r)}`, 302);
    },
  );
}

/** Finds or creates the user for an OIDC login (see docs/ARCHITECTURE.md#authentication). */
async function resolveOidcUser(ctx: AppContext, provider: string, claims: OidcClaims, req: FastifyRequest): Promise<UserRow> {
  const { db } = ctx;
  // The provider's profile picture becomes the avatar (kept when the provider sends none).
  const withAvatar = async (user: UserRow): Promise<UserRow> => {
    if (!claims.picture || claims.picture === user.avatarUrl) return user;
    const [updated] = await db
      .update(users)
      .set({ avatarUrl: claims.picture, updatedAt: new Date() })
      .where(eq(users.id, user.id))
      .returning();
    return updated ?? user;
  };
  const [existing] = await db
    .select({ user: users, identityId: identities.id })
    .from(identities)
    .innerJoin(users, eq(users.id, identities.userId))
    .where(and(eq(identities.provider, provider), eq(identities.subject, claims.subject)))
    .limit(1);
  if (existing) {
    if (claims.email) await db.update(identities).set({ email: claims.email }).where(eq(identities.id, existing.identityId));
    return withAvatar(existing.user);
  }

  // Already logged in: link this identity to the current account.
  if (req.user) {
    await db.insert(identities).values({ userId: req.user.id, provider, subject: claims.subject, email: claims.email });
    return withAvatar(req.user);
  }

  if (claims.email) {
    const byEmail = await findUserByEmail(db, claims.email);
    if (byEmail) {
      if (!claims.emailVerified) {
        throw new HttpError(409, 'oidc_email_conflict', 'An account with this email already exists');
      }
      await db.insert(identities).values({ userId: byEmail.id, provider, subject: claims.subject, email: claims.email });
      return withAvatar(byEmail);
    }
  }

  const name = claims.name ?? claims.email?.split('@')[0] ?? 'User';
  return db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({ email: claims.email, name: name.slice(0, 100), color: randomColor(), avatarUrl: claims.picture })
      .returning();
    await tx.insert(identities).values({ userId: user!.id, provider, subject: claims.subject, email: claims.email });
    return user!;
  });
}
