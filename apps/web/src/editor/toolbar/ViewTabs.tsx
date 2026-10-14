import { ChartLine, Grid3x3, Magnet, MoreHorizontal, PanelBottom, PanelRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { sortedViews } from '@webvensim/model';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { DropdownContent, DropdownItem, DropdownMenu, DropdownTrigger } from '@/components/ui/dropdown';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useEditor, useModel, useSessionState } from '../session/hooks';
import { useUI } from '../state/uiStore';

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
  const [editing, setEditing] = useState<string | null>(null);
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
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-t border-border bg-surface px-2">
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
              className="h-7 w-32 rounded-md border border-primary bg-surface px-2 text-xs outline-none"
            />
          ) : (
            <div key={v.id} className="group flex items-center">
              <button
                onClick={() => useUI.getState().setView(v.id)}
                onDoubleClick={() => startRename(v.id, v.name)}
                className={cn(
                  'h-7 max-w-48 truncate rounded-md px-3 text-xs font-medium transition-colors',
                  v.id === viewId ? 'bg-primary-soft text-primary' : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
                )}
              >
                {v.name}
              </button>
              {!readOnly && v.id === viewId && (
                <DropdownMenu>
                  <DropdownTrigger asChild>
                    <button className="ml-0.5 flex size-6 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg" aria-label={t('common.more')}>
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
        {!readOnly && (
          <Tooltip content={t('views.add')}>
            <button
              onClick={() => useUI.getState().setView(actions.addView())}
              className="ml-1 flex size-7 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-2 hover:text-fg"
              aria-label={t('views.add')}
            >
              <Plus className="size-4" />
            </button>
          </Tooltip>
        )}
      </div>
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
