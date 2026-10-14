import { Layers, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { canonicalName, newId, type Dimension } from '@webvensim/model';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/misc';
import { cn } from '@/lib/utils';
import { useEditor, useModel, useSessionState } from '../session/hooks';

/** Expands "a, b, (x1-x3)" into ["a", "b", "x1", "x2", "x3"]. */
export function parseElementList(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(',')) {
    const part = raw.trim();
    if (!part) continue;
    const m = /^\(\s*([^\d\s]*?)(\d+)\s*-\s*\1?(\d+)\s*\)$/.exec(part) ?? /^\(\s*(\D*?)(\d+)\s*-\s*\D*?(\d+)\s*\)$/.exec(part);
    if (m) {
      const prefix = m[1];
      const a = Number(m[2]);
      const b = Number(m[3]);
      const step = a <= b ? 1 : -1;
      for (let i = a; step > 0 ? i <= b : i >= b; i += step) out.push(`${prefix}${i}`);
    } else out.push(part);
  }
  return out;
}

export function DimensionsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { t } = useTranslation();
  const { actions } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  const dims = useModel((m) => m.dimensions);
  const list = Object.values(dims).sort((a, b) => a.name.localeCompare(b.name));
  const [selected, setSelected] = useState<string | null>(null);
  const current = selected ? dims[selected] : list[0];

  const add = () => {
    const names = new Set(list.map((d) => canonicalName(d.name)));
    let n = 1;
    while (names.has(canonicalName(`Dim${n}`))) n++;
    const d: Dimension = { id: newId('d'), name: `Dim${n}`, elements: ['a', 'b', 'c'] };
    actions.saveDimension(d);
    setSelected(d.id);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('dims.title')} description={t('dims.description')} size="lg">
      <div className="flex min-h-[320px] gap-4">
        <div className="w-48 shrink-0 space-y-1">
          {list.map((d) => (
            <button
              key={d.id}
              onClick={() => setSelected(d.id)}
              className={cn(
                'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm',
                current?.id === d.id ? 'bg-primary-soft text-primary' : 'hover:bg-surface-2',
              )}
            >
              <Layers className="size-3.5 shrink-0" />
              <span className="truncate">{d.name}</span>
              <span className="ml-auto text-xs text-fg-subtle">{d.elements.length}</span>
            </button>
          ))}
          {!readOnly && (
            <Button variant="ghost" size="sm" className="w-full justify-start" onClick={add}>
              <Plus />
              {t('dims.add')}
            </Button>
          )}
        </div>
        <div className="min-w-0 flex-1 border-l border-border pl-4">
          {current ? (
            <DimensionEditor key={current.id} dim={current} readOnly={readOnly} allDims={list} onDelete={() => setSelected(null)} />
          ) : (
            <EmptyState icon={<Layers />} title={t('dims.empty')} description={t('dims.emptyHint')} />
          )}
        </div>
      </div>
    </Dialog>
  );
}

function DimensionEditor({ dim, readOnly, allDims, onDelete }: { dim: Dimension; readOnly: boolean; allDims: Dimension[]; onDelete: () => void }) {
  const { t } = useTranslation();
  const { actions } = useEditor();
  const [name, setName] = useState(dim.name);
  const [elements, setElements] = useState(dim.elements.join(', '));
  const [mapTo, setMapTo] = useState((dim.mappings ?? []).map((m) => m.to).join(', '));
  useEffect(() => {
    setName(dim.name);
    setElements(dim.elements.join(', '));
    setMapTo((dim.mappings ?? []).map((m) => m.to).join(', '));
  }, [dim]);
  const saveName = () => {
    if (name.trim() === dim.name) return;
    const r = actions.renameDimension(dim.id, name);
    if (!r.ok) {
      toast.error(t(r.reason ?? 'names.invalid'));
      setName(dim.name);
    }
  };
  const save = () => {
    const els = parseElementList(elements);
    const mappings = mapTo
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((to) => ({ to, elements: dim.mappings?.find((m) => m.to === to)?.elements }));
    actions.saveDimension({ ...dim, elements: els, mappings: mappings.length ? mappings : undefined });
  };
  const subranges = allDims.filter((d) => d.id !== dim.id && d.elements.every((e) => dim.elements.includes(e)));
  return (
    <div className="space-y-4">
      <Field label={t('dims.name')}>
        <Input value={name} disabled={readOnly} onChange={(e) => setName(e.target.value)} onBlur={saveName} onKeyDown={(e) => e.key === 'Enter' && saveName()} />
      </Field>
      <Field label={t('dims.elements')} hint={t('dims.elementsHint')}>
        <Input value={elements} disabled={readOnly} onChange={(e) => setElements(e.target.value)} onBlur={save} />
      </Field>
      <div className="flex flex-wrap gap-1.5">
        {parseElementList(elements).map((e) => (
          <span key={e} className="rounded-md bg-surface-3 px-2 py-0.5 font-mono text-xs">
            {e}
          </span>
        ))}
      </div>
      <Field label={t('dims.mapsTo')} hint={t('dims.mapsToHint')}>
        <Input value={mapTo} disabled={readOnly} onChange={(e) => setMapTo(e.target.value)} onBlur={save} />
      </Field>
      {subranges.length > 0 && (
        <p className="text-xs text-fg-muted">
          {t('dims.subranges')}: {subranges.map((d) => d.name).join(', ')}
        </p>
      )}
      <p className="text-xs text-fg-subtle">{t('dims.usage', { name: dim.name })}</p>
      {!readOnly && (
        <Button
          variant="ghost"
          size="sm"
          className="text-danger"
          onClick={() => {
            actions.deleteDimension(dim.id);
            onDelete();
          }}
        >
          <Trash2 />
          {t('dims.delete')}
        </Button>
      )}
    </div>
  );
}
