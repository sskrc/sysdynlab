import { Maximize, Minus, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Tooltip } from '@/components/ui/tooltip';
import { canvasCommands } from '../canvas/commands';
import { useUI } from '../state/uiStore';

export function ZoomControls() {
  const { t } = useTranslation();
  const zoom = useUI((s) => (s.viewId ? s.viewports[s.viewId]?.zoom : 1) ?? 1);
  const btn = 'flex size-8 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-2 hover:text-fg [&_svg]:size-4';
  return (
    <div className="pointer-events-auto flex items-center gap-0.5 rounded-xl border border-border bg-surface/95 p-0.5 shadow-pop backdrop-blur">
      <Tooltip content={t('canvas.zoomOut')} shortcut="Ctrl -">
        <button className={btn} onClick={() => canvasCommands.current?.zoomOut()} aria-label={t('canvas.zoomOut')}>
          <Minus />
        </button>
      </Tooltip>
      <button
        className="h-8 min-w-12 rounded-lg px-1 text-xs font-medium text-fg-muted tabular-nums hover:bg-surface-2"
        onClick={() => canvasCommands.current?.zoomTo(1)}
        title={t('canvas.resetZoom')}
      >
        {Math.round(zoom * 100)}%
      </button>
      <Tooltip content={t('canvas.zoomIn')} shortcut="Ctrl +">
        <button className={btn} onClick={() => canvasCommands.current?.zoomIn()} aria-label={t('canvas.zoomIn')}>
          <Plus />
        </button>
      </Tooltip>
      <Tooltip content={t('canvas.fit')} shortcut="Ctrl 0">
        <button className={btn} onClick={() => canvasCommands.current?.fit()} aria-label={t('canvas.fit')}>
          <Maximize />
        </button>
      </Tooltip>
    </div>
  );
}
