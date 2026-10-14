import { Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { listFunctions, type FunctionCategory } from '@webvensim/engine';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { cn } from '@/lib/utils';
import { currentLanguage } from '@/i18n';

const ORDER: FunctionCategory[] = ['math', 'logic', 'time', 'stock', 'delay', 'lookup', 'random', 'array', 'other'];

/** Searchable reference of every function the engine supports (incl. plugins). */
export function FunctionsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<FunctionCategory | 'all'>('all');
  const lang = currentLanguage();
  const fns = useMemo(() => (open ? listFunctions() : []), [open]);
  const list = fns
    .filter((f) => cat === 'all' || f.category === cat)
    .filter((f) => {
      const s = q.trim().toLowerCase();
      if (!s) return true;
      return f.name.toLowerCase().includes(s) || (f.description[lang] ?? f.description.en).toLowerCase().includes(s);
    })
    .sort((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category) || a.name.localeCompare(b.name));
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('functions.title')} description={t('functions.description')} size="xl">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-64">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle" />
            <Input data-autofocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('functions.search')} className="h-8 pl-8 text-xs" />
          </div>
          {(['all', ...ORDER] as const).map((c) => (
            <button
              key={c}
              onClick={() => setCat(c)}
              className={cn(
                'h-7 rounded-md px-2 text-xs font-medium',
                cat === c ? 'bg-primary-soft text-primary' : 'text-fg-muted hover:bg-surface-2',
              )}
            >
              {t(`functions.categories.${c}`)}
            </button>
          ))}
        </div>
        <div className="divide-y divide-border rounded-xl border border-border">
          {list.map((f) => (
            <div key={f.name} className="px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <code className="font-mono text-[13px] font-semibold text-primary">{f.signature}</code>
                <Badge>{t(`functions.categories.${f.category}`)}</Badge>
                {f.stateful && <Badge tone="warning">{t('functions.stateful')}</Badge>}
                {!f.builtin && <Badge tone="primary">{t('functions.plugin')}</Badge>}
              </div>
              <p className="mt-1 text-sm text-fg-muted">{f.description[lang] ?? f.description.en}</p>
            </div>
          ))}
          {list.length === 0 && <div className="px-3 py-6 text-center text-sm text-fg-subtle">{t('common.noResults')}</div>}
        </div>
      </div>
    </Dialog>
  );
}
