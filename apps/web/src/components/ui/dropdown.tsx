import * as DM from '@radix-ui/react-dropdown-menu';
import { Check, ChevronRight } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/utils';

export const DropdownMenu = DM.Root;
export const DropdownTrigger = DM.Trigger;
export const DropdownSub = DM.Sub;
export const DropdownRadioGroup = DM.RadioGroup;

const contentCls =
  'z-50 max-h-[var(--radix-dropdown-menu-content-available-height)] max-w-[calc(100vw-16px)] min-w-[200px] overflow-y-auto rounded-xl border border-border bg-surface p-1 text-sm text-fg shadow-pop outline-none';

export function DropdownContent({ className, sideOffset = 6, ...props }: ComponentProps<typeof DM.Content>) {
  return (
    <DM.Portal>
      <DM.Content sideOffset={sideOffset} className={cn(contentCls, className)} {...props} />
    </DM.Portal>
  );
}

const itemCls =
  'relative flex cursor-default items-center gap-2 rounded-lg px-2.5 py-1.5 outline-none select-none pointer-coarse:py-2.5 data-[disabled]:opacity-50 data-[highlighted]:bg-surface-2 [&_svg]:size-4 [&_svg]:text-fg-muted';

export function DropdownItem({
  className,
  shortcut,
  danger,
  children,
  ...props
}: ComponentProps<typeof DM.Item> & { shortcut?: string; danger?: boolean }) {
  return (
    <DM.Item className={cn(itemCls, danger && 'text-danger [&_svg]:text-danger', className)} {...props}>
      {children}
      {shortcut && <span className="ml-auto pl-4 text-xs text-fg-subtle pointer-coarse:hidden">{shortcut}</span>}
    </DM.Item>
  );
}

export function DropdownCheckboxItem({ className, children, ...props }: ComponentProps<typeof DM.CheckboxItem>) {
  return (
    <DM.CheckboxItem className={cn(itemCls, 'pl-8', className)} {...props}>
      <DM.ItemIndicator className="absolute left-2.5">
        <Check />
      </DM.ItemIndicator>
      {children}
    </DM.CheckboxItem>
  );
}

export function DropdownRadioItem({ className, children, ...props }: ComponentProps<typeof DM.RadioItem>) {
  return (
    <DM.RadioItem className={cn(itemCls, 'pl-8', className)} {...props}>
      <DM.ItemIndicator className="absolute left-2.5">
        <Check />
      </DM.ItemIndicator>
      {children}
    </DM.RadioItem>
  );
}

export function DropdownSubTrigger({ className, children, ...props }: ComponentProps<typeof DM.SubTrigger>) {
  return (
    <DM.SubTrigger className={cn(itemCls, 'data-[state=open]:bg-surface-2', className)} {...props}>
      {children}
      <ChevronRight className="ml-auto" />
    </DM.SubTrigger>
  );
}

export function DropdownSubContent({ className, ...props }: ComponentProps<typeof DM.SubContent>) {
  return (
    <DM.Portal>
      <DM.SubContent className={cn(contentCls, className)} {...props} />
    </DM.Portal>
  );
}

export function DropdownSeparator() {
  return <DM.Separator className="my-1 h-px bg-border" />;
}

export function DropdownLabel({ children }: { children: ReactNode }) {
  return <DM.Label className="px-2.5 pt-1.5 pb-1 text-xs font-medium text-fg-subtle">{children}</DM.Label>;
}
