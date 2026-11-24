import { ApiError, sessionProof } from '@/lib/api';

/**
 * Calls of the optional AI features (`/api/ai/*`). The server passes them on to its
 * AI-Router; the browser never sees the AI-Router's address or token.
 */

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

/** A message of the conversation, in the format the language model reads. */
export type ApiMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export type ChatEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'wait'; stage: string; ahead?: number; done: boolean }
  | { type: 'tool_calls'; calls: ToolCall[] }
  | { type: 'done'; finish: string | null }
  | { type: 'error'; code: string; message: string };

export interface ChatContext {
  model: string;
  view?: string;
  selection?: string[];
  language?: 'en' | 'ja';
}

export interface AiModel {
  id: string;
  label: string;
  state: string;
  external: boolean;
}

export interface AiStatus {
  available: boolean;
  code?: string;
  /** the server's choice for the assistant */
  model?: AiModel;
  /** the server's choice for the equation predictions */
  suggestModel?: AiModel;
  /** every model the user may pick */
  models?: AiModel[];
  suggest: boolean;
}

async function post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  const res = await fetch(`/api${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'X-WV-CSRF': sessionProof() },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    let code = `http_${res.status}`;
    let message = res.statusText;
    try {
      const data = (await res.json()) as { error?: { code?: string; message?: string } };
      code = data.error?.code ?? code;
      message = data.error?.message ?? message;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, code, message);
  }
  return res;
}

export async function aiStatus(): Promise<AiStatus> {
  const res = await fetch('/api/ai/status', { credentials: 'same-origin', headers: { 'X-WV-CSRF': sessionProof() } });
  if (!res.ok) throw new ApiError(res.status, `http_${res.status}`, res.statusText);
  return res.json() as Promise<AiStatus>;
}

/** One answer of the assistant, as it is written. */
export async function* streamChat(
  body: { projectId: string; aiModel?: string; messages: ApiMessage[]; context: ChatContext },
  signal: AbortSignal,
): AsyncGenerator<ChatEvent> {
  const res = await post('/ai/chat', body, signal);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) yield JSON.parse(line) as ChatEvent;
    }
  }
  if (buf.trim()) yield JSON.parse(buf) as ChatEvent;
}

export interface SuggestRequest {
  projectId: string;
  aiModel?: string;
  field: 'equation' | 'initial';
  variable: { name: string; kind: 'stock' | 'flow' | 'aux'; units?: string; doc?: string; inputs: string[]; subscripts?: string[] };
  text: string;
  model: string;
}

/** A predicted expression for the field (the whole expression, not only the rest). */
export async function fetchSuggestion(body: SuggestRequest, signal: AbortSignal): Promise<string | null> {
  const res = await post('/ai/suggest', body, signal);
  return ((await res.json()) as { suggestion: string | null }).suggestion;
}
