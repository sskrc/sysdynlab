import { ChartLine, Hand, MousePointer2, Type } from 'lucide-react';
import type { ComponentType, SVGProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useSessionState } from '../session/hooks';
import { useUI, type Tool } from '../state/uiStore';
import { AliasIcon, AuxIcon, ConnectorIcon, FlowIcon, LoopIcon, StockIcon } from './icons';

const TOOLS: { tool: Tool; icon: ComponentType<SVGProps<SVGSVGElement>>; key: string; edit?: boolean; mouse?: boolean }[] = [
  { tool: 'select', icon: MousePointer2 as never, key: 'V' },
  // a finger drags the diagram with the select tool already
  { tool: 'hand', icon: Hand as never, key: 'H', mouse: true },
  { tool: 'stock', icon: StockIcon, key: 'S', edit: true },
  { tool: 'flow', icon: FlowIcon, key: 'F', edit: true },
  { tool: 'aux', icon: AuxIcon, key: 'A', edit: true },
  { tool: 'connector', icon: ConnectorIcon, key: 'C', edit: true },
  { tool: 'alias', icon: AliasIcon, key: 'G', edit: true },
  { tool: 'comment', icon: Type as never, key: 'T', edit: true },
  { tool: 'loop', icon: LoopIcon, key: 'L', edit: true },
  { tool: 'graph', icon: ChartLine as never, key: 'P', edit: true },
];

/** The diagram's tools: a column on the left, or a row along the bottom of a phone's screen (scrolls when it does not fit). */
export function ToolPalette({ horizontal }: { horizontal?: boolean }) {
  const { t } = useTranslation();
  const tool = useUI((s) => s.tool);
  const locked = useUI((s) => s.toolLocked);
  const readOnly = useSessionState((s) => s.readOnly);
  return (
    <div
      className={cn(
        'pointer-events-auto flex gap-0.5 rounded-2xl border border-border bg-surface/95 p-1 shadow-pop backdrop-blur',
        horizontal ? 'scrollbar-none max-w-full overflow-x-auto' : 'flex-col',
      )}
      role="toolbar"
      aria-label={t('tools.title')}
    >
      {TOOLS.filter((x) => (!readOnly || !x.edit) && !(horizontal && x.mouse)).map(({ tool: tl, icon: Icon, key, edit }, i, arr) => (
        <div key={tl} className={cn(horizontal && 'flex shrink-0 items-center')}>
          {edit && i > 0 && !arr[i - 1].edit && <div className={horizontal ? 'mx-1 h-6 w-px bg-border' : 'mx-1.5 my-1 h-px bg-border'} />}
          <Tooltip content={t(`tools.${tl}`)} side="right" shortcut={key}>
            <button
              type="button"
              aria-label={t(`tools.${tl}`)}
              aria-pressed={tool === tl}
              onClick={() => useUI.getState().setTool(tl)}
              onDoubleClick={() => useUI.getState().setTool(tl, true)}
              className={cn(
                'relative flex size-9 items-center justify-center rounded-xl text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg [&_svg]:size-[18px]',
                tool === tl && 'bg-primary text-primary-fg hover:bg-primary hover:text-primary-fg',
              )}
            >
              <Icon />
              {tool === tl && locked && <span className="absolute right-1 bottom-1 size-1.5 rounded-full bg-primary-fg" />}
            </button>
          </Tooltip>
        </div>
      ))}
    </div>
  );
}
