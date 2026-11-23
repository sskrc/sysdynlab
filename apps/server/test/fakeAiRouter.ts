import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A stand-in for the AI-Router (OpenAI-compatible chat API) for tests: it
 * records the requests and answers with scripted replies.
 */
export interface FakeReply {
  /** streamed text pieces */
  text?: string[];
  reasoning?: string;
  toolCalls?: { id: string; name: string; arguments: unknown }[];
  /** an error status with an AI-Router error code instead of an answer */
  error?: { status: number; code: string };
  /** wait notices before the answer */
  wait?: boolean;
  /** delay before the answer (ms) */
  delay?: number;
}

export interface FakeRouter {
  url: string;
  token: string;
  requests: { path: string; headers: IncomingMessage['headers']; body: Record<string, unknown> }[];
  /** replies to streamed chat completions, taken in order (the last one repeats) */
  replies: FakeReply[];
  /** answers to chat completions that are not streamed (predictions), in order (the last one repeats) */
  completions: string[];
  models: Record<string, unknown>[];
  /** chat requests that the client cancelled */
  aborted: number;
  close(): Promise<void>;
}

/**
 * Besides the AI-Router's routes, `POST /__script` (no token) sets `replies` and
 * `completions` (and restarts them) and `GET /__requests` lists the chat requests: the
 * end-to-end tests drive the fake through them.
 */
export async function startFakeRouter(token = 'air_test-token', port = 0): Promise<FakeRouter> {
  const state: Omit<FakeRouter, 'url' | 'close'> = {
    token,
    requests: [],
    replies: [{ text: ['Hello'] }],
    completions: [''],
    models: [
      { id: 'small', object: 'model', display_name: 'Small', state: 'up', tools: false, context_length: 8192 },
      { id: 'gemma', object: 'model', display_name: 'Gemma 4', state: 'up', tools: true, context_length: 32768 },
    ],
    aborted: 0,
  };
  let replyIndex = 0;
  let completionIndex = 0;

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', async () => {
      const path = (req.url ?? '').split('?')[0]!;
      if (path === '/__script' && req.method === 'POST') {
        const script = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { replies?: FakeReply[]; completions?: string[] };
        if (script.replies) state.replies = script.replies;
        if (script.completions) state.completions = script.completions;
        replyIndex = 0;
        completionIndex = 0;
        state.requests.length = 0;
        return json(res, 200, { ok: true });
      }
      if (path === '/__requests' && req.method === 'GET') return json(res, 200, state.requests.filter((r) => r.path === '/v1/chat/completions').map((r) => r.body));
      if (path === '/healthz') return json(res, 200, { status: 'ok', version: 'fake' });
      if (req.headers.origin) return json(res, 403, { type: 'error', error: { code: 'origin_not_allowed' } });
      if (req.headers.authorization !== `Bearer ${state.token}`) {
        return json(res, 401, { type: 'error', error: { type: 'authentication_error', code: 'invalid_token', message: 'invalid_token' } });
      }
      const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) : {};
      state.requests.push({ path, headers: req.headers, body });
      if (req.method === 'GET' && path === '/v1/models') return json(res, 200, { object: 'list', data: state.models });
      if (req.method !== 'POST' || path !== '/v1/chat/completions') return json(res, 404, { type: 'error', error: { code: 'not_found' } });

      if (!body.stream) {
        const text = state.completions[Math.min(completionIndex++, state.completions.length - 1)] ?? '';
        return json(res, 200, { object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }] });
      }
      const reply = state.replies[Math.min(replyIndex++, state.replies.length - 1)]!;
      if (reply.delay) await new Promise((r) => setTimeout(r, reply.delay));
      if (reply.error) return json(res, reply.error.status, { type: 'error', error: { code: reply.error.code, message: reply.error.code } });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-ai-class': 'interactive' });
      let closed = false;
      res.on('close', () => {
        if (!res.writableFinished) {
          closed = true;
          state.aborted++;
        }
      });
      const send = (delta: Record<string, unknown>, finish: string | null = null) =>
        res.write(`data: ${JSON.stringify({ object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      if (reply.wait) {
        res.write(': ai_router_wait {"type":"ai_router_wait","stage":"queue","ahead":2,"done":false}\n\n');
        res.write(': ai_router_wait {"type":"ai_router_wait","stage":"queue","done":true}\n\n');
      }
      send({ role: 'assistant' });
      if (reply.reasoning) send({ reasoning_content: reply.reasoning });
      for (const piece of reply.text ?? []) {
        if (closed) return;
        send({ content: piece });
        await new Promise((r) => setTimeout(r, 5));
      }
      (reply.toolCalls ?? []).forEach((c, index) =>
        send({ tool_calls: [{ index, id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } }] }),
      );
      send({}, reply.toolCalls?.length ? 'tool_calls' : 'stop');
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return Object.assign(state, {
    url,
    close: () => new Promise<void>((r) => server.close(() => r())),
  }) as FakeRouter;
}
