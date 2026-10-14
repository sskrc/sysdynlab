import { cn } from '@/lib/utils';

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn('size-7', className)} aria-hidden>
      <rect width="32" height="32" rx="8" fill="var(--primary)" />
      <rect x="5" y="9" width="10" height="14" rx="2" fill="#fff" />
      <path d="M15 16h9" stroke="#fff" strokeWidth="3" />
      <path d="M22 12l5 4-5 4z" fill="#fff" />
      <circle cx="19" cy="16" r="2.6" fill="var(--primary)" stroke="#fff" strokeWidth="1.6" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2 font-semibold tracking-tight', className)}>
      <LogoMark />
      <span className="text-[15px]">
        Web<span className="text-primary">Vensim</span>
      </span>
    </span>
  );
}
