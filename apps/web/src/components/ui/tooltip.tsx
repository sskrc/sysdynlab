import * as T from '@radix-ui/react-tooltip';
import type { ReactNode } from 'react';
import { useCoarsePointer } from '@/lib/media';
import { cn } from '@/lib/utils';

export const TooltipProvider = T.Provider;

export function Tooltip({
  content,
  children,
  side = 'top',
  shortcut,
  className,
}: {
  content: ReactNode;
  children: ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  shortcut?: string;
  className?: string;
}) {
  // a finger cannot hover; a tooltip would only pop up when a closed menu gives the focus back
  const coarse = useCoarsePointer();
  if (!content || coarse) return <>{children}</>;
  return (
    <T.Root>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content
          side={side}
          sideOffset={6}
          className={cn(
            'z-[60] flex max-w-xs items-center gap-2 rounded-md bg-fg px-2 py-1 text-xs text-bg shadow-pop',
            className,
          )}
        >
          {content}
          {shortcut && (
            <span className="rounded border border-white/20 px-1 font-mono text-[10px] opacity-80">{shortcut}</span>
          )}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
}
