import { ArrowDown, ArrowUp, Check, Code2, Loader2, Play, Trash2, TriangleAlert, Type } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as Y from 'yjs';
import { Avatar } from '@/components/ui/misc';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useEditor, useSessionState } from '../session/hooks';
import { displayedOutputs, useNotebookRuntime } from './controller';
import type { CellMeta } from './docStore';
import { CellEditor, TextCursorAwareness, type AwarenessLike, type CellEditorHandle, type RunMode } from './CellEditor';
import { useNotebooks, useYText } from './hooks';
import { renderMarkdown } from './markdown';
import { CellOutputs } from './Outputs';

export interface CellCommands {
  select(id: string): void;
  run(id: string, mode: RunMode): void;
  /** opens a markdown cell's editor */
  edit(id: string): void;
  escape(id: string): void;
  navigate(id: string, dir: -1 | 1): void;
  focused(id: string): void;
  insert(refId: string, where: 'above' | 'below', type: 'code' | 'markdown'): void;
  remove(id: string): void;
  move(id: string, delta: -1 | 1): void;
  setType(id: string, type: 'code' | 'markdown'): void;
  register(id: string, handle: CellEditorHandle | null): void;
}

interface PeerInfo {
  id: number;
  name: string;
  color: string;
  avatarUrl: string | null;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  return `${Math.floor(ms / 60_000)}:${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}`;
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  return <span className="tabular-nums">{formatDuration(now - since)}</span>;
}

function MarkdownView({ text, onEdit, placeholder }: { text: Y.Text; onEdit: () => void; placeholder: string }) {
  const src = useYText(text);
  const html = useMemo(() => renderMarkdown(src), [src]);
  if (!src.trim()) {
    return (
      <div onDoubleClick={onEdit} className="cursor-text px-3 py-2 text-sm text-fg-subtle italic">
        {placeholder}
      </div>
    );
  }
  return <div onDoubleClick={onEdit} className="nb-md px-3 py-1.5 [contain:content]" dangerouslySetInnerHTML={{ __html: html }} />;
}

interface Props {
  nbId: string;
  cell: CellMeta;
  index: number;
  count: number;
  selected: boolean;
  readOnly: boolean;
  /** markdown cell shown as editor */
  editingMarkdown: boolean;
  focusRequest: 'start' | 'end' | null;
  commands: CellCommands;
}

export const NotebookCell = memo(function NotebookCell({ nbId, cell, index, count, selected, readOnly, editingMarkdown, focusRequest, commands }: Props) {
  const { t } = useTranslation();
  const nb = useNotebooks();
  const { session } = useEditor();
  const runState = useNotebookRuntime((s) => s.runs[cell.id]);
  const local = useNotebookRuntime((s) => s.local[cell.id]);
  const kernelStatus = useNotebookRuntime((s) => s.kernels[nbId]?.status);
  const text = useMemo(() => nb.cellSource(nbId, cell.id), [nb, nbId, cell.id]);
  const awareness = useMemo<AwarenessLike | null>(
    () => (session.awareness ? new TextCursorAwareness(session.awareness as unknown as AwarenessLike) : null),
    [session],
  );
  const editor = useRef<CellEditorHandle | null>(null);
  const shown = displayedOutputs(cell, local);
  const isCode = cell.type === 'code';

  useEffect(() => {
    if (focusRequest && editor.current) editor.current.focus(focusRequest);
  }, [focusRequest, editingMarkdown]);

  // collaborators typing in this cell / running it (as strings, so that unrelated awareness changes do not re-render)
  const here = useSessionState((st) => {
    const out: string[] = [];
    if (!text) return out;
    for (const p of st.peers) {
      const who = JSON.stringify({ id: p.clientId, name: p.user.name, color: p.user.color, avatarUrl: p.user.avatarUrl ?? null });
      if (p.nbRun === cell.id) out.push(`run:${who}`);
      const c = p.textCursor as { anchor?: unknown } | null | undefined;
      if (!c?.anchor) continue;
      try {
        const pos = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(c.anchor), session.doc);
        if (pos?.type === text) out.push(`edit:${who}`);
      } catch {
        /* position from an older state of the document */
      }
    }
    return out;
  });
  const editingPeers = here.filter((x) => x.startsWith('edit:')).map((x) => JSON.parse(x.slice(5)) as PeerInfo);
  const runningPeer = here.filter((x) => x.startsWith('run:')).map((x) => JSON.parse(x.slice(4)) as PeerInfo)[0] ?? null;

  if (!text) return null;

  const execution = shown.local
    ? local && { at: local.startedAt, ok: local.ok ?? true, durationMs: local.durationMs, by: null as null | { name: string } }
    : cell.execution && !cell.execution.runId.startsWith('clear:')
      ? { at: cell.execution.at, ok: cell.execution.ok, durationMs: cell.execution.durationMs, by: cell.execution.by ?? null }
      : null;
  const mine = cell.execution?.by?.id === session.user.id;

  const gutter = (() => {
    if (!isCode) return null;
    if (runState === 'running') return <Loader2 className="size-4 animate-spin text-primary" />;
    if (runState === 'queued') return <span className="font-mono text-[11px] text-fg-subtle">[*]</span>;
    return <span className="font-mono text-[11px] text-fg-subtle tabular-nums">[{shown.executionCount ?? ' '}]</span>;
  })();

  return (
    <div
      data-cell-id={cell.id}
      data-testid="nb-cell"
      data-cell-type={cell.type}
      onMouseDown={() => commands.select(cell.id)}
      className={cn('group/cell relative flex gap-1 rounded-lg border border-transparent py-1 pr-2 transition-colors', selected && 'border-border bg-surface')}
    >
      <div className={cn('absolute top-1 bottom-1 left-0 w-[3px] rounded-full', selected ? 'bg-primary' : 'bg-transparent')} />
      {/* gutter: run button / execution count */}
      <div className="flex w-12 shrink-0 flex-col items-center pt-1.5">
        {isCode && (
          <Tooltip content={t('notebook.runCell')} shortcut="Shift Enter" side="left">
            <button
              onClick={(e) => {
                e.stopPropagation();
                commands.run(cell.id, 'stay');
              }}
              aria-label={t('notebook.runCell')}
              data-testid="run-cell"
              className="flex h-7 w-9 items-center justify-center rounded-md hover:bg-primary-soft hover:text-primary"
            >
              {/* a finger cannot hover: the selected cell shows its run button */}
              <span className={cn('group-hover/cell:hidden', selected && 'pointer-coarse:hidden')}>{gutter}</span>
              <Play className={cn('hidden size-4 fill-current text-primary group-hover/cell:block', selected && 'pointer-coarse:block')} />
            </button>
          </Tooltip>
        )}
      </div>

      <div className="min-w-0 flex-1">
        {isCode || editingMarkdown ? (
          <div className={cn('nb-cell-editor overflow-hidden rounded-md border border-border bg-surface-2/60', !isCode && 'bg-surface')}>
            <CellEditor
              ref={(h) => {
                editor.current = h;
                commands.register(cell.id, h);
              }}
              text={text}
              awareness={awareness}
              language={isCode ? 'python' : 'markdown'}
              readOnly={readOnly}
              placeholder={isCode ? t('notebook.codePlaceholder') : t('notebook.markdownPlaceholder')}
              onRun={(mode) => commands.run(cell.id, mode)}
              onEscape={() => commands.escape(cell.id)}
              onFocus={() => commands.focused(cell.id)}
              onNavigate={(dir) => commands.navigate(cell.id, dir)}
              complete={isCode && kernelStatus === 'idle' ? (code, pos) => nb.kernel(nbId).complete(code, pos) : undefined}
            />
          </div>
        ) : (
          <MarkdownView
            text={text}
            placeholder={readOnly ? t('notebook.emptyMarkdown') : t('notebook.markdownEditHint')}
            onEdit={() => !readOnly && commands.edit(cell.id)}
          />
        )}

        {isCode && (execution || runState || runningPeer) && (
          <div className="flex items-center gap-1.5 px-1 pt-1 text-[11px] text-fg-subtle">
            {runState === 'running' && local ? (
              <>
                <Loader2 className="size-3 animate-spin" />
                {t('notebook.running')} <Elapsed since={local.startedAt} />
              </>
            ) : runState === 'queued' ? (
              t('notebook.queued')
            ) : runningPeer ? (
              <>
                <Loader2 className="size-3 animate-spin" />
                {t('notebook.runningBy', { name: runningPeer.name })}
              </>
            ) : execution ? (
              <>
                {execution.ok ? <Check className="size-3 text-success" /> : <TriangleAlert className="size-3 text-danger" />}
                {execution.durationMs !== undefined && <span className="tabular-nums">{formatDuration(execution.durationMs)}</span>}
                {execution.by && !mine && <span>· {execution.by.name}</span>}
              </>
            ) : null}
          </div>
        )}
        {isCode && <CellOutputs outputs={shown.outputs} />}
      </div>

      {/* collaborators in this cell */}
      {editingPeers.length > 0 && (
        <div className="absolute -top-2 right-3 flex -space-x-1.5">
          {editingPeers.slice(0, 3).map((p) => (
            <Tooltip key={p.id} content={t('notebook.editingBy', { name: p.name })}>
              <span>
                <Avatar name={p.name} color={p.color} src={p.avatarUrl} size={18} ring />
              </span>
            </Tooltip>
          ))}
        </div>
      )}

      {/* cell toolbar */}
      {!readOnly && (
        <div
          className={cn(
            'absolute -top-3 right-14 z-10 hidden items-center gap-0.5 rounded-lg border border-border bg-surface p-0.5 shadow-card group-hover/cell:flex',
            selected && 'flex',
          )}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <Tooltip content={t('notebook.moveUp')}>
            <button className="nb-tool" disabled={index === 0} onClick={() => commands.move(cell.id, -1)} aria-label={t('notebook.moveUp')}>
              <ArrowUp />
            </button>
          </Tooltip>
          <Tooltip content={t('notebook.moveDown')}>
            <button className="nb-tool" disabled={index === count - 1} onClick={() => commands.move(cell.id, 1)} aria-label={t('notebook.moveDown')}>
              <ArrowDown />
            </button>
          </Tooltip>
          <Tooltip content={isCode ? t('notebook.toMarkdown') : t('notebook.toCode')} shortcut={isCode ? 'M' : 'Y'}>
            <button className="nb-tool" onClick={() => commands.setType(cell.id, isCode ? 'markdown' : 'code')} aria-label={isCode ? t('notebook.toMarkdown') : t('notebook.toCode')}>
              {isCode ? <Type /> : <Code2 />}
            </button>
          </Tooltip>
          <Tooltip content={t('notebook.deleteCell')} shortcut="D D">
            <button className="nb-tool hover:!text-danger" onClick={() => commands.remove(cell.id)} aria-label={t('notebook.deleteCell')} data-testid="delete-cell">
              <Trash2 />
            </button>
          </Tooltip>
        </div>
      )}
    </div>
  );
});

/** "+ Code / + Text" between cells (shown on hover). */
export function InsertBar({ onInsert, always }: { onInsert: (type: 'code' | 'markdown') => void; always?: boolean }) {
  const { t } = useTranslation();
  return (
    <div className={cn('group/insert relative flex h-4 items-center justify-center', always && 'h-10')}>
      <div className={cn('absolute inset-x-12 top-1/2 h-px bg-border opacity-0 group-hover/insert:opacity-100', always && 'opacity-0')} />
      {/* without hover these would be invisible buttons between the cells: a finger uses the toolbar's instead */}
      <div className={cn('relative z-[1] flex gap-1.5 opacity-0 transition-opacity group-hover/insert:opacity-100 pointer-coarse:hidden', always && 'opacity-100 pointer-coarse:flex')}>
        <button className="nb-insert" onClick={() => onInsert('code')} data-testid="insert-code">
          <Code2 className="size-3.5" />
          {t('notebook.code')}
        </button>
        <button className="nb-insert" onClick={() => onInsert('markdown')} data-testid="insert-markdown">
          <Type className="size-3.5" />
          {t('notebook.text')}
        </button>
      </div>
    </div>
  );
}
