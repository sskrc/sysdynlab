import { modelContextText } from '@webvensim/edit/model-text';
import { canonicalName } from '@webvensim/model';
import { create } from 'zustand';
import i18n from '@/i18n';
import { ApiError } from '@/lib/api';
import type { EditorContextValue } from '../session/hooks';
import { useUI } from '../state/uiStore';
import { streamChat, type ApiMessage, type ChatContext, type ToolCall } from './client';
import { runTool, type EditRecord } from './tools';
import { pickedModel } from './prefs';

/**
 * The conversation with the assistant and its loop: ask the server for an answer, run the
 * tools the answer calls on the open model, send their results, until the assistant answers
 * without calling tools. The conversation stays while the page is open (per project).
 */

export type ChatItem =
  | { kind: 'user'; id: string; text: string }
  | { kind: 'assistant'; id: string; text: string; reasoning: string; streaming: boolean }
  | { kind: 'tool'; id: string; name: string; status: 'running' | 'done' | 'error'; summary: string; edit?: EditRecord; undone?: boolean }
  | { kind: 'error'; id: string; code: string; message: string }
  | { kind: 'notice'; id: string; text: string };

export interface Wait {
  stage: string;
  ahead?: number;
}

interface Conversation {
  items: ChatItem[];
  messages: ApiMessage[];
  busy: boolean;
  wait: Wait | null;
  abort: AbortController | null;
}

interface ChatState {
  byProject: Record<string, Conversation>;
}

const EMPTY: Conversation = { items: [], messages: [], busy: false, wait: null, abort: null };

export const useAiChat = create<ChatState>(() => ({ byProject: {} }));

export function useConversation(projectId: string): Conversation {
  return useAiChat((s) => s.byProject[projectId] ?? EMPTY);
}

function get(projectId: string): Conversation {
  return useAiChat.getState().byProject[projectId] ?? EMPTY;
}

function patch(projectId: string, p: Partial<Conversation> | ((c: Conversation) => Partial<Conversation>)) {
  useAiChat.setState((s) => {
    const cur = s.byProject[projectId] ?? EMPTY;
    const next = typeof p === 'function' ? p(cur) : p;
    return { byProject: { ...s.byProject, [projectId]: { ...cur, ...next } } };
  });
}

function updateItem(projectId: string, id: string, fn: (item: ChatItem) => ChatItem) {
  patch(projectId, (c) => ({ items: c.items.map((x) => (x.id === id ? fn(x) : x)) }));
}

let seq = 0;
const newId = () => `ai-${Date.now().toString(36)}-${++seq}`;

/** Tool rounds of one request before the assistant has to answer. */
export const MAX_ROUNDS = 10;

/** What the assistant knows about the editor besides the model. */
export function chatContext(ctx: EditorContextValue): ChatContext {
  const model = ctx.session.store.getModel();
  const ui = useUI.getState();
  const view = ui.viewId ? model.views[ui.viewId]?.name : undefined;
  const selection: string[] = [];
  for (const id of ui.selection) {
    const el = model.elements[id];
    const name = el && 'varId' in el ? model.variables[el.varId]?.name : undefined;
    if (name && !selection.some((n) => canonicalName(n) === canonicalName(name))) selection.push(name);
  }
  return {
    model: modelContextText(model, 24_000),
    ...(view ? { view } : {}),
    ...(selection.length ? { selection: selection.slice(0, 50) } : {}),
    language: i18n.language?.startsWith('ja') ? 'ja' : 'en',
  };
}

function errorItem(e: unknown): ChatItem {
  if (e instanceof ApiError) return { kind: 'error', id: newId(), code: e.code, message: e.message };
  return { kind: 'error', id: newId(), code: 'ai_error', message: e instanceof Error ? e.message : String(e) };
}

/** Sends a message of the user and runs the assistant until it has answered. */
export async function sendMessage(ctx: EditorContextValue, text: string): Promise<void> {
  const projectId = ctx.project.id;
  const content = text.trim();
  if (!content || get(projectId).busy) return;
  const abort = new AbortController();
  patch(projectId, (c) => ({
    items: [...c.items, { kind: 'user', id: newId(), text: content }],
    messages: [...c.messages, { role: 'user', content }],
    busy: true,
    abort,
  }));
  // the editor closed (another project, the project list): stop, and run no tools on the closed model
  const onClose = () => abort.abort();
  ctx.session.doc.on('destroy', onClose);

  try {
    for (let round = 0; ; round++) {
      if (round >= MAX_ROUNDS) {
        patch(projectId, (c) => ({ items: [...c.items, { kind: 'notice', id: newId(), text: i18n.t('ai.tooManySteps', { count: MAX_ROUNDS }) }] }));
        break;
      }
      const itemId = newId();
      patch(projectId, (c) => ({ items: [...c.items, { kind: 'assistant', id: itemId, text: '', reasoning: '', streaming: true }] }));
      let answer = '';
      let calls: ToolCall[] = [];
      let finish: string | null = null;
      let failed: ChatItem | null = null;
      try {
        for await (const ev of streamChat({ projectId, ...pickedModel('chat'), messages: get(projectId).messages, context: chatContext(ctx) }, abort.signal)) {
          if (ev.type === 'text') {
            answer += ev.delta;
            const now = answer;
            updateItem(projectId, itemId, (x) => (x.kind === 'assistant' ? { ...x, text: now } : x));
            patch(projectId, { wait: null });
          } else if (ev.type === 'reasoning') {
            updateItem(projectId, itemId, (x) => (x.kind === 'assistant' ? { ...x, reasoning: x.reasoning + ev.delta } : x));
            patch(projectId, { wait: null });
          } else if (ev.type === 'wait') {
            patch(projectId, { wait: ev.done ? null : { stage: ev.stage, ahead: ev.ahead } });
          } else if (ev.type === 'tool_calls') {
            calls = ev.calls;
          } else if (ev.type === 'done') {
            finish = ev.finish;
          } else if (ev.type === 'error') {
            failed = { kind: 'error', id: newId(), code: ev.code, message: ev.message };
          }
        }
      } finally {
        updateItem(projectId, itemId, (x) => (x.kind === 'assistant' ? { ...x, streaming: false } : x));
        // an empty bubble (only tool calls) is not shown
        patch(projectId, (c) => ({
          wait: null,
          items: c.items.filter((x) => !(x.id === itemId && x.kind === 'assistant' && !x.text.trim() && !x.reasoning.trim())),
          // what was written before a stop is part of the conversation
          ...(abort.signal.aborted && answer ? { messages: [...c.messages, { role: 'assistant', content: answer }] } : {}),
        }));
      }
      if (abort.signal.aborted) break;
      if (failed) {
        const f = failed;
        patch(projectId, (c) => ({ items: [...c.items, f] }));
        break;
      }
      patch(projectId, (c) => ({ messages: [...c.messages, { role: 'assistant', content: answer || null, ...(calls.length ? { tool_calls: calls } : {}) }] }));
      if (!calls.length) {
        // the answer hit the length limit before it was complete
        if (finish === 'length') patch(projectId, (c) => ({ items: [...c.items, { kind: 'notice', id: newId(), text: i18n.t('ai.cutOff') }] }));
        break;
      }

      for (const call of calls) {
        if (abort.signal.aborted) break;
        const toolId = newId();
        patch(projectId, (c) => ({ items: [...c.items, { kind: 'tool', id: toolId, name: call.function.name, status: 'running', summary: '' }] }));
        const out = runTool(call.function.name, call.function.arguments, ctx);
        updateItem(projectId, toolId, () => ({ kind: 'tool', id: toolId, name: call.function.name, status: out.ok ? 'done' : 'error', summary: out.summary, edit: out.edit }));
        let result = JSON.stringify(out.result);
        if (result.length > 60_000) result = `${result.slice(0, 60_000)}… (cut)`;
        patch(projectId, (c) => ({ messages: [...c.messages, { role: 'tool', tool_call_id: call.id, content: result }] }));
      }
      if (abort.signal.aborted) break;
    }
  } catch (e) {
    if (!abort.signal.aborted) patch(projectId, (c) => ({ items: [...c.items, errorItem(e)] }));
  } finally {
    ctx.session.doc.off('destroy', onClose);
    patch(projectId, { busy: false, abort: null, wait: null });
  }
}

/** Stops the answer being written (tools that already ran stay done). */
export function stopAnswer(projectId: string) {
  get(projectId).abort?.abort();
}

export function clearConversation(projectId: string) {
  stopAnswer(projectId);
  patch(projectId, { ...EMPTY });
}

export function undoEdit(projectId: string, itemId: string) {
  const item = get(projectId).items.find((x) => x.id === itemId);
  if (item?.kind !== 'tool' || !item.edit || item.undone) return;
  item.edit.undo();
  updateItem(projectId, itemId, (x) => ({ ...x, undone: true }) as ChatItem);
  patch(projectId, (c) => ({
    // tell the assistant on the next request
    messages: [...c.messages, { role: 'user', content: `(I undid your change: ${item.edit!.lines.join(', ')})` }],
  }));
}
