import type { OutgoingHttpHeaders } from 'node:http';
import { assistantTools } from '@sysdynlab/edit/assistant';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/sessions';
import type { AppContext } from '../context';
import { HttpError } from '../lib/errors';
import { RateLimiter } from '../lib/rateLimit';
import { parseBody } from '../lib/validation';
import { ROLE_RANK, requireRole } from '../projects/access';
import { capModelText, chatSystemPrompt, cleanSuggestion, suggestMessages } from './prompts';
import { AiRouter, chatEvents, type ChatEvent, type ChatMessage, type RouterModel } from './router';

/** Requests of one user to the assistant per hour (one user message can take several: one per tool round). */
const CHAT_PER_HOUR = 400;
/** Predictions of one user per hour. */
const SUGGEST_PER_HOUR = 1500;
const MAX_ANSWER_TOKENS = 4096;
const SUGGEST_TIMEOUT_MS = 20_000;

const uuid = z.string().uuid();
const language = z.enum(['en', 'ja']).optional();
/** The model the user picked in the editor (an id of the AI-Router's /v1/models); default: the server's choice. */
const aiModel = z.string().min(1).max(200).optional();

/** What the editor shows of a model of the AI-Router. */
function describeModel(m: RouterModel) {
  return { id: m.id, label: m.display_name || m.id, state: m.state ?? 'unknown', external: !!m.external };
}

const toolCall = z.strictObject({
  id: z.string().min(1).max(200),
  type: z.literal('function'),
  function: z.strictObject({ name: z.string().min(1).max(100), arguments: z.string().max(400_000) }),
});

const message = z.discriminatedUnion('role', [
  z.strictObject({ role: z.literal('user'), content: z.string().min(1).max(20_000) }),
  z.strictObject({ role: z.literal('assistant'), content: z.string().max(100_000).nullable(), tool_calls: z.array(toolCall).max(20).optional() }),
  z.strictObject({ role: z.literal('tool'), tool_call_id: z.string().min(1).max(200), content: z.string().max(200_000) }),
]);

const chatBody = z.strictObject({
  projectId: uuid,
  aiModel,
  messages: z.array(message).min(1).max(200),
  context: z.strictObject({
    model: z.string().max(100_000),
    view: z.string().max(200).optional(),
    selection: z.array(z.string().max(200)).max(50).optional(),
    editing: z.string().max(200).optional(),
    language,
  }),
});

const suggestBody = z.strictObject({
  projectId: uuid,
  aiModel,
  field: z.enum(['equation', 'initial']),
  variable: z.strictObject({
    name: z.string().min(1).max(200),
    kind: z.enum(['stock', 'flow', 'aux']),
    units: z.string().max(500).optional(),
    doc: z.string().max(5000).optional(),
    inputs: z.array(z.string().max(200)).max(100),
    subscripts: z.array(z.string().max(200)).max(10).optional(),
  }),
  text: z.string().max(2000),
  model: z.string().max(30_000),
});

/** The AI features are for people in the editor: not for API tokens (scripts and assistants have the MCP server). */
function requireSessionUser(req: FastifyRequest) {
  const user = requireUser(req);
  if (req.apiToken) throw new HttpError(403, 'session_required', 'The AI features are only available in the editor');
  return user;
}

/** Rough size of a conversation in tokens (about 3 characters per token for mixed Japanese/English text and JSON). */
function approxTokens(messages: ChatMessage[]): number {
  let n = 0;
  for (const m of messages) {
    n += 8 + (m.content?.length ?? 0) / 3;
    if (m.role === 'assistant') for (const c of m.tool_calls ?? []) n += (c.function.arguments.length + c.function.name.length) / 3;
  }
  return n;
}

/**
 * Drops the oldest turns (each starting with a user message) until the conversation
 * fits; the last turn always stays.
 */
export function fitConversation(messages: ChatMessage[], budget: number): ChatMessage[] {
  let out = messages;
  while (approxTokens(out) > budget) {
    const next = out.findIndex((m, i) => i > 0 && m.role === 'user');
    if (next <= 0) break;
    out = out.slice(next);
  }
  return out;
}

export function registerAiRoutes(app: FastifyInstance, ctx: AppContext) {
  const cfg = ctx.config.ai;
  if (!cfg) return;
  const router = new AiRouter(cfg, ctx.log);
  const chatLimiter = new RateLimiter(CHAT_PER_HOUR, 60 * 60 * 1000);
  const suggestLimiter = new RateLimiter(SUGGEST_PER_HOUR, 60 * 60 * 1000);
  // Accounts cost nothing where anyone can sign up (or sign in with an open identity provider):
  // this caps what all of them together can spend of the AI-Router.
  const serverLimiter = new RateLimiter(cfg.requestsPerHour, 60 * 60 * 1000);
  /** Counts a request of a user who may make it against the server's hourly budget. */
  const spend = () => {
    if (!serverLimiter.hit('all')) throw new HttpError(429, 'ai_quota', 'The AI has been used too much on this server, try again later');
  };

  /**
   * Whether the AI can be used now, the model the server picks by default (`model`, and
   * `suggestModel` for predictions) and every model the user may pick instead (`models`).
   */
  app.get('/api/ai/status', async (req) => {
    requireSessionUser(req);
    try {
      const m = await router.chatModel();
      const s = cfg.suggest ? await router.suggestModel().catch(() => m) : m;
      const models = await router.models();
      return {
        available: true,
        model: describeModel(m),
        suggestModel: describeModel(s),
        models: models.filter((x) => x.state !== 'unavailable').map(describeModel),
        suggest: cfg.suggest,
      };
    } catch (e) {
      if (e instanceof HttpError) return { available: false, code: e.code, suggest: cfg.suggest };
      throw e;
    }
  });

  /**
   * One answer of the assistant, streamed as newline-delimited JSON (ChatEvent).
   * The editor runs the tools the answer calls and asks again with their results.
   */
  app.post('/api/ai/chat', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
    const user = requireSessionUser(req);
    const body = parseBody(chatBody, req.body);
    const role = await requireRole(ctx.db, body.projectId, user.id, 'viewer');
    if (!chatLimiter.hit(user.id)) throw new HttpError(429, 'rate_limited', 'Too many requests to the AI, try again later');
    spend();
    const canEdit = ROLE_RANK[role] >= ROLE_RANK.editor;
    const model = body.aiModel ? await router.modelById(body.aiModel) : await router.chatModel();

    const window = model.context_length && model.context_length > 0 ? model.context_length : 32_768;
    // the overview of the model takes at most about a third of the model's window
    const system = chatSystemPrompt({ ...body.context, model: capModelText(body.context.model, Math.max(2000, window)) }, canEdit);
    const tools = assistantTools({ canEdit });
    const fixed = (system.length + JSON.stringify(tools).length) / 3;
    const maxTokens = Math.max(256, Math.min(MAX_ANSWER_TOKENS, Math.floor(window / 4)));
    const messages = fitConversation(body.messages as ChatMessage[], window - fixed - maxTokens - 500);

    // the browser went away (stopped the answer): stop the AI too, which frees its slot.
    // (IncomingMessage emits 'close' as soon as the body is read, so watch the response.)
    const abort = new AbortController();
    reply.raw.on('close', () => abort.abort());
    let upstream: Response;
    try {
      upstream = await router.chatStream(
        { model: model.id, messages: [{ role: 'system', content: system }, ...messages], tools, tool_choice: 'auto', max_tokens: maxTokens },
        { endUser: user.id, signal: abort.signal },
      );
    } catch (e) {
      // stopped before the AI-Router answered: nobody is left to tell
      if (abort.signal.aborted && !(e instanceof HttpError)) {
        reply.hijack();
        reply.raw.destroy();
        return;
      }
      throw e;
    }

    // headers set so far (e.g. a refreshed session cookie) are written by hand below
    const headers: OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(reply.getHeaders())) if (v !== undefined) headers[k] = v;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      ...headers,
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    });
    const send = (e: ChatEvent) => {
      if (!res.writableEnded) res.write(`${JSON.stringify(e)}\n`);
    };
    try {
      for await (const e of chatEvents(upstream.body!)) send(e);
    } catch (e) {
      if (!abort.signal.aborted) {
        req.log.warn({ err: e }, 'AI answer stream failed');
        send({ type: 'error', code: 'ai_error', message: 'The AI answer was interrupted' });
      }
    } finally {
      res.end();
    }
  });

  /** A predicted equation (or initial value) for the variable the user is editing. */
  app.post('/api/ai/suggest', { bodyLimit: 256 * 1024 }, async (req, reply) => {
    const user = requireSessionUser(req);
    if (!cfg.suggest) throw new HttpError(404, 'not_found', 'Predictions are turned off on this server');
    const body = parseBody(suggestBody, req.body);
    await requireRole(ctx.db, body.projectId, user.id, 'editor');
    if (!suggestLimiter.hit(user.id)) throw new HttpError(429, 'rate_limited', 'Too many predictions, try again later');
    spend();
    const model = body.aiModel ? await router.modelById(body.aiModel) : await router.suggestModel();
    const abort = new AbortController();
    let gone = false;
    reply.raw.on('close', () => {
      if (!reply.raw.writableFinished) gone = true;
      abort.abort();
    });
    const timer = setTimeout(() => abort.abort(), SUGGEST_TIMEOUT_MS);
    try {
      const raw = await router.complete(
        { model: model.id, messages: suggestMessages(body), max_tokens: 160, temperature: 0.2, reasoning_effort: 'none' },
        { endUser: user.id, signal: abort.signal },
      );
      const suggestion = cleanSuggestion(raw, body.variable.name);
      return { suggestion: suggestion || null };
    } catch (e) {
      if (abort.signal.aborted && !(e instanceof HttpError)) {
        if (gone) return { suggestion: null };
        throw new HttpError(504, 'ai_timeout', 'The AI did not answer in time');
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  });
}
