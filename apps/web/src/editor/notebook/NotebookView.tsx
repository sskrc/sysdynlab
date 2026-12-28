import {
  CircleHelp,
  CircleStop,
  Code2,
  Columns2,
  Download,
  Eraser,
  FastForward,
  FileCode2,
  FileUp,
  FolderOpen,
  Loader2,
  MoreHorizontal,
  NotebookText,
  RotateCcw,
  Trash2,
  Type,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { DropdownContent, DropdownItem, DropdownMenu, DropdownSeparator, DropdownTrigger } from '@/components/ui/dropdown';
import { Badge, Kbd, Popover, PopoverContent, PopoverTrigger } from '@/components/ui/misc';
import { Tooltip } from '@/components/ui/tooltip';
import { useCompact } from '@/lib/media';
import { cn, downloadBlob, downloadText, safeFilename } from '@/lib/utils';
import { useEditor, useSessionState } from '../session/hooks';
import { notebookSplitShown, useUI } from '../state/uiStore';
import type { CellEditorHandle, RunMode } from './CellEditor';
import { useNotebookRuntime } from './controller';
import type { CellMeta } from './docStore';
import { useNotebookDoc, useNotebooks } from './hooks';
import type { KernelFile } from './kernel/protocol';
import { InsertBar, NotebookCell, type CellCommands } from './NotebookCell';

const EMPTY: CellMeta[] = [];

export default function NotebookView({ nbId }: { nbId: string }) {
  const { t } = useTranslation();
  const nb = useNotebooks();
  const { session } = useEditor();
  const meta = useNotebookDoc((s) => s.list.find((n) => n.id === nbId) ?? null);
  const cells = useNotebookDoc((s) => s.cells[nbId] ?? EMPTY);
  const readOnly = useSessionState((s) => s.readOnly);
  const [selected, setSelected] = useState<string | null>(null);
  const [editingMd, setEditingMd] = useState<Set<string>>(() => new Set());
  const [focus, setFocus] = useState<{ id: string; where: 'start' | 'end'; n: number } | null>(null);
  const editors = useRef(new Map<string, CellEditorHandle>());
  const container = useRef<HTMLDivElement>(null);
  const lastD = useRef(0);
  const cellsRef = useRef(cells);
  cellsRef.current = cells;

  // the kernel starts as soon as the notebook is open
  useEffect(() => {
    nb.kernel(nbId);
  }, [nb, nbId]);

  useEffect(() => {
    session.setPresence({ notebook: nbId });
    return () => session.setPresence({ notebook: null });
  }, [session, nbId]);

  const focusCell = useCallback((id: string, where: 'start' | 'end' = 'end') => {
    setSelected(id);
    setFocus((f) => ({ id, where, n: (f?.n ?? 0) + 1 }));
  }, []);

  const commandMode = useCallback((id?: string) => {
    if (id) setSelected(id);
    (document.activeElement as HTMLElement | null)?.blur?.();
    container.current?.focus({ preventScroll: true });
  }, []);

  const stopEditingMd = (id: string) =>
    setEditingMd((s) => {
      if (!s.has(id)) return s;
      const n = new Set(s);
      n.delete(id);
      return n;
    });

  const commands = useMemo<CellCommands>(() => {
    const neighbour = (id: string, dir: -1 | 1) => {
      const list = cellsRef.current;
      const i = list.findIndex((c) => c.id === id);
      return list[i + dir];
    };
    return {
      select: (id) => setSelected(id),
      focused: (id) => setSelected(id),
      register: (id, h) => {
        if (h) editors.current.set(id, h);
        else editors.current.delete(id);
      },
      edit: (id) => {
        setEditingMd((s) => new Set(s).add(id));
        focusCell(id);
      },
      run: (id, mode: RunMode) => {
        const cell = cellsRef.current.find((c) => c.id === id);
        if (!cell) return;
        if (cell.type === 'markdown') stopEditingMd(id);
        else void nb.run(nbId, [id]);
        if (mode === 'stay') {
          if (cell.type === 'markdown') commandMode(id);
          return;
        }
        const next = neighbour(id, 1);
        if (mode === 'insert' || !next) {
          if (readOnly) return commandMode(id);
          const nid = nb.insertCell(nbId, id, 'below', 'code');
          if (nid) focusCell(nid);
        } else if (next.type === 'code') focusCell(next.id, 'start');
        else commandMode(next.id);
      },
      escape: (id) => {
        stopEditingMd(id);
        commandMode(id);
      },
      navigate: (id, dir) => {
        const next = neighbour(id, dir);
        if (!next) return;
        if (next.type === 'code') focusCell(next.id, dir < 0 ? 'end' : 'start');
        else commandMode(next.id);
      },
      insert: (refId, where, type) => {
        const nid = nb.insertCell(nbId, refId, where, type);
        if (!nid) return;
        if (type === 'markdown') setEditingMd((s) => new Set(s).add(nid));
        focusCell(nid);
      },
      remove: (id) => {
        const next = neighbour(id, 1) ?? neighbour(id, -1);
        nb.deleteCells(nbId, [id]);
        if (next) commandMode(next.id);
        toast(t('notebook.cellDeleted'), { action: { label: t('editor.undo'), onClick: () => nb.undoManager.undo() } });
      },
      move: (id, delta) => nb.moveCell(nbId, id, delta),
      setType: (id, type) => {
        nb.setCellType(nbId, id, type);
        if (type === 'markdown') setEditingMd((s) => new Set(s).add(id));
      },
    };
  }, [nb, nbId, readOnly, focusCell, commandMode, t]);

  // command mode (Jupyter-like keys when no editor has the focus)
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== container.current) return;
    const list = cellsRef.current;
    const i = list.findIndex((c) => c.id === selected);
    const cur = list[i];
    const key = e.key;
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if ((key === 'ArrowDown' || key === 'j') && list.length) {
      handled();
      setSelected(list[Math.min(list.length - 1, i + 1)].id);
    } else if ((key === 'ArrowUp' || key === 'k') && list.length) {
      handled();
      setSelected(list[Math.max(0, i - 1)].id);
    } else if (!cur) {
      return;
    } else if (key === 'Enter' && (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey)) {
      handled();
      commands.run(cur.id, e.shiftKey ? 'advance' : e.altKey ? 'insert' : 'stay');
    } else if (key === 'Enter') {
      handled();
      if (cur.type === 'markdown' && !readOnly) commands.edit(cur.id);
      else focusCell(cur.id);
    } else if (readOnly) {
      return;
    } else if (key === 'a' || key === 'b') {
      handled();
      commands.insert(cur.id, key === 'a' ? 'above' : 'below', 'code');
    } else if (key === 'd') {
      handled();
      const now = Date.now();
      if (now - lastD.current < 600) {
        lastD.current = 0;
        commands.remove(cur.id);
      } else lastD.current = now;
    } else if (key === 'm' || key === 'y') {
      handled();
      commands.setType(cur.id, key === 'm' ? 'markdown' : 'code');
      commandMode(cur.id);
    } else if (key === 'z' && !e.ctrlKey && !e.metaKey) {
      handled();
      nb.undoManager.undo();
    }
  };

  // keep the selected cell visible
  useEffect(() => {
    if (!selected) return;
    container.current?.querySelector(`[data-cell-id="${selected}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  // a notebook opens with its first cell selected
  useEffect(() => {
    if (!selected && cells.length) setSelected(cells[0].id);
  }, [cells, selected]);

  if (!meta) return null;

  return (
    <div className="flex h-full min-w-0 flex-col bg-bg" data-testid="notebook">
      <NotebookToolbar nbId={nbId} name={meta.name} readOnly={readOnly} selected={selected} />
      <div
        ref={container}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="scrollbar-thin min-h-0 flex-1 overflow-y-auto outline-none"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) commandMode();
        }}
      >
        <div className="mx-auto max-w-[1100px] px-3 pt-4 pb-40">
          {readOnly && (
            <div className="mb-3 ml-12 rounded-lg bg-warning-soft px-3 py-2 text-xs text-fg-muted">{t('notebook.viewerHint')}</div>
          )}
          {cells.map((c, i) => (
            <div key={c.id}>
              {!readOnly && i === 0 && <InsertBar onInsert={(type) => commands.insert(c.id, 'above', type)} />}
              <NotebookCell
                nbId={nbId}
                cell={c}
                index={i}
                count={cells.length}
                selected={selected === c.id}
                readOnly={readOnly}
                editingMarkdown={c.type === 'markdown' && editingMd.has(c.id)}
                focusRequest={focus?.id === c.id ? focus.where : null}
                commands={commands}
              />
              {!readOnly && <InsertBar onInsert={(type) => commands.insert(c.id, 'below', type)} />}
            </div>
          ))}
          {cells.length === 0 && (
            <div className="flex flex-col items-center gap-3 py-16 text-center text-sm text-fg-muted">
              <NotebookText className="size-8 text-fg-subtle" />
              {t('notebook.empty')}
              {!readOnly && <InsertBar always onInsert={(type) => commands.insert('', 'below', type)} />}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function KernelChip({ nbId }: { nbId: string }) {
  const { t } = useTranslation();
  const info = useNotebookRuntime((s) => s.kernels[nbId]);
  const status = info?.status ?? 'starting';
  const label =
    status === 'starting'
      ? info?.message && info.message !== 'Python'
        ? t('notebook.loading', { what: info.message })
        : t('notebook.starting')
      : status === 'busy'
        ? info?.message
          ? t('notebook.loading', { what: info.message })
          : t('notebook.busy')
        : status === 'dead'
          ? t('notebook.dead')
          : t('notebook.idle', { version: info?.python?.split('.').slice(0, 2).join('.') ?? '3' });
  const tip =
    status === 'dead'
      ? (info?.error ?? '')
      : t('notebook.kernelHint', { pyodide: info?.pyodide ?? '' }) + (info && !info.canInterrupt ? `\n${t('notebook.noInterrupt')}` : '');
  return (
    <Tooltip content={<span className="whitespace-pre-line">{tip}</span>} side="bottom">
      <span
        data-testid="kernel-status"
        data-status={status}
        className={cn(
          'inline-flex h-7 max-w-72 shrink-0 items-center gap-1.5 truncate rounded-full border border-border px-2 text-xs @2xl:px-2.5',
          status === 'dead' ? 'text-danger' : 'text-fg-muted',
        )}
      >
        {status === 'starting' || status === 'busy' ? (
          <Loader2 className={cn('size-3.5 shrink-0 animate-spin', status === 'busy' ? 'text-warning' : 'text-primary')} />
        ) : (
          <span className={cn('size-2 shrink-0 rounded-full', status === 'dead' ? 'bg-danger' : 'bg-success')} />
        )}
        <span className="hidden truncate @2xl:inline">{label}</span>
      </span>
    </Tooltip>
  );
}

function NotebookToolbar({ nbId, name, readOnly, selected }: { nbId: string; name: string; readOnly: boolean; selected: string | null }) {
  const { t } = useTranslation();
  const nb = useNotebooks();
  const compact = useCompact();
  const split = useUI((s) => notebookSplitShown(s, compact));
  const status = useNotebookRuntime((s) => s.kernels[nbId]?.status);
  const canInterrupt = useNotebookRuntime((s) => s.kernels[nbId]?.canInterrupt ?? false);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const [confirm, setConfirm] = useState<'restart' | 'stuck' | 'delete' | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => setValue(name), [name]);

  const commit = () => {
    setEditing(false);
    if (value.trim() && value.trim() !== name) nb.renameNotebook(nbId, value);
    else setValue(name);
  };
  const runAll = () => void nb.run(nbId, nb.cellIdsBefore(nbId));
  const interrupt = () => {
    if (!nb.interrupt(nbId)) {
      setConfirm('restart');
      return;
    }
    // code waiting inside the browser (e.g. time.sleep) may not see the interrupt
    const kernel = nb.kernel(nbId);
    setTimeout(() => {
      if (kernel.info.status === 'busy' && nb.kernel(nbId) === kernel) setConfirm('stuck');
    }, 3000);
  };
  const addCell = (type: 'code' | 'markdown') => nb.insertCell(nbId, selected, 'below', type);
  const download = (kind: 'ipynb' | 'py') => {
    const text = kind === 'ipynb' ? nb.exportIpynb(nbId) : nb.exportPython(nbId);
    if (text) downloadText(text, `${safeFilename(name)}.${kind}`, kind === 'ipynb' ? 'application/x-ipynb+json' : 'text/x-python');
  };
  const importNotebook = async (file: File) => {
    try {
      const id = nb.importIpynb(await file.text(), file.name.replace(/\.ipynb$/i, ''));
      if (id) useUI.getState().set({ notebookId: id });
    } catch (e) {
      toast.error(t('notebook.importFailed'), { description: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <div className="@container flex h-11 shrink-0 items-center gap-1.5 overflow-hidden border-b border-border bg-surface px-2">
      {!compact && <NotebookText className="ml-1 size-4 shrink-0 text-primary" />}
      {editing ? (
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') {
              setValue(name);
              setEditing(false);
            }
          }}
          className="h-7 w-48 rounded-md border border-primary bg-surface px-2 text-sm font-semibold outline-none"
        />
      ) : (
        <button
          className={cn('h-7 max-w-56 min-w-10 shrink truncate rounded-md px-1.5 text-sm font-semibold', !readOnly && 'hover:bg-surface-2')}
          onClick={() => !readOnly && setEditing(true)}
          title={name}
        >
          {name}
        </button>
      )}
      <KernelChip nbId={nbId} />
      {!compact && <div className="mx-1 h-5 w-px bg-border" />}
      <Tooltip content={t('notebook.runAll')} side="bottom">
        <Button size="sm" variant="ghost" className="h-8" onClick={runAll} disabled={status === 'dead'} data-testid="run-all">
          <FastForward />
          <span className="hidden @3xl:inline">{t('notebook.runAll')}</span>
        </Button>
      </Tooltip>
      {/* a phone keeps these in the menu */}
      {!compact && (
        <>
          <Tooltip content={canInterrupt ? t('notebook.interrupt') : t('notebook.interruptRestart')} side="bottom">
            <Button size="icon-sm" variant="ghost" onClick={interrupt} disabled={status !== 'busy'} aria-label={t('notebook.interrupt')}>
              <CircleStop />
            </Button>
          </Tooltip>
          <Tooltip content={t('notebook.restart')} side="bottom">
            <Button size="icon-sm" variant="ghost" onClick={() => setConfirm('restart')} aria-label={t('notebook.restart')} data-testid="restart-kernel">
              <RotateCcw />
            </Button>
          </Tooltip>
          {!readOnly && (
            <Tooltip content={t('notebook.clearOutputs')} side="bottom">
              <Button size="icon-sm" variant="ghost" onClick={() => nb.clearOutputs(nbId)} aria-label={t('notebook.clearOutputs')}>
                <Eraser />
              </Button>
            </Tooltip>
          )}
        </>
      )}
      {!readOnly && (
        <>
          {!compact && <div className="mx-1 h-5 w-px bg-border" />}
          <Button size="sm" variant="ghost" className="h-8" onClick={() => addCell('code')}>
            <Code2 />
            <span className="hidden @4xl:inline">{t('notebook.code')}</span>
          </Button>
          <Button size="sm" variant="ghost" className="h-8" onClick={() => addCell('markdown')}>
            <Type />
            <span className="hidden @4xl:inline">{t('notebook.text')}</span>
          </Button>
        </>
      )}
      <div className="flex-1" />
      <FilesPopover nbId={nbId} />
      <HelpPopover />
      <input
        ref={fileRef}
        type="file"
        accept=".ipynb,application/x-ipynb+json,application/json"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void importNotebook(f);
        }}
      />
      <DropdownMenu>
        <DropdownTrigger asChild>
          <Button size="icon-sm" variant="ghost" aria-label={t('common.more')} data-testid="notebook-menu">
            <MoreHorizontal />
          </Button>
        </DropdownTrigger>
        <DropdownContent align="end" className="min-w-[230px]">
          {compact && (
            <>
              <DropdownItem disabled={status !== 'busy'} onSelect={interrupt}>
                <CircleStop />
                {t('notebook.interrupt')}
              </DropdownItem>
              <DropdownItem onSelect={() => setConfirm('restart')}>
                <RotateCcw />
                {t('notebook.restart')}
              </DropdownItem>
              {!readOnly && (
                <DropdownItem onSelect={() => nb.clearOutputs(nbId)}>
                  <Eraser />
                  {t('notebook.clearOutputs')}
                </DropdownItem>
              )}
              <DropdownSeparator />
            </>
          )}
          <DropdownItem onSelect={() => download('ipynb')}>
            <Download />
            {t('notebook.downloadIpynb')}
          </DropdownItem>
          <DropdownItem onSelect={() => download('py')}>
            <FileCode2 />
            {t('notebook.downloadPy')}
          </DropdownItem>
          {!readOnly && (
            <DropdownItem onSelect={() => fileRef.current?.click()}>
              <FileUp />
              {t('notebook.importIpynb')}
            </DropdownItem>
          )}
          {!readOnly && (
            <>
              <DropdownSeparator />
              <DropdownItem danger onSelect={() => setConfirm('delete')}>
                <Trash2 />
                {t('notebook.delete')}
              </DropdownItem>
            </>
          )}
        </DropdownContent>
      </DropdownMenu>
      {/* a phone has no room for both */}
      {!compact && (
        <Tooltip content={split ? t('notebook.hideDiagram') : t('notebook.showDiagram')} side="bottom">
          <Button size="icon-sm" variant="ghost" active={split} onClick={() => useUI.getState().set({ notebookSplit: !split })} aria-label={t('notebook.showDiagram')}>
            <Columns2 />
          </Button>
        </Tooltip>
      )}
      {/* a phone goes back with the diagram's tab below */}
      {!compact && (
        <Tooltip content={t('notebook.close')} side="bottom">
          <Button size="icon-sm" variant="ghost" onClick={() => useUI.getState().set({ notebookId: null })} aria-label={t('notebook.close')}>
            <X />
          </Button>
        </Tooltip>
      )}

      <Dialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        size="sm"
        title={confirm === 'delete' ? t('notebook.deleteTitle') : t('notebook.restartTitle')}
        description={
          confirm === 'delete' ? t('notebook.deleteConfirm', { name }) : confirm === 'stuck' ? t('notebook.stuckConfirm') : t('notebook.restartConfirm')
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant={confirm === 'delete' ? 'danger' : 'primary'}
              data-testid="confirm"
              onClick={() => {
                if (confirm === 'delete') {
                  useUI.getState().set({ notebookId: null });
                  nb.deleteNotebook(nbId);
                } else nb.restart(nbId);
                setConfirm(null);
              }}
            >
              {confirm === 'delete' ? t('common.delete') : t('notebook.restart')}
            </Button>
          </>
        }
      />
    </div>
  );
}

function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Files of the kernel's working directory: upload data, download what Python wrote. */
function FilesPopover({ nbId }: { nbId: string }) {
  const { t } = useTranslation();
  const nb = useNotebooks();
  const [files, setFiles] = useState<KernelFile[] | null>(null);
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const refresh = useCallback(async () => {
    try {
      setFiles(await nb.kernel(nbId).listFiles());
    } catch {
      setFiles([]);
    }
  }, [nb, nbId]);
  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);
  const upload = async (list: FileList) => {
    for (const f of Array.from(list)) await nb.kernel(nbId).writeFile(f.name, new Uint8Array(await f.arrayBuffer()));
    await refresh();
    toast.success(t('notebook.uploaded', { count: list.length }));
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip content={t('notebook.files')} side="bottom">
        <PopoverTrigger asChild>
          <Button size="icon-sm" variant="ghost" aria-label={t('notebook.files')}>
            <FolderOpen />
          </Button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent align="end" className="w-80 p-2">
        <div className="flex items-center justify-between px-1 pb-1.5">
          <span className="text-xs font-semibold">{t('notebook.files')}</span>
          <Button size="sm" variant="ghost" onClick={() => input.current?.click()}>
            <Upload />
            {t('notebook.upload')}
          </Button>
          <input
            ref={input}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) void upload(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
        <div className="scrollbar-thin max-h-72 overflow-auto">
          {files === null ? (
            <div className="flex justify-center py-4">
              <Loader2 className="size-4 animate-spin text-fg-subtle" />
            </div>
          ) : files.length === 0 ? (
            <div className="px-2 py-3 text-xs text-fg-subtle">{t('notebook.noFiles')}</div>
          ) : (
            files.map((f) => (
              <div key={f.path} className="group flex items-center gap-2 rounded-md px-2 py-1 text-xs hover:bg-surface-2">
                <span className="min-w-0 flex-1 truncate font-mono" title={f.path}>
                  {f.path}
                </span>
                <span className="text-fg-subtle tabular-nums">{formatSize(f.size)}</span>
                <button
                  className="text-fg-subtle hover:text-fg"
                  aria-label={t('notebook.download')}
                  onClick={async () => downloadBlob(new Blob([(await nb.kernel(nbId).readFile(f.path)) as BlobPart]), f.path.split('/').pop()!)}
                >
                  <Download className="size-3.5" />
                </button>
                <button
                  className="text-fg-subtle hover:text-danger"
                  aria-label={t('common.delete')}
                  onClick={async () => {
                    await nb.kernel(nbId).deleteFile(f.path);
                    await refresh();
                  }}
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
        <p className="mt-2 border-t border-border px-1 pt-2 text-[11px] leading-relaxed text-fg-subtle">{t('notebook.filesHint')}</p>
      </PopoverContent>
    </Popover>
  );
}

const API = ['pysd_model', 'results', 'simulate', 'constants', 'variables', 'add_run', 'set_constant', 'add_stock', 'set_equation', 'edit', 'check', 'save_mdl', 'mdl', 'model_json'] as const;

function HelpPopover() {
  const { t } = useTranslation();
  return (
    <Popover>
      <Tooltip content={t('notebook.help')} side="bottom">
        <PopoverTrigger asChild>
          <Button size="icon-sm" variant="ghost" aria-label={t('notebook.help')}>
            <CircleHelp />
          </Button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent align="end" className="scrollbar-thin max-h-[70vh] w-[420px] overflow-auto p-4">
        <div className="mb-2 text-sm font-semibold">{t('notebook.apiTitle')}</div>
        <p className="mb-3 text-xs text-fg-muted">{t('notebook.apiIntro')}</p>
        <dl className="space-y-2">
          {API.map((fn) => (
            <div key={fn}>
              <dt>
                <code className="rounded bg-surface-2 px-1 py-0.5 font-mono text-xs">sdl.{t(`notebook.api.${fn}.sig`)}</code>
              </dt>
              <dd className="mt-0.5 text-xs text-fg-muted">{t(`notebook.api.${fn}.doc`)}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-4 mb-2 text-sm font-semibold">{t('notebook.shortcutsTitle')}</div>
        <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 text-xs text-fg-muted">
          {(
            [
              ['Shift Enter', 'notebook.keys.runAdvance'],
              ['Ctrl Enter', 'notebook.keys.run'],
              ['Alt Enter', 'notebook.keys.runInsert'],
              ['Tab', 'notebook.keys.complete'],
              ['Esc', 'notebook.keys.command'],
              ['A / B', 'notebook.keys.insert'],
              ['D D', 'notebook.keys.delete'],
              ['M / Y', 'notebook.keys.type'],
              ['Z', 'notebook.keys.undo'],
            ] as const
          ).map(([k, label]) => (
            <div key={k} className="contents">
              <span className="flex gap-1">
                {k.split(' ').map((x, i) => (
                  <Kbd key={i}>{x}</Kbd>
                ))}
              </span>
              <span>{t(label)}</span>
            </div>
          ))}
        </div>
        <p className="mt-4 text-[11px] text-fg-subtle">
          <Badge>Pyodide</Badge> {t('notebook.pyodideNote')}
        </p>
      </PopoverContent>
    </Popover>
  );
}
