import * as TB from '@radix-ui/react-tabs';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export const Tabs = TB.Root;
export const TabsContent = TB.Content;

export function TabsList({ className, ...props }: ComponentProps<typeof TB.List>) {
  return <TB.List className={cn('scrollbar-none flex items-center gap-0.5 overflow-x-auto', className)} {...props} />;
}

export function TabsTrigger({ className, ...props }: ComponentProps<typeof TB.Trigger>) {
  return (
    <TB.Trigger
      className={cn(
        'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap text-fg-muted transition-colors',
        'hover:text-fg data-[state=active]:bg-surface-3 data-[state=active]:text-fg [&_svg]:size-3.5',
        className,
      )}
      {...props}
    />
  );
}
