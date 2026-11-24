import type { FastifyBaseLogger } from 'fastify';
import type { AiRouterConfig } from '../config';
import { HttpError } from '../lib/errors';

/**
 * Client of the AI-Router (https://github.com/sskrc/ai-router) for the
 * optional AI features: its OpenAI-compatible chat API, called with the app
 * token of this server. The browser never talks to the AI-Router (it refuses
 * foreign origins, and the token is a secret of the server).
 */

/** An entry of GET /v1/models (the fields this server reads). */
export interface RouterModel {
  id: string;
  display_name?: string;
  state?: 'up' | 'down' | 'unknown' | 'unavailable';
  context_length?: number;
  tools?: boolean;
  external?: boolean;
}

/** One message of the OpenAI Chat Completions format. */
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

/** What the browser receives of a streamed answer (one JSON object per line). */
export type ChatEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  /** the AI-Router waits for a free slot, the GPU or the model to load */
  | { type: 'wait'; stage: string; ahead?: number; done: boolean }
  | { type: 'tool_calls'; calls: ToolCall[] }
  | { type: 'done'; finish: string | null }
  | { type: 'error'; code: string; message: string };

/** AI-Router error codes that mean "busy, try again in a moment". */
const BUSY = new Set(['too_many_running', 'queue_full', 'rate_limited', 'rows_busy', 'model_busy', 'auth_throttled']);

/**
 * An error of the AI features, as the browser sees it. Codes: ai_unreachable,
 * ai_busy, ai_model_unavailable, ai_misconfigured, ai_error.
 */
function aiError(status: number, code: string, message: string, retryAfter?: number): HttpError {
  return new HttpError(status, code, message, retryAfter ? { retryAfter } : undefined);
}

const MODELS_TTL_MS = 30_000;

export class AiRouter {
  private modelsCache: { at: number; models: RouterModel[] } | null = null;

  constructor(
    readonly config: AiRouterConfig,
    private readonly log: FastifyBaseLogger,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private headers(endUser?: string): Record<string, string> {
    return {
      authorization: `Bearer ${this.config.token}`,
      'content-type': 'application/json',
      'x-ai-priority': 'interactive',
      ...(endUser ? { 'x-ai-end-user': endUser } : {}),
    };
  }

  /** Turns a failed response of the AI-Router into an HttpError for the browser. */
  private async failure(res: Response): Promise<HttpError> {
    let code = '';
    try {
      const body = (await res.json()) as { error?: { code?: string } };
      code = body?.error?.code ?? '';
    } catch {
      /* not JSON */
    }
    const retry = Number(res.headers.get('retry-after')) || undefined;
    if (BUSY.has(code) || res.status === 429) return aiError(503, 'ai_busy', 'The AI is busy, try again in a moment', retry ?? 5);
    if (code === 'model_not_found' || code === 'model_missing') {
      this.modelsCache = null;
      return aiError(503, 'ai_model_unavailable', 'The AI model is not available');
    }
    if (res.status === 401 || res.status === 403) {
      this.log.warn({ status: res.status, code }, 'AI-Router refused the token of this server (AI_ROUTER_TOKEN, its policy needs the "llm" service)');
      return aiError(503, 'ai_misconfigured', 'The AI is not set up correctly on this server');
    }
    this.log.warn({ status: res.status, code }, 'AI-Router request failed');
    return aiError(502, 'ai_error', `The AI failed (${code || res.status})`);
  }

  private async request(path: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.config.url}${path}`, init);
    } catch (e) {
      if ((e as Error).name === 'AbortError' || init.signal?.aborted) throw e;
      if ((e as Error).name === 'TimeoutError') throw aiError(504, 'ai_timeout', 'The AI did not answer in time');
      this.log.warn({ err: e }, 'AI-Router is not reachable');
      throw aiError(503, 'ai_unreachable', 'The AI server is not reachable');
    }
    if (!res.ok) throw await this.failure(res);
    return res;
  }

  /** LLM models this token may use (cached for a short while). */
  async models(): Promise<RouterModel[]> {
    const now = Date.now();
    if (this.modelsCache && now - this.modelsCache.at < MODELS_TTL_MS) return this.modelsCache.models;
    const res = await this.request('/v1/models', { headers: this.headers(), signal: AbortSignal.timeout(10_000) });
    const body = (await res.json()) as { data?: RouterModel[] };
    const models = Array.isArray(body?.data) ? body.data.filter((m) => typeof m?.id === 'string') : [];
    this.modelsCache = { at: now, models };
    return models;
  }

  private async pick(id: string | undefined, needTools: boolean): Promise<RouterModel> {
    const models = await this.models();
    if (id) {
      const m = models.find((x) => x.id === id);
      if (!m) throw aiError(503, 'ai_model_unavailable', `The AI model "${id}" is not available`);
      return m;
    }
    const usable = models.filter((m) => m.state !== 'unavailable' && m.state !== 'down');
    const m =
      usable.find((x) => x.tools === true && x.state === 'up') ??
      usable.find((x) => x.tools === true) ??
      (needTools ? usable.find((x) => x.tools !== false) : usable[0]);
    if (!m) throw aiError(503, 'ai_model_unavailable', 'The AI-Router offers no model that can call tools');
    return m;
  }

  /** The model of the assistant (AI_ROUTER_MODEL, else the first that can call tools). */
  chatModel(): Promise<RouterModel> {
    return this.pick(this.config.model, true);
  }

  /** The model of the equation predictions (AI_ROUTER_SUGGEST_MODEL, else the assistant's). */
  suggestModel(): Promise<RouterModel> {
    return this.config.suggestModel ? this.pick(this.config.suggestModel, false) : this.chatModel();
  }

  /** A model the user picked in the editor: any model the AI-Router offers this token. */
  modelById(id: string): Promise<RouterModel> {
    return this.pick(id, false);
  }

  /** Starts a streamed chat completion; the response body is the AI-Router's event stream. */
  chatStream(body: Record<string, unknown>, opts: { endUser: string; signal: AbortSignal }): Promise<Response> {
    return this.request('/v1/chat/completions', {
      method: 'POST',
      headers: { ...this.headers(opts.endUser), 'x-ai-wait-events': '1', accept: 'text/event-stream' },
      body: JSON.stringify({ ...body, stream: true }),
      signal: opts.signal,
    });
  }

  /** A short, not streamed chat completion: the text of the answer. */
  async complete(body: Record<string, unknown>, opts: { endUser: string; signal: AbortSignal }): Promise<string> {
    const res = await this.request('/v1/chat/completions', {
      method: 'POST',
      headers: this.headers(opts.endUser),
      body: JSON.stringify({ ...body, stream: false }),
      signal: opts.signal,
    });
    const out = (await res.json()) as { choices?: { message?: { content?: string | null } }[] };
    return out?.choices?.[0]?.message?.content ?? '';
  }
}

/* ------------------------------------------------------------ the stream */

interface StreamChunk {
  choices?: {
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
    };
    finish_reason?: string | null;
  }[];
  error?: { code?: string; message?: string };
}

/**
 * Reads the AI-Router's OpenAI-style event stream (`data:` chunks, `[DONE]`,
 * wait notices as `: ai_router_wait {...}` comments) and yields the events
 * the browser gets. Tool calls are collected and given at the end.
 */
export async function* chatEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ChatEvent> {
  const decoder = new TextDecoder();
  const calls: { id: string; name: string; args: string }[] = [];
  let finish: string | null = null;
  let buf = '';
  let failed = false;

  const handle = function* (line: string): Generator<ChatEvent> {
    if (line.startsWith(':')) {
      const m = /^:\s*ai_router_wait\s+(\{.*\})\s*$/.exec(line);
      if (!m) return;
      try {
        const w = JSON.parse(m[1]!) as { stage?: string; ahead?: number; done?: boolean };
        yield { type: 'wait', stage: String(w.stage ?? 'queue'), ...(typeof w.ahead === 'number' ? { ahead: w.ahead } : {}), done: !!w.done };
      } catch {
        /* not ours */
      }
      return;
    }
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let chunk: StreamChunk;
    try {
      chunk = JSON.parse(data) as StreamChunk;
    } catch {
      return;
    }
    if (chunk.error) {
      failed = true;
      const code = chunk.error.code ?? '';
      yield BUSY.has(code)
        ? { type: 'error', code: 'ai_busy', message: 'The AI is busy, try again in a moment' }
        : { type: 'error', code: 'ai_error', message: `The AI failed (${code || 'error'})` };
      return;
    }
    const choice = chunk.choices?.[0];
    if (!choice) return;
    const d = choice.delta;
    if (d?.reasoning_content) yield { type: 'reasoning', delta: d.reasoning_content };
    if (d?.content) yield { type: 'text', delta: d.content };
    for (const tc of d?.tool_calls ?? []) {
      let i = tc.index ?? calls.length;
      // a different id at the same index is another call (some servers number every call 0)
      if (tc.id && calls[i]?.id && calls[i]!.id !== tc.id) i = calls.length;
      const c = (calls[i] ??= { id: '', name: '', args: '' });
      if (tc.id) c.id = tc.id;
      if (tc.function?.name) c.name += tc.function.name;
      if (tc.function?.arguments) c.args += tc.function.arguments;
    }
    if (choice.finish_reason) finish = choice.finish_reason;
  };

  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        yield* handle(line);
      }
    }
    buf += decoder.decode();
    if (buf.trim()) yield* handle(buf.trim());
  } finally {
    reader.releaseLock();
  }
  if (failed) return;
  const complete = calls.filter((c) => c && c.name);
  if (complete.length) {
    yield {
      type: 'tool_calls',
      calls: complete.map((c, i) => ({ id: c.id || `call_${i}`, type: 'function', function: { name: c.name, arguments: c.args || '{}' } })),
    };
  }
  yield { type: 'done', finish };
}
