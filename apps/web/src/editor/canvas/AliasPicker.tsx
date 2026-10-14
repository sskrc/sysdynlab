import { Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useActions, useModel } from '../session/hooks';
import { useUI, type Viewport } from '../state/uiStore';
import { VariableKindIcon } from '../inspector/VariableKindIcon';

/** Lets the user choose which variable a new shadow (alias) element shows. */
export function AliasPicker({ viewId, at, viewport }: { viewId: string; at: { x: number; y: number }; viewport: Viewport }) {
  const { t } = useTranslation();
  const actions = useActions();
  const variables = useModel((m) => m.variables);
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return Object.values(variables)
      .filter((v) => !s || v.name.toLowerCase().includes(s))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 200);
  }, [variables, q]);
  const close = () => useUI.getState().set({ aliasPicker: null });
  const pick = (varId: string) => {
    const id = actions.createAlias(viewId, varId, at.x, at.y);
    useUI.getState().select([id]);
    close();
    if (!useUI.getState().toolLocked) useUI.getState().setTool('select');
  };
  return (
    <div
      className="absolute z-30 w-64 rounded-xl border border-border bg-surface p-2 shadow-pop"
      style={{ left: viewport.x + at.x * viewport.zoom, top: viewport.y + at.y * viewport.zoom }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="relative mb-1.5">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle" />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') close();
            if (e.key === 'Enter' && list[0]) pick(list[0].id);
          }}
          placeholder={t('canvas.aliasSearch')}
          className="h-8 w-full rounded-lg border border-border bg-surface-2 pr-2 pl-8 text-xs outline-none focus:border-primary"
        />
      </div>
      <div className="scrollbar-thin max-h-64 overflow-auto">
        {list.length === 0 && <div className="px-2 py-3 text-center text-xs text-fg-subtle">{t('common.noResults')}</div>}
        {list.map((v) => (
          <button
            key={v.id}
            onClick={() => pick(v.id)}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-surface-2"
          >
            <VariableKindIcon kind={v.kind} />
            <span className="truncate">{v.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
