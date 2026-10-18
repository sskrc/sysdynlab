import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

/**
 * Cross-origin isolation: lets the notebook's Python worker share memory with the page,
 * which is how running Python code is interrupted. `credentialless` keeps cross-origin
 * images (e.g. profile pictures) working without CORP headers.
 */
export const ISOLATION_HEADERS = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'credentialless',
} as const;

/** Serves the built SPA (apps/web/dist) with index.html fallback for client-side routes. */
export async function registerStatic(app: FastifyInstance, webDist: string) {
  const root = resolve(webDist);
  if (!existsSync(resolve(root, 'index.html'))) {
    app.log.warn({ root }, 'WEB_DIST does not contain index.html — not serving the web app');
    return false;
  }
  await app.register(fastifyStatic, {
    root,
    wildcard: true,
    index: false,
    // serve the .br/.gz files written by the web build to browsers that accept them
    preCompressed: true,
    // otherwise `send` overwrites the cache-control set below with "public, max-age=0"
    cacheControl: false,
    setHeaders(res, path) {
      // the body depends on Accept-Encoding (precompressed files), so caches must not mix them up
      res.setHeader('vary', 'accept-encoding');
      for (const [k, v] of Object.entries(ISOLATION_HEADERS)) res.setHeader(k, v);
      if (/[/\\]assets[/\\]/.test(path)) res.setHeader('cache-control', 'public, max-age=31536000, immutable');
      else res.setHeader('cache-control', 'no-cache');
    },
  });
  app.get('/', (_req, reply) => reply.header('cache-control', 'no-cache').headers(ISOLATION_HEADERS).sendFile('index.html'));
  return true;
}
