import { useQuery } from '@tanstack/react-query';
import { AlertCircle, ArrowUp, Brain, ChevronDown, ChevronRight, Info, MessageSquarePlus, RotateCcw, Sparkles, Square, Wrench } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  DropdownContent,
  DropdownLabel,
  DropdownMenu,
  DropdownRadioGroup,
  DropdownRadioItem,
  DropdownSeparator,
  DropdownTrigger,
} from '@/components/ui/dropdown';
import { Switch, Spinner } from '@/components/ui/misc';
import { Tooltip } from '@/components/ui/tooltip';
import { useCompact } from '@/lib/media';
import { cn } from '@/lib/utils';
import { renderMarkdown } from '../notebook/markdown';
import { useEditor, useSessionState } from '../session/hooks';
import { aiStatus, type AiModel, type AiStatus } from './client';
import { clearConversation, sendMessage, stopAnswer, undoEdit, useConversation, type ChatItem, type Wait } from './chat';
import { useAiPrefs } from './prefs';

/** The AI assistant: a conversation about the open model, which it can change. */
export default function AiPanel() {
  const { t } = useTranslation();
  const ctx = useEditor();
  const projectId = ctx.project.id;
  const readOnly = useSessionState((s) => s.readOnly);
  const conv = useConversation(projectId);
  const status = useQuery({ queryKey: ['ai-status'], queryFn: aiStatus, staleTime: 60_000, retry: 1 });
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const compact = useCompact();

  // follow the answer while it is written, unless the user scrolled up
  const stick = useRef(true);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [conv.items, conv.wait]);

  const send = (text: string) => {
    if (!text.trim() || conv.busy) return;
    stick.current = true;
    setDraft('');
    void sendMessage(ctx, text);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter while composing Japanese text confirms the conversion, it does not send
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229 && !compact) {
      e.preventDefault();
      send(draft);
    }
  };

  // grow the input with its text (up to a limit)
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [draft]);

  const unavailable = status.data && !status.data.available;
  const chatModel = useEffectiveModel(status.data, 'chat');
  const examples = readOnly ? (['explain', 'loops'] as const) : (['explain', 'loops', 'fix', 'build'] as const);

  return (
    <div className="flex h-full flex-col" data-testid="ai-panel">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
        <Sparkles className="size-4 text-primary" />
        <div className="min-w-0 flex-1">
          {status.data?.available && chatModel ? <ModelPicker status={status.data} current={chatModel} /> : <span className="text-xs text-fg-muted">{t('ai.title')}</span>}
        </div>
        <SuggestToggle />
        <Tooltip content={t('ai.newChat')}>
          <Button size="icon-sm" variant="subtle" aria-label={t('ai.newChat')} disabled={!conv.items.length} onClick={() => clearConversation(projectId)}>
            <MessageSquarePlus />
          </Button>
        </Tooltip>
      </div>

      <div
        ref={listRef}
        className="scrollbar-thin min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {chatModel?.external && (
          <div className="flex gap-2 rounded-lg bg-warning-soft px-2.5 py-2 text-xs">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            {t('ai.external')}
          </div>
        )}
        {unavailable && (
          <div className="flex items-start gap-2 rounded-lg bg-danger-soft px-2.5 py-2 text-xs text-danger" data-testid="ai-unavailable">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
            <div className="flex-1">
              {t('ai.unavailable')} {status.data?.code && t(`ai.errors.${status.data.code}`, { defaultValue: '' })}
            </div>
            <Button size="sm" variant="ghost" onClick={() => void status.refetch()}>
              {t('ai.retry')}
            </Button>
          </div>
        )}
        {!conv.items.length ? (
          <div className="space-y-3 pt-2">
            <p className="text-sm text-fg-muted">{readOnly ? t('ai.introViewer') : t('ai.intro')}</p>
            <div className="flex flex-wrap gap-1.5">
              {examples.map((k) => (
                <button
                  key={k}
                  type="button"
                  className="rounded-full border border-border bg-surface px-2.5 py-1 text-xs text-fg-muted transition-colors hover:border-primary hover:text-fg"
                  onClick={() => send(t(`ai.examples.${k}`))}
                >
                  {t(`ai.examples.${k}`)}
                </button>
              ))}
            </div>
          </div>
        ) : (
          conv.items.map((item) => <Item key={item.id} item={item} projectId={projectId} />)
        )}
        {conv.busy && <Progress wait={conv.wait} items={conv.items} />}
      </div>

      <div className="shrink-0 border-t border-border p-2">
        <div className="flex items-end gap-1.5 rounded-lg border border-border bg-surface px-2 py-1.5 focus-within:border-primary">
          <textarea
            ref={inputRef}
            value={draft}
            rows={1}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={compact ? t('ai.placeholderShort') : t('ai.placeholder')}
            aria-label={t('ai.placeholderShort')}
            className="max-h-[180px] min-h-[24px] flex-1 resize-none bg-transparent py-0.5 text-sm outline-none placeholder:text-fg-subtle"
          />
          {conv.busy ? (
            <Tooltip content={t('ai.stop')}>
              <Button size="icon-sm" variant="secondary" aria-label={t('ai.stop')} onClick={() => stopAnswer(projectId)}>
                <Square className="fill-current" />
              </Button>
            </Tooltip>
          ) : (
            <Tooltip content={t('ai.send')}>
              <Button size="icon-sm" variant="primary" aria-label={t('ai.send')} disabled={!draft.trim()} onClick={() => send(draft)}>
                <ArrowUp />
              </Button>
            </Tooltip>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The model that answers: the one the user picked while the AI-Router still offers it,
 * else the server's choice. A pick the AI-Router no longer offers is forgotten.
 */
function useEffectiveModel(status: AiStatus | undefined, use: 'chat' | 'suggest'): AiModel | undefined {
  const picked = useAiPrefs((s) => (use === 'chat' ? s.chatModel : s.suggestModel));
  const fallback = use === 'chat' ? status?.model : (status?.suggestModel ?? status?.model);
  const found = picked ? status?.models?.find((m) => m.id === picked) : undefined;
  const stale = !!picked && !!status?.available && !!status.models && !found;
  useEffect(() => {
    if (!stale) return;
    const p = useAiPrefs.getState();
    if (use === 'chat') p.setChatModel(null);
    else p.setSuggestModel(null);
  }, [stale, use]);
  return found ?? fallback;
}

function modelText(t: (k: string) => string, m: AiModel) {
  const notes = [m.state === 'down' && t('ai.modelDown'), m.external && t('ai.modelExternal')].filter(Boolean);
  return notes.length ? `${m.label} (${notes.join(', ')})` : m.label;
}

/** The model of the assistant (and of the predictions), as the user picks it. */
function ModelPicker({ status, current }: { status: AiStatus; current: AiModel }) {
  const { t } = useTranslation();
  const { features } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  const chatPick = useAiPrefs((s) => s.chatModel);
  const suggestPick = useAiPrefs((s) => s.suggestModel);
  const models = status.models ?? [];
  const withSuggest = features.aiSuggest && !readOnly;
  const items = (use: 'chat' | 'suggest') => {
    const fallback = use === 'chat' ? status.model : (status.suggestModel ?? status.model);
    return (
      <DropdownRadioGroup
        value={(use === 'chat' ? chatPick : suggestPick) ?? ''}
        onValueChange={(v) => {
          const p = useAiPrefs.getState();
          if (use === 'chat') p.setChatModel(v || null);
          else p.setSuggestModel(v || null);
        }}
      >
        <DropdownRadioItem value="">{t('ai.autoModel', { name: fallback?.label ?? '' })}</DropdownRadioItem>
        {models.map((m) => (
          <DropdownRadioItem key={m.id} value={m.id} title={m.id}>
            {modelText(t, m)}
          </DropdownRadioItem>
        ))}
      </DropdownRadioGroup>
    );
  };
  return (
    <DropdownMenu>
      <DropdownTrigger asChild>
        <button
          type="button"
          className="flex max-w-full min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg"
          aria-label={t('ai.pickModel')}
          title={current.id}
          data-testid="ai-model-picker"
        >
          <span className="truncate">{t('ai.model', { name: current.label })}</span>
          <ChevronDown className="size-3.5 shrink-0" />
        </button>
      </DropdownTrigger>
      <DropdownContent align="start" className="max-w-[min(320px,calc(100vw-16px))]">
        <DropdownLabel>{t('ai.chatModel')}</DropdownLabel>
        {items('chat')}
        {withSuggest && (
          <>
            <DropdownSeparator />
            <DropdownLabel>{t('ai.suggestModel')}</DropdownLabel>
            {items('suggest')}
          </>
        )}
      </DropdownContent>
    </DropdownMenu>
  );
}

function SuggestToggle() {
  const { t } = useTranslation();
  const { features } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  const on = useAiPrefs((s) => s.suggest);
  if (!features.aiSuggest || readOnly) return null;
  return (
    <Tooltip content={t('ai.suggestHint')}>
      <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-fg-muted">
        {t('ai.suggest')}
        <Switch checked={on} onCheckedChange={(v) => useAiPrefs.getState().setSuggest(v)} aria-label={t('ai.suggest')} />
      </label>
    </Tooltip>
  );
}

function Progress({ wait, items }: { wait: Wait | null; items: ChatItem[] }) {
  const { t } = useTranslation();
  const last = items.at(-1);
  // the answer being written shows itself
  if (!wait && last?.kind === 'assistant' && last.streaming && last.text) return null;
  let text = t('ai.thinking');
  if (wait?.stage === 'loading') text = t('ai.wait.loading');
  else if (wait?.stage === 'slot') text = t('ai.wait.slot', { ahead: wait.ahead ?? 0 });
  else if (wait) text = wait.ahead ? t('ai.wait.queue', { ahead: wait.ahead }) : t('ai.wait.queueNoCount');
  return (
    <div className="flex items-center gap-2 text-xs text-fg-subtle" data-testid="ai-progress">
      <Spinner className="size-3.5" />
      {text}
    </div>
  );
}

function Item({ item, projectId }: { item: ChatItem; projectId: string }) {
  const { t } = useTranslation();
  switch (item.kind) {
    case 'user':
      return (
        <div className="flex justify-end">
          <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary-soft px-3 py-2 text-sm whitespace-pre-wrap" data-testid="ai-user">
            {item.text}
          </div>
        </div>
      );
    case 'assistant':
      return <Answer text={item.text} reasoning={item.reasoning} streaming={item.streaming} />;
    case 'tool':
      return (
        <div className="rounded-lg border border-border bg-surface-2 px-2.5 py-1.5 text-xs" data-testid="ai-tool">
          <div className="flex items-center gap-1.5">
            {item.status === 'running' ? (
              <Spinner className="size-3.5" />
            ) : item.status === 'error' ? (
              <AlertCircle className="size-3.5 text-danger" />
            ) : (
              <Wrench className="size-3.5 text-fg-subtle" />
            )}
            <span className="font-medium">{t(`ai.tool.${item.name}`, { defaultValue: item.name })}</span>
            {item.status === 'error' && <span className="text-danger">{t('ai.tool.failed')}</span>}
            <span className="flex-1" />
            {item.edit &&
              (item.undone ? (
                <span className="text-fg-subtle">{t('ai.undone')}</span>
              ) : (
                <Button size="sm" variant="ghost" className="h-6 px-1.5" onClick={() => undoEdit(projectId, item.id)}>
                  <RotateCcw />
                  {t('ai.undo')}
                </Button>
              ))}
          </div>
          {item.edit ? (
            <ul className={cn('mt-1 space-y-0.5 pl-5 font-mono text-[11px] text-fg-muted', item.undone && 'line-through opacity-60')}>
              {item.edit.lines.slice(0, 12).map((l, i) => (
                <li key={i} className="list-disc">
                  {l}
                </li>
              ))}
              {item.edit.lines.length > 12 && <li>… +{item.edit.lines.length - 12}</li>}
            </ul>
          ) : (
            item.summary && <div className="mt-0.5 truncate pl-5 text-fg-subtle">{item.summary}</div>
          )}
        </div>
      );
    case 'error':
      return (
        <div className="flex items-start gap-2 rounded-lg bg-danger-soft px-2.5 py-2 text-xs text-danger" data-testid="ai-error">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
          {t(`ai.errors.${item.code}`, { defaultValue: '' }) || item.message}
        </div>
      );
    case 'notice':
      return <div className="text-xs text-fg-subtle">{item.text}</div>;
  }
}

function Answer({ text, reasoning, streaming }: { text: string; reasoning: string; streaming: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const html = useMemo(() => renderMarkdown(text), [text]);
  // the reasoning is open while there is nothing else to read
  const thinkingOnly = streaming && !text;
  useEffect(() => {
    if (!thinkingOnly) setOpen(false);
  }, [thinkingOnly]);
  return (
    <div className="space-y-1" data-testid="ai-answer">
      {reasoning && (
        <div className="text-xs text-fg-subtle">
          <button type="button" className="flex items-center gap-1 hover:text-fg" onClick={() => setOpen((o) => !o)}>
            <ChevronRight className={cn('size-3 transition-transform', (open || thinkingOnly) && 'rotate-90')} />
            <Brain className="size-3" />
            {thinkingOnly ? t('ai.thinking') : t('ai.showThinking')}
          </button>
          {(open || thinkingOnly) && <div className="mt-1 max-h-48 overflow-y-auto border-l-2 border-border pl-2 whitespace-pre-wrap">{reasoning}</div>}
        </div>
      )}
      {text && <div className="nb-md text-sm" dangerouslySetInnerHTML={{ __html: html }} />}
    </div>
  );
}
