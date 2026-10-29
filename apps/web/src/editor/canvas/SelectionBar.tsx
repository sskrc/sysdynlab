import { ChartLine, MoreHorizontal, Pencil, Trash2, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { useEditor, useModel, useSessionState } from '../session/hooks';
import { useUI } from '../state/uiStore';

/**
 * What can be done with the selection, as buttons above the tools on a phone, where there is
 * no right click, no keyboard and no room for the side panel next to the diagram.
 */
export function SelectionBar({ viewId, onMore }: { viewId: string; onMore: (id: string) => void }) {
  const { t } = useTranslation();
  const { actions } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  const selection = useUI((s) => s.selection);
  const items = useModel((m) => selection.filter((id) => m.elements[id]?.view === viewId || m.connectors[id]?.view === viewId));
  const graphable = useModel((m) => selection.some((id) => !!m.elements[id] && 'varId' in m.elements[id]));
  if (!items.length) return null;
  const single = items.length === 1;
  return (
    <div className="pointer-events-none absolute inset-x-2 bottom-[60px] z-10 flex justify-center">
      <div
        className="pointer-events-auto flex items-center gap-0.5 rounded-xl border border-border bg-surface/95 p-1 shadow-pop backdrop-blur"
        role="toolbar"
        aria-label={t('canvas.selection')}
        data-testid="selection-bar"
      >
        {single && <Item icon={Pencil} label={t('canvas.selEdit')} onClick={() => useUI.getState().set({ rightOpen: true, rightTab: 'inspect', bottomOpen: false })} />}
        {graphable && (
          <Item
            icon={ChartLine}
            label={t('canvas.selGraph')}
            onClick={() => useUI.getState().set({ bottomOpen: true, bottomTab: 'graph', graphPinned: false, rightOpen: false })}
          />
        )}
        {!readOnly && (
          <Item
            icon={Trash2}
            label={t('common.delete')}
            danger
            onClick={() => {
              actions.deleteItems(items);
              useUI.getState().select([]);
            }}
          />
        )}
        <Item icon={MoreHorizontal} label={t('common.more')} onClick={() => onMore(items[0])} />
      </div>
    </div>
  );
}

function Item({ icon: Icon, label, onClick, danger }: { icon: LucideIcon; label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex h-10 min-w-12 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10px] font-medium text-fg-muted hover:bg-surface-2 hover:text-fg',
        danger && 'text-danger hover:text-danger',
      )}
    >
      <Icon className="size-4" />
      {label}
    </button>
  );
}
