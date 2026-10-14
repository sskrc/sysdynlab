import * as S from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function Select<T extends string>({
  value,
  onValueChange,
  options,
  className,
  placeholder,
  disabled,
  size = 'md',
}: {
  value: T | undefined;
  onValueChange: (v: T) => void;
  options: { value: T; label: ReactNode }[];
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
}) {
  return (
    <S.Root value={value} onValueChange={(v) => onValueChange(v as T)} disabled={disabled}>
      <S.Trigger
        className={cn(
          'inline-flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 text-fg',
          'focus:border-primary focus:shadow-[0_0_0_3px_var(--ring)] focus:outline-none disabled:opacity-60',
          size === 'sm' ? 'h-7 text-xs' : 'h-9 text-sm',
          className,
        )}
      >
        <S.Value placeholder={placeholder} />
        <S.Icon>
          <ChevronDown className="size-4 text-fg-subtle" />
        </S.Icon>
      </S.Trigger>
      <S.Portal>
        <S.Content
          position="popper"
          sideOffset={4}
          className="z-[70] max-h-72 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-xl border border-border bg-surface p-1 shadow-pop"
        >
          <S.Viewport>
            {options.map((o) => (
              <S.Item
                key={o.value}
                value={o.value}
                className="relative flex cursor-default items-center rounded-lg py-1.5 pr-2.5 pl-8 text-sm outline-none select-none data-[highlighted]:bg-surface-2"
              >
                <S.ItemIndicator className="absolute left-2.5">
                  <Check className="size-4 text-primary" />
                </S.ItemIndicator>
                <S.ItemText>{o.label}</S.ItemText>
              </S.Item>
            ))}
          </S.Viewport>
        </S.Content>
      </S.Portal>
    </S.Root>
  );
}
