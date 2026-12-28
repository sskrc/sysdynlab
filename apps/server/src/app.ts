import { createRequire } from 'node:module';
import fastifyCookie from '@fastify/cookie';
import Fastify, { type FastifyError, type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { OidcManager } from './auth/oidc';
import { registerAuthRoutes } from './auth/routes';
import { loadSession, purgeExpiredSessions } from './auth/sessions';
import { enforceReadOnlyToken, loadApiToken, registerTokenRoutes } from './auth/tokens';
import { createCollab, COLLAB_PATH } from './collab/hocuspocus';
import { registerCollabRoutes } from './collab/routes';
import type { Config } from './config';
import type { AppContext } from './context';
import { openDatabase, type Database } from './db';
import { EventHub } from './events/hub';
import { notifyMembers } from './events/notify';
import { registerEventRoutes } from './events/routes';
import { registerAiRoutes } from './ai/routes';
import { registerIntegrationRoutes } from './integrations/routes';
import { HttpError } from './lib/errors';
import { registerMcpRoutes } from './mcp/routes';
import { registerNotebookRoutes } from './notebooks/routes';
import { NotebookRuns } from './notebooks/runs';
import { registerMemberRoutes } from './projects/members';
import { registerProjectRoutes } from './projects/routes';
import { registerSnapshotRoutes } from './projects/snapshots';
import { ISOLATION_HEADERS, registerStatic } from './static';

export interface BuildOptions {
  /** false disables logging (tests) */
  logger?: boolean;
  /** Use an existing database instead of opening one from the config */
  database?: Database;
}

export interface SysDynLabApp {
  app: FastifyInstance;
  ctx: AppContext;
  database: Database;
  close(): Promise<void>;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function loggerOptions(config: Config, enabled: boolean): FastifyServerOptions['logger'] {
  if (!enabled) return false;
  if (!config.isProduction) {
    try {
      createRequire(import.meta.url).resolve('pino-pretty');
      return { level: config.logLevel, transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } } };
    } catch {
      /* pino-pretty not installed: plain JSON logs */
    }
  }
  return { level: config.logLevel };
}

/** How long requests may still run when the server stops. */
const CLOSE_GRACE_MS = 3000;

export async function buildApp(config: Config, opts: BuildOptions = {}): Promise<SysDynLabApp> {
  const app = Fastify({
    logger: loggerOptions(config, opts.logger !== false),
    bodyLimit: 25 * 1024 * 1024,
    trustProxy: config.trustProxy,
    routerOptions: { ignoreTrailingSlash: true },
  });

  const database =
    opts.database ??
    (await openDatabase({
      databaseUrl: config.databaseUrl,
      pgliteDir: config.pgliteDir,
      log: (m) => app.log.info(m),
    }));
  const db = database.db;

  const events = new EventHub();
  const collab = createCollab(db, config, app.log, {
    // the project list shows when a model was last changed
    onStored: (projectId) =>
      void notifyMembers({ db, events, log: app.log }, projectId, { type: 'project-updated', projectId, reason: 'content' }),
  });
  const oidc = new OidcManager(config, app.log);
  const ctx: AppContext = { config, db, log: app.log, collab, oidc, events, notebookRuns: new NotebookRuns(collab) };

  await app.register(fastifyCookie, { secret: config.sessionSecret });
  app.decorateRequest('user', null);
  app.decorateRequest('sessionId', null);
  app.decorateRequest('apiToken', null);

  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    if (!SAFE_METHODS.has(req.method)) {
      const origin = req.headers.origin;
      if (origin && !config.allowedOrigins.has(origin)) {
        throw new HttpError(403, 'csrf_rejected', 'Cross-origin request rejected');
      }
    }
    await loadSession(db, config, req, reply);
    if (!req.user) await loadApiToken(db, req);
    enforceReadOnlyToken(req);
  });

  app.setErrorHandler((err: FastifyError | HttpError | Error, req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send({ error: { code: err.code, message: err.message }, ...err.extra });
    }
    const fe = err as FastifyError;
    const status = fe.statusCode && fe.statusCode >= 400 && fe.statusCode < 600 ? fe.statusCode : 500;
    if (status >= 500) {
      req.log.error({ err }, 'request failed');
      return reply.status(500).send({ error: { code: 'internal_error', message: 'Internal server error' } });
    }
    const code =
      status === 413
        ? 'payload_too_large'
        : status === 415
          ? 'unsupported_media_type'
          : status === 404
            ? 'not_found'
            : status === 429
              ? 'rate_limited'
              : 'bad_request';
    return reply.status(status).send({ error: { code, message: fe.message } });
  });

  app.get('/api/health', async () => ({ ok: true, db: database.driver, documents: collab.hocuspocus.getDocumentsCount() }));

  registerAuthRoutes(app, ctx);
  registerTokenRoutes(app, ctx);
  registerProjectRoutes(app, ctx);
  registerMemberRoutes(app, ctx);
  registerSnapshotRoutes(app, ctx);
  registerCollabRoutes(app, ctx);
  registerEventRoutes(app, ctx);
  registerNotebookRoutes(app, ctx);
  registerMcpRoutes(app, ctx);
  registerIntegrationRoutes(app, ctx);
  registerAiRoutes(app, ctx);

  const serveWeb = config.webDist ? await registerStatic(app, config.webDist) : false;

  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split('?')[0]!;
    if (serveWeb && req.method === 'GET' && !path.startsWith('/api/') && path !== COLLAB_PATH) {
      return reply.header('cache-control', 'no-cache').headers(ISOLATION_HEADERS).sendFile('index.html');
    }
    return reply.status(404).send({ error: { code: 'not_found', message: `Route ${req.method} ${path} not found` } });
  });

  collab.attach(app.server);

  const purgeTimer = setInterval(
    () => purgeExpiredSessions(db).catch((err) => app.log.warn({ err }, 'session purge failed')),
    6 * 60 * 60 * 1000,
  );
  purgeTimer.unref();

  let closed = false;
  return {
    app,
    ctx,
    database,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(purgeTimer);
      events.close(); // open event streams would keep the HTTP server from closing
      await collab.close();
      // Requests under way get a moment to finish. A connection that never sent one (browsers open
      // some in advance) does not count as idle for Node and would hold the server for a minute.
      const cut = setTimeout(() => app.server.closeAllConnections(), CLOSE_GRACE_MS);
      try {
        await app.close();
      } finally {
        clearTimeout(cut);
      }
      if (!opts.database) await database.close();
    },
  };
}
