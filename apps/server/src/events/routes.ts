import type { OutgoingHttpHeaders } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/sessions';
import type { AppContext } from '../context';
import { HttpError } from '../lib/errors';
import type { UserEvent } from './hub';

/** Comment lines keep idle connections open through proxies. */
const HEARTBEAT_MS = 25_000;
/** One stream per open tab; more than this is almost certainly a leak or abuse. */
const MAX_STREAMS_PER_USER = 20;

export function registerEventRoutes(app: FastifyInstance, ctx: AppContext) {
  /** Server-Sent Events stream of the signed-in user's events (see UserEvent). */
  app.get('/api/events', async (req, reply) => {
    const user = requireUser(req);
    if (ctx.events.connectionCount(user.id) >= MAX_STREAMS_PER_USER) {
      throw new HttpError(429, 'too_many_streams', 'Too many open event streams');
    }
    // headers set so far (e.g. a refreshed session cookie) are written by hand below
    const headers: OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(reply.getHeaders())) if (v !== undefined) headers[k] = v;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      ...headers,
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no', // nginx: do not buffer the stream
    });
    // browsers reconnect after this delay (ms) when the connection drops
    res.write('retry: 3000\n\n');
    const send = (e: UserEvent) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    const unsubscribe = ctx.events.subscribe(user.id, { send, end: () => res.end() });
    const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
    req.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });
}
