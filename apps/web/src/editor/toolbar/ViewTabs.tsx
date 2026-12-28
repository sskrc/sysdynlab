import {
  ChartLine,
  Eye,
  FileUp,
  Grid3x3,
  Magnet,
  MoreHorizontal,
  MousePointerClick,
  NotebookText,
  PanelBottom,
  PanelRight,
  Pencil,
  Plus,
  Trash2,
  Waypoints,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { sortedViews } from '@sysdynlab/model';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { DropdownCheckboxItem, DropdownContent, DropdownItem, DropdownMenu, DropdownSeparator, DropdownTrigger } from '@/components/ui/dropdown';
import { Avatar } from '@/components/ui/misc';
import { Tooltip } from '@/components/ui/tooltip';
import { useCompact } from '@/lib/media';
import { cn } from '@/lib/utils';
import { useEditor, useModel, useSessionState } from '../session/hooks';
import { notebookSplitShown, useUI } from '../state/uiStore';
import { useNotebookDoc } from '../notebook/hooks';

export function ViewTabs() {
  const { t } = useTranslation();
  const { actions } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  const views = useModel((m) => sortedViews(m));
  const viewId = useUI((s) => s.viewId);
  const showGrid = useUI((s) => s.showGrid);
  const snap = useUI((s) => s.snapToGrid);
  const spark = useUI((s) => s.showSparklines);
  const bottomOpen = useUI((s) => s.bottomOpen);
  const rightOpen = useUI((s) => s.rightOpen);
  const notebookId = useUI((s) => s.notebookId);
  const compact = useCompact();
  const split = useUI((s) => notebookSplitShown(s, compact));
  const { notebooks: nbc, features } = useEditor();
  const notebooks = useNotebookDoc((s) => s.list);
  const diagramShown = !notebookId || split;
  const [editing, setEditing] = useState<string | null>(null);
  const [editingNb, setEditingNb] = useState<string | null>(null);
  const ipynbRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const startRename = (id: string, current: string) => {
    if (readOnly) return;
    setEditing(id);
    setName(current);
  };
  const commit = () => {
    if (editing && name.trim()) actions.renameView(editing, name);
    setEditing(null);
  };

  const toggle = 'size-7 rounded-md';
  const tab = compact ? 'h-9' : 'h-7';
  return (
    <div className={cn('flex shrink-0 items-center gap-1 border-t border-border bg-surface px-2', compact ? 'h-12 px-1.5' : 'h-9')}>
      <div className="scrollbar-thin flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
        {views.map((v) =>
          editing === v.id ? (
            <input
              key={v.id}
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commit();
                if (e.key === 'Escape') setEditing(null);
              }}
              className={cn(tab, 'w-32 rounded-md border border-primary bg-surface px-2 text-xs outline-none')}
            />
          ) : (
            <div key={v.id} className="group flex shrink-0 items-center">
              <button
                onClick={() => {
                  useUI.getState().setView(v.id);
                  if (!split) useUI.getState().set({ notebookId: null });
                }}
                onDoubleClick={() => startRename(v.id, v.name)}
                className={cn(
                  tab,
                  'max-w-48 truncate rounded-md px-3 text-xs font-medium transition-colors',
                  v.id === viewId && diagramShown ? 'bg-primary-soft text-primary' : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
                )}
              >
                {v.name}
              </button>
              {!readOnly && v.id === viewId && diagramShown && (
                <DropdownMenu>
                  <DropdownTrigger asChild>
                    <button
                      className={cn('ml-0.5 flex items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg', compact ? 'size-8' : 'size-6')}
                      aria-label={t('common.more')}
                    >
                      <MoreHorizontal className="size-3.5" />
                    </button>
                  </DropdownTrigger>
                  <DropdownContent side="top" align="start">
                    <DropdownItem onSelect={() => startRename(v.id, v.name)}>
                      <Pencil />
                      {t('views.rename')}
                    </DropdownItem>
                    <DropdownItem danger disabled={views.length <= 1} onSelect={() => setConfirmDelete(v.id)}>
                      <Trash2 />
                      {t('views.delete')}
                    </DropdownItem>
                  </DropdownContent>
                </DropdownMenu>
              )}
            </div>
          ),
        )}
        {notebooks.length > 0 && <div className="mx-1 h-4 w-px shrink-0 bg-border" />}
        {notebooks.map((n) =>
          editingNb === n.id ? (
            <input
              key={n.id}
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => {
                nbc.renameNotebook(n.id, name);
                setEditingNb(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') setEditingNb(null);
              }}
              className={cn(tab, 'w-36 rounded-md border border-primary bg-surface px-2 text-xs outline-none')}
            />
          ) : (
            <NotebookTab
              className={tab}
              key={n.id}
              id={n.id}
              name={n.name}
              active={notebookId === n.id}
              onOpen={() => useUI.getState().set({ notebookId: n.id })}
              onRename={() => {
                if (readOnly) return;
                setEditingNb(n.id);
                setName(n.name);
              }}
            />
          ),
        )}
        {!readOnly && (
          <DropdownMenu>
            <Tooltip content={t('views.addMenu')}>
              <DropdownTrigger asChild>
                <button
                  className={cn('ml-1 flex shrink-0 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-2 hover:text-fg', compact ? 'size-9' : 'size-7')}
                  aria-label={t('views.addMenu')}
                  data-testid="add-tab"
                >
                  <Plus className="size-4" />
                </button>
              </DropdownTrigger>
            </Tooltip>
            <DropdownContent side="top" align="start">
              <DropdownItem
                onSelect={() => {
                  useUI.getState().setView(actions.addView());
                  if (!split) useUI.getState().set({ notebookId: null });
                }}
              >
                <Waypoints />
                {t('views.add')}
              </DropdownItem>
              {features.notebooks && (
                <>
                  <DropdownSeparator />
                  <DropdownItem
                    data-testid="new-notebook"
                    onSelect={() => {
                      const id = nbc.createNotebook();
                      if (id) useUI.getState().set({ notebookId: id });
                    }}
                  >
                    <NotebookText />
                    {t('notebook.new')}
                  </DropdownItem>
                  <DropdownItem onSelect={() => ipynbRef.current?.click()}>
                    <FileUp />
                    {t('notebook.importIpynb')}
                  </DropdownItem>
                </>
              )}
            </DropdownContent>
          </DropdownMenu>
        )}
        <input
          ref={ipynbRef}
          type="file"
          accept=".ipynb,application/x-ipynb+json,application/json"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            try {
              const id = nbc.importIpynb(await f.text(), f.name.replace(/\.ipynb$/i, ''));
              if (id) useUI.getState().set({ notebookId: id });
            } catch (err) {
              toast.error(t('notebook.importFailed'), { description: err instanceof Error ? err.message : String(err) });
            }
          }}
        />
      </div>
      {compact ? (
        <div className="flex shrink-0 items-center gap-0.5">
          {diagramShown && (
            <DropdownMenu>
              <DropdownTrigger asChild>
                <Button size="icon" variant="ghost" className="text-fg-muted" aria-label={t('canvas.display')}>
                  <Eye />
                </Button>
              </DropdownTrigger>
              <DropdownContent side="top" align="end">
                <DropdownCheckboxItem checked={showGrid} onCheckedChange={(v) => useUI.getState().set({ showGrid: v })}>
                  {t('canvas.showGrid')}
                </DropdownCheckboxItem>
                <DropdownCheckboxItem checked={snap} onCheckedChange={(v) => useUI.getState().set({ snapToGrid: v })}>
                  {t('canvas.snap')}
                </DropdownCheckboxItem>
                <DropdownCheckboxItem checked={spark} onCheckedChange={(v) => useUI.getState().set({ showSparklines: v })}>
                  {t('canvas.sparklines')}
                </DropdownCheckboxItem>
              </DropdownContent>
            </DropdownMenu>
          )}
          <div className="mx-0.5 h-5 w-px bg-border" />
          {/* the panels are sheets: one at a time */}
          <Button
            size="sm"
            variant="ghost"
            className="h-9 px-2 text-fg-muted"
            active={bottomOpen && !rightOpen}
            aria-pressed={bottomOpen && !rightOpen}
            onClick={() => useUI.getState().set(bottomOpen && !rightOpen ? { bottomOpen: false } : { bottomOpen: true, rightOpen: false })}
          >
            <ChartLine />
            {t('panels.sheetResults')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-9 px-2 text-fg-muted"
            active={rightOpen}
            aria-pressed={rightOpen}
            onClick={() => useUI.getState().set(rightOpen ? { rightOpen: false } : { rightOpen: true, bottomOpen: false })}
          >
            <MousePointerClick />
            {t('panels.sheetDetails')}
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-0.5">
          <Tooltip content={t('canvas.showGrid')}>
            <Button size="icon-sm" variant="ghost" className={toggle} active={showGrid} onClick={() => useUI.getState().set({ showGrid: !showGrid })}>
              <Grid3x3 />
            </Button>
          </Tooltip>
          <Tooltip content={t('canvas.snap')}>
            <Button size="icon-sm" variant="ghost" className={toggle} active={snap} onClick={() => useUI.getState().set({ snapToGrid: !snap })}>
              <Magnet />
            </Button>
          </Tooltip>
          <Tooltip content={t('canvas.sparklines')}>
            <Button size="icon-sm" variant="ghost" className={toggle} active={spark} onClick={() => useUI.getState().set({ showSparklines: !spark })}>
              <ChartLine />
            </Button>
          </Tooltip>
          <div className="mx-1 h-4 w-px bg-border" />
          <Tooltip content={t('panels.results')}>
            <Button size="icon-sm" variant="ghost" className={toggle} active={bottomOpen} onClick={() => useUI.getState().set({ bottomOpen: !bottomOpen })}>
              <PanelBottom />
            </Button>
          </Tooltip>
          <Tooltip content={t('panels.inspector')}>
            <Button size="icon-sm" variant="ghost" className={toggle} active={rightOpen} onClick={() => useUI.getState().set({ rightOpen: !rightOpen })}>
              <PanelRight />
            </Button>
          </Tooltip>
        </div>
      )}
      <Dialog
        open={!!confirmDelete}
        onOpenChange={(o) => !o && setConfirmDelete(null)}
        title={t('views.deleteTitle')}
        description={t('views.deleteConfirm')}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (confirmDelete) actions.deleteView(confirmDelete);
                setConfirmDelete(null);
              }}
            >
              {t('common.delete')}
            </Button>
          </>
        }
      />
    </div>
  );
}

/** Tab of a Python notebook, with the collaborators who have it open. */
function NotebookTab({
  id,
  name,
  active,
  onOpen,
  onRename,
  className,
}: {
  id: string;
  name: string;
  active: boolean;
  onOpen: () => void;
  onRename: () => void;
  className?: string;
}) {
  const peers = useSessionState((s) =>
    s.peers.filter((p) => p.notebook === id).map((p) => `${p.clientId}\u0000${p.user.name}\u0000${p.user.color}\u0000${p.user.avatarUrl ?? ''}`),
  );
  return (
    <button
      onClick={onOpen}
      onDoubleClick={onRename}
      data-testid="notebook-tab"
      className={cn(
        'flex h-7 max-w-52 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors',
        active ? 'bg-primary-soft text-primary' : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
        className,
      )}
    >
      <NotebookText className="size-3.5 shrink-0" />
      <span className="truncate">{name}</span>
      {peers.length > 0 && (
        <span className="flex -space-x-1">
          {peers.slice(0, 3).map((p) => {
            const [key, pname, color, avatar] = p.split('\u0000');
            return <Avatar key={key} name={pname} color={color} src={avatar || null} size={16} ring />;
          })}
        </span>
      )}
    </button>
  );
}
