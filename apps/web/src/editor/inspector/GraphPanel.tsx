import { ChartLine, Table2, Trash2, X } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { canonicalName, type GraphElement } from '@sysdynlab/model';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { SegmentedControl, Switch } from '@/components/ui/misc';
import { useEditor, useModel, useSessionState } from '../session/hooks';
import { useUI } from '../state/uiStore';
import { VariablePicker } from '../results/ResultsPanel';
import { Section } from './VariablePanel';

/** Settings of a graph/table placed on the diagram. */
export function GraphPanel({ el }: { el: GraphElement }) {
  const { t } = useTranslation();
  const { actions } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  const variables = useModel((m) => m.variables);
  const [title, setTitle] = useState(el.title ?? '');
  useEffect(() => setTitle(el.title ?? ''), [el.title]);
  const update = (patch: Partial<GraphElement>) => actions.updateElement(el.id, patch);
  const byName = new Map(Object.values(variables).map((v) => [canonicalName(v.name), v.id]));
  const selectedIds = el.series.map((s) => byName.get(canonicalName(s.replace(/\[.*$/, '')))).filter(Boolean) as string[];
  const xAxisField = useId();
  const xAxisId = el.xAxis ? byName.get(canonicalName(el.xAxis)) : undefined;
  const xAxisOptions = useMemo(
    () =>
      Object.values(variables)
        .filter((v) => v.kind !== 'lookup' && !v.subscripts?.length)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [variables],
  );

  const numberField = (key: 'yMin' | 'yMax', label: string) => (
    <Field label={label}>
      <Input
        key={`${key}-${el[key]}`}
        defaultValue={el[key] ?? ''}
        disabled={readOnly}
        placeholder={t('graphEl.auto')}
        className="h-8 text-xs"
        onBlur={(e) => {
          const raw = e.target.value.trim();
          const n = raw === '' ? undefined : Number(raw);
          if (n === undefined || Number.isFinite(n)) update({ [key]: n } as Partial<GraphElement>);
        }}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    </Field>
  );

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2 text-base font-semibold">
        {el.display === 'table' ? <Table2 className="size-4 text-fg-subtle" /> : <ChartLine className="size-4 text-fg-subtle" />}
        {t('graphEl.heading')}
      </div>
      <Field label={t('graphEl.title')}>
        <Input
          value={title}
          disabled={readOnly}
          placeholder={t('graphEl.titlePlaceholder')}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title !== (el.title ?? '') && update({ title: title.trim() || undefined })}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      </Field>
      <SegmentedControl
        value={el.display}
        onChange={(display) => !readOnly && update({ display })}
        options={[
          { value: 'graph', label: <><ChartLine />{t('graphEl.graph')}</> },
          { value: 'table', label: <><Table2 />{t('graphEl.table')}</> },
        ]}
      />
      <Section title={t('graphEl.variables')}>
        <div className="flex flex-wrap items-center gap-1.5">
          {el.series.map((s) => (
            <span key={s} className="inline-flex h-6 items-center gap-1 rounded-md bg-surface-2 pr-1 pl-2 text-xs">
              {s}
              {!readOnly && (
                <button
                  className="text-fg-subtle hover:text-fg"
                  onClick={() => update({ series: el.series.filter((x) => x !== s) })}
                  aria-label={t('common.remove')}
                >
                  <X className="size-3" />
                </button>
              )}
            </span>
          ))}
          {!readOnly && (
            <VariablePicker
              exclude={selectedIds}
              onPick={(id) => {
                const name = variables[id]?.name;
                if (name) update({ series: [...el.series, name] });
              }}
            />
          )}
        </div>
        {!el.series.length && <p className="mt-1.5 text-xs text-fg-subtle">{t('canvas.graphEmpty')}</p>}
      </Section>
      {el.display === 'graph' && (
        <>
          <Field label={t('graphEl.xAxis')} htmlFor={xAxisField}>
            <select
              id={xAxisField}
              value={xAxisId ?? (el.xAxis ? '?' : '')}
              disabled={readOnly}
              onChange={(e) => update({ xAxis: e.target.value ? variables[e.target.value]?.name : undefined })}
              className="h-8 w-full rounded-lg border border-border bg-surface px-2 text-xs"
            >
              <option value="">{t('graphEl.time')}</option>
              {!xAxisId && el.xAxis && <option value="?">{el.xAxis}</option>}
              {xAxisOptions.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            {numberField('yMin', t('graphEl.yMin'))}
            {numberField('yMax', t('graphEl.yMax'))}
          </div>
        </>
      )}
      <div className="flex items-center justify-between">
        <span className="text-sm">{t('graphEl.showCompared')}</span>
        <Switch checked={!!el.showCompared} disabled={readOnly} onCheckedChange={(v) => update({ showCompared: v || undefined })} />
      </div>
      <p className="text-xs text-fg-subtle">{t('graphEl.hint')}</p>
      {!readOnly && (
        <Button
          variant="ghost"
          size="sm"
          className="text-danger"
          onClick={() => {
            actions.deleteItems([el.id]);
            useUI.getState().select([]);
          }}
        >
          <Trash2 />
          {t('common.delete')}
        </Button>
      )}
    </div>
  );
}
