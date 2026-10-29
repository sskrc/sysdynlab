import * as SW from '@radix-ui/react-switch';
import * as SL from '@radix-ui/react-slider';
import * as P from '@radix-ui/react-popover';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { cn, initials } from '@/lib/utils';

export function Switch({ className, ...props }: ComponentProps<typeof SW.Root>) {
  return (
    <SW.Root
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-surface-3 transition-colors',
        'data-[state=checked]:bg-primary disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <SW.Thumb className="block size-4 translate-x-0.5 rounded-full bg-white shadow transition-transform data-[state=checked]:translate-x-[18px]" />
    </SW.Root>
  );
}

export function Slider({ className, ...props }: ComponentProps<typeof SL.Root>) {
  return (
    <SL.Root className={cn('relative flex h-5 w-full touch-none items-center select-none', className)} {...props}>
      <SL.Track className="relative h-1.5 grow overflow-hidden rounded-full bg-surface-3">
        <SL.Range className="absolute h-full bg-primary" />
      </SL.Track>
      <SL.Thumb className="block size-4 rounded-full border-2 border-primary bg-surface shadow focus:outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)]" />
    </SL.Root>
  );
}

export const Popover = P.Root;
export const PopoverTrigger = P.Trigger;
export const PopoverAnchor = P.Anchor;
export function PopoverContent({ className, sideOffset = 6, ...props }: ComponentProps<typeof P.Content>) {
  return (
    <P.Portal>
      <P.Content
        sideOffset={sideOffset}
        className={cn('z-50 max-w-[calc(100vw-16px)] rounded-xl border border-border bg-surface p-3 text-sm shadow-pop outline-none', className)}
        {...props}
      />
    </P.Portal>
  );
}

export function Badge({
  children,
  tone = 'neutral',
  className,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'primary' | 'danger' | 'warning' | 'success';
  className?: string;
}) {
  const tones = {
    neutral: 'bg-surface-3 text-fg-muted',
    primary: 'bg-primary-soft text-primary',
    danger: 'bg-danger-soft text-danger',
    warning: 'bg-warning-soft text-[color-mix(in_oklch,var(--warning)_70%,var(--fg))]',
    success: 'bg-success-soft text-success',
  };
  return (
    <span
      className={cn(
        'inline-flex h-5 items-center gap-1 rounded-full px-2 text-[11px] font-medium whitespace-nowrap',
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Round user avatar: the profile picture (https only) if there is one, otherwise initials on the user's color. */
export function Avatar({
  name,
  color,
  src,
  size = 28,
  className,
  ring,
}: {
  name: string;
  color: string;
  src?: string | null;
  size?: number;
  className?: string;
  ring?: boolean;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const showImage = !!src && src.startsWith('https://') && failed !== src;
  return (
    <span
      title={name}
      className={cn(
        'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold text-white select-none',
        ring && 'ring-2 ring-surface',
        className,
      )}
      style={{ width: size, height: size, background: color, fontSize: Math.round(size * 0.38) }}
    >
      {showImage ? (
        <img
          src={src}
          alt=""
          className="size-full object-cover"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => setFailed(src)}
        />
      ) : (
        initials(name)
      )}
    </span>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg className={cn('size-4 animate-spin text-current', className)} viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.2" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-border bg-surface-2 px-1 font-mono text-[10px] text-fg-muted">
      {children}
    </kbd>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center px-6 py-10 text-center', className)}>
      {icon && <div className="mb-3 text-fg-subtle [&_svg]:size-8">{icon}</div>}
      <div className="text-sm font-medium text-fg">{title}</div>
      {description && <div className="mt-1 max-w-sm text-xs text-fg-muted">{description}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  className,
  size = 'md',
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode; title?: string }[];
  className?: string;
  size?: 'sm' | 'md';
}) {
  return (
    <div className={cn('inline-flex rounded-lg bg-surface-3 p-0.5', className)} role="radiogroup">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cn(
            'inline-flex items-center justify-center gap-1 rounded-md font-medium text-fg-muted transition-colors [&_svg]:size-3.5',
            size === 'sm' ? 'h-6 px-2 text-[11px]' : 'h-7 px-3 text-xs',
            value === o.value ? 'bg-surface text-fg shadow-sm' : 'hover:text-fg',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
