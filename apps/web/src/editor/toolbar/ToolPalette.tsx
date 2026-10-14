import { ChartLine, Hand, MousePointer2, Type } from 'lucide-react';
import type { ComponentType, SVGProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useSessionState } from '../session/hooks';
import { useUI, type Tool } from '../state/uiStore';
import { AliasIcon, AuxIcon, ConnectorIcon, FlowIcon, LoopIcon, StockIcon } from './icons';

const TOOLS: { tool: Tool; icon: ComponentType<SVGProps<SVGSVGElement>>; key: string; edit?: boolean }[] = [
  { tool: 'select', icon: MousePointer2 as never, key: 'V' },
  { tool: 'hand', icon: Hand as never, key: 'H' },
  { tool: 'stock', icon: StockIcon, key: 'S', edit: true },
  { tool: 'flow', icon: FlowIcon, key: 'F', edit: true },
  { tool: 'aux', icon: AuxIcon, key: 'A', edit: true },
  { tool: 'connector', icon: ConnectorIcon, key: 'C', edit: true },
  { tool: 'alias', icon: AliasIcon, key: 'G', edit: true },
  { tool: 'comment', icon: Type as never, key: 'T', edit: true },
  { tool: 'loop', icon: LoopIcon, key: 'L', edit: true },
  { tool: 'graph', icon: ChartLine as never, key: 'P', edit: true },
];

export function ToolPalette() {
  const { t } = useTranslation();
  const tool = useUI((s) => s.tool);
  const locked = useUI((s) => s.toolLocked);
  const readOnly = useSessionState((s) => s.readOnly);
  return (
    <div className="pointer-events-auto flex flex-col gap-0.5 rounded-2xl border border-border bg-surface/95 p-1 shadow-pop backdrop-blur">
      {TOOLS.filter((x) => !readOnly || !x.edit).map(({ tool: tl, icon: Icon, key, edit }, i, arr) => (
        <div key={tl}>
          {edit && i > 0 && !arr[i - 1].edit && <div className="mx-1.5 my-1 h-px bg-border" />}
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
