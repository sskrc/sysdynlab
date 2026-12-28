import { GraduationCap, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/misc';
import { useCompact } from '@/lib/media';
import { cn } from '@/lib/utils';
import { useSessionState } from './session/hooks';

const KEY = 'sdl-onboarding-done';
const STEPS = ['stocks', 'variables', 'equations', 'simulate', 'share'] as const;
/** Steps that tell a phone's user something else (no keyboard, tools below, sheets instead of panels). */
const TOUCH_BODY = new Set<string>(['stocks', 'variables', 'equations']);
const KEYS: Record<(typeof STEPS)[number], string[]> = {
  stocks: ['S', 'F'],
  variables: ['A', 'C'],
  equations: ['Ctrl', 'Enter'],
  simulate: [],
  share: [],
};

function done(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return true;
  }
}

/** Small dismissible step-by-step introduction shown to first-time editors. */
export function Onboarding({ className }: { className?: string }) {
  const { t } = useTranslation();
  const readOnly = useSessionState((s) => s.readOnly);
  const compact = useCompact();
  const [open, setOpen] = useState(() => !done());
  const [step, setStep] = useState(0);
  if (!open || readOnly) return null;
  const close = () => {
    try {
      localStorage.setItem(KEY, '1');
    } catch {
      /* ignore */
    }
    setOpen(false);
  };
  const id = STEPS[step];
  return (
    <div
      className={cn('scrollbar-thin pointer-events-auto max-h-full w-80 max-w-full overflow-y-auto rounded-2xl border border-border bg-surface p-4 shadow-pop', className)}
      style={{ animation: 'popIn 160ms ease-out' }}
      role="dialog"
      aria-label={t('tour.title')}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-medium text-primary">
          <GraduationCap className="size-4" />
          {t('tour.title')} · {step + 1}/{STEPS.length}
        </div>
        <button className="-mt-1 -mr-1 rounded-md p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg" onClick={close} aria-label={t('tour.skip')}>
          <X className="size-4" />
        </button>
      </div>
      <h3 className="mt-2 text-sm font-semibold">{t(`tour.${id}.title`)}</h3>
      <p className="mt-1 text-xs leading-relaxed text-fg-muted">{t(compact && TOUCH_BODY.has(id) ? `tour.${id}.bodyTouch` : `tour.${id}.body`)}</p>
      {KEYS[id].length > 0 && !compact && (
        <div className="mt-2 flex gap-1">
          {KEYS[id].map((k) => (
            <Kbd key={k}>{k}</Kbd>
          ))}
        </div>
      )}
      <div className="mt-3 flex items-center justify-between">
        <div className="flex gap-1">
          {STEPS.map((s, i) => (
            <span key={s} className={cn('size-1.5 rounded-full', i === step ? 'bg-primary' : 'bg-surface-3')} />
          ))}
        </div>
        <div className="flex gap-1.5">
          {step > 0 && (
            <Button size="sm" variant="ghost" onClick={() => setStep(step - 1)}>
              {t('tour.back')}
            </Button>
          )}
          {step < STEPS.length - 1 ? (
            <Button size="sm" variant="primary" onClick={() => setStep(step + 1)}>
              {t('tour.next')}
            </Button>
          ) : (
            <Button size="sm" variant="primary" onClick={close}>
              {t('tour.finish')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
