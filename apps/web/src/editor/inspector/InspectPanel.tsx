import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  Bold,
  Italic,
  MousePointerClick,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Connector, LabelPosition, Polarity, SketchElement } from '@sysdynlab/model';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/input';
import { EmptyState, SegmentedControl, Switch } from '@/components/ui/misc';
import { Tooltip } from '@/components/ui/tooltip';
import { useEditor, useModel, useSessionState } from '../session/hooks';
import { useUI } from '../state/uiStore';
import { VariablePanel, Section } from './VariablePanel';
import { GraphPanel } from './GraphPanel';

export function InspectPanel() {
  const { t } = useTranslation();
  const selection = useUI((s) => s.selection);
  const element = useModel((m) => (selection.length === 1 ? m.elements[selection[0]] : undefined));
  const connector = useModel((m) => (selection.length === 1 ? m.connectors[selection[0]] : undefined));

  if (selection.length === 0) {
    return <EmptyState icon={<MousePointerClick />} title={t('inspector.nothingSelected')} description={t('inspector.nothingSelectedHint')} />;
  }
  if (selection.length > 1) return <MultiPanel ids={selection} />;
  if (connector) return <ConnectorPanel c={connector} />;
  if (!element) return null;
  if (element.type === 'graph') return <GraphPanel el={element} />;
  if ('varId' in element && element.type !== 'alias') {
    return (
      <div className="space-y-5">
        <VariablePanel key={element.varId} varId={element.varId} elementId={element.id} />
        <Appearance el={element} />
      </div>
    );
  }
  if (element.type === 'alias') {
    return (
      <div className="space-y-5">
        <p className="rounded-lg bg-surface-2 px-3 py-2 text-xs text-fg-muted">{t('inspector.aliasHint')}</p>
        <VariablePanel key={element.varId} varId={element.varId} elementId={element.id} />
        <Appearance el={element} />
      </div>
    );
  }
  return <Appearance el={element} standalone />;
}

function Appearance({ el, standalone }: { el: SketchElement; standalone?: boolean }) {
  const { t } = useTranslation();
  const { actions } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  if (el.type === 'cloud') {
    return <p className="text-sm text-fg-muted">{t('inspector.cloudHint')}</p>;
  }
  const style = el.style ?? {};
  const setStyle = (patch: Partial<NonNullable<SketchElement['style']>>) => {
    const next = { ...style, ...patch };
    const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined && v !== false && v !== ''));
    actions.updateElement(el.id, { style: Object.keys(clean).length ? clean : undefined });
  };
  const content = (
    <div className="space-y-3">
      {(el.type === 'stock' || el.type === 'flow') && (
        <Field label={t('inspector.labelPosition')}>
          <SegmentedControl<LabelPosition>
            size="sm"
            value={el.labelPos ?? (el.type === 'stock' ? 'center' : 'bottom')}
            onChange={(p) => !readOnly && actions.updateElement(el.id, { labelPos: p })}
            options={(['center', 'top', 'bottom', 'left', 'right'] as LabelPosition[])
              .filter((p) => el.type === 'stock' || p !== 'center')
              .map((p) => ({ value: p, label: t(`inspector.pos.${p}`) }))}
          />
        </Field>
      )}
      {el.type === 'comment' && (
        <Field label={t('inspector.commentShape')}>
          <SegmentedControl
            size="sm"
            value={el.shape ?? 'none'}
            onChange={(s) => !readOnly && actions.updateElement(el.id, { shape: s })}
            options={(['none', 'box', 'loop-cw', 'loop-ccw'] as const).map((s) => ({ value: s, label: t(`ctx.commentShape.${s}`) }))}
          />
        </Field>
      )}
      {el.type === 'aux' && (
        <Field label={t('inspector.shape')}>
          <SegmentedControl
            size="sm"
            value={el.shape ?? 'none'}
            onChange={(s) => !readOnly && actions.updateElement(el.id, { shape: s })}
            options={(['none', 'circle', 'box', 'diamond'] as const).map((s) => ({ value: s, label: t(`ctx.shape.${s}`) }))}
          />
        </Field>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Tooltip content={t('inspector.bold')}>
          <Button size="icon-sm" variant="outline" active={!!style.bold} disabled={readOnly} onClick={() => setStyle({ bold: !style.bold || undefined })}>
            <Bold />
          </Button>
        </Tooltip>
        <Tooltip content={t('inspector.italic')}>
          <Button size="icon-sm" variant="outline" active={!!style.italic} disabled={readOnly} onClick={() => setStyle({ italic: !style.italic || undefined })}>
            <Italic />
          </Button>
        </Tooltip>
        <select
          className="h-7 rounded-md border border-border bg-surface px-1.5 text-xs"
          value={style.fontSize ?? 12}
          disabled={readOnly}
          onChange={(e) => setStyle({ fontSize: Number(e.target.value) === 12 ? undefined : Number(e.target.value) })}
        >
          {[9, 10, 11, 12, 14, 16, 18, 20, 24, 28].map((s) => (
            <option key={s} value={s}>
              {s}px
            </option>
          ))}
        </select>
        <ColorSwatch label={t('inspector.color')} value={style.color} disabled={readOnly} onChange={(c) => setStyle({ color: c })} />
        {(el.type === 'stock' || el.type === 'comment' || el.type === 'aux') && (
          <ColorSwatch fill label={t('inspector.fill')} value={style.fill} disabled={readOnly} onChange={(c) => setStyle({ fill: c })} />
        )}
      </div>
    </div>
  );
  return standalone ? content : <Section title={t('inspector.appearance')}>{content}</Section>;
}

const PALETTE = ['#1e293b', '#2563eb', '#16a34a', '#dc2626', '#d97706', '#7c3aed', '#db2777', '#0891b2', '#64748b'];
const FILLS = ['#eff6ff', '#f0fdf4', '#fef2f2', '#fffbeb', '#f5f3ff', '#fdf2f8', '#ecfeff', '#f8fafc'];

function ColorSwatch({
  label,
  value,
  onChange,
  disabled,
  fill,
}: {
  label: string;
  value?: string;
  onChange: (c: string | undefined) => void;
  disabled?: boolean;
  fill?: boolean;
}) {
  const palette = fill ? FILLS : PALETTE;
  return (
    <div className="flex items-center gap-1" title={label}>
      <span className="text-[11px] text-fg-subtle">{label}</span>
      {palette.map((c) => (
        <button
          key={c}
          disabled={disabled}
          onClick={() => onChange(value === c ? undefined : c)}
          className="size-4 rounded-full border border-border"
          style={{ background: c, outline: value === c ? '2px solid var(--primary)' : undefined, outlineOffset: 1 }}
          aria-label={c}
        />
      ))}
    </div>
  );
}

function ConnectorPanel({ c }: { c: Connector }) {
  const { t } = useTranslation();
  const { actions } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  const names = useModel((m) => {
    const a = m.elements[c.from];
    const b = m.elements[c.to];
    const n = (e: SketchElement | undefined) => (e && 'varId' in e ? m.variables[e.varId]?.name : undefined) ?? '?';
    return [n(a), n(b)];
  });
  return (
    <div className="space-y-5">
      <div>
        <div className="text-xs font-medium text-fg-muted">{t('inspector.connector')}</div>
        <div className="mt-1 text-sm font-semibold">
          {names[0]} → {names[1]}
        </div>
      </div>
      <Field label={t('inspector.polarity')}>
        <SegmentedControl<Polarity>
          value={c.polarity ?? ''}
          onChange={(p) => !readOnly && actions.updateConnector(c.id, { polarity: p || undefined })}
          options={[
            { value: '+', label: '+' },
            { value: '-', label: '−' },
            { value: '?', label: '?' },
            { value: '', label: t('inspector.none') },
          ]}
        />
      </Field>
      <div className="flex items-center justify-between">
        <span className="text-sm">{t('ctx.delayMark')}</span>
        <Switch checked={!!c.delay} disabled={readOnly} onCheckedChange={(v) => actions.updateConnector(c.id, { delay: v || undefined })} />
      </div>
      <div className="flex items-center justify-between">
        <span className="text-sm">{t('inspector.dashed')}</span>
        <Switch checked={!!c.dashed} disabled={readOnly} onCheckedChange={(v) => actions.updateConnector(c.id, { dashed: v || undefined })} />
      </div>
      <ColorSwatch label={t('inspector.color')} value={c.color} disabled={readOnly} onChange={(color) => actions.updateConnector(c.id, { color })} />
      {!readOnly && (
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => actions.updateConnector(c.id, { curve: undefined })}>
            {t('ctx.straighten')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="text-danger"
            onClick={() => {
              actions.deleteItems([c.id]);
              useUI.getState().select([]);
            }}
          >
            <Trash2 />
            {t('common.delete')}
          </Button>
        </div>
      )}
      <p className="text-xs text-fg-subtle">{t('inspector.connectorHint')}</p>
    </div>
  );
}

function MultiPanel({ ids }: { ids: string[] }) {
  const { t } = useTranslation();
  const { actions } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  const elements = useModel((m) => ids.map((id) => m.elements[id]).filter(Boolean));
  const align = (mode: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom') => {
    if (elements.length < 2) return;
    const xs = elements.map((e) => e.x);
    const ys = elements.map((e) => e.y);
    const target =
      mode === 'left' ? Math.min(...xs) : mode === 'right' ? Math.max(...xs) : mode === 'hcenter' ? xs.reduce((a, b) => a + b) / xs.length
      : mode === 'top' ? Math.min(...ys) : mode === 'bottom' ? Math.max(...ys) : ys.reduce((a, b) => a + b) / ys.length;
    actions.endStep();
    for (const e of elements) {
      const horizontal = mode === 'left' || mode === 'right' || mode === 'hcenter';
      const dx = horizontal ? target - e.x : 0;
      const dy = horizontal ? 0 : target - e.y;
      actions.moveElements([e.id], dx, dy, true);
    }
    actions.endStep();
  };
  const distribute = (axis: 'x' | 'y') => {
    if (elements.length < 3) return;
    const sorted = [...elements].sort((a, b) => a[axis] - b[axis]);
    const first = sorted[0][axis];
    const step = (sorted[sorted.length - 1][axis] - first) / (sorted.length - 1);
    actions.endStep();
    sorted.forEach((e, i) => {
      const d = first + step * i - e[axis];
      actions.moveElements([e.id], axis === 'x' ? d : 0, axis === 'y' ? d : 0, true);
    });
    actions.endStep();
  };
  const btn = (mode: Parameters<typeof align>[0], Icon: typeof AlignStartVertical, label: string) => (
    <Tooltip content={label}>
      <Button size="icon-sm" variant="outline" disabled={readOnly} onClick={() => align(mode)}>
        <Icon />
      </Button>
    </Tooltip>
  );
  return (
    <div className="space-y-5">
      <div className="text-sm font-semibold">{t('inspector.multiSelected', { count: ids.length })}</div>
      {elements.length > 1 && (
        <Section title={t('inspector.align')}>
          <div className="flex flex-wrap gap-1.5">
            {btn('left', AlignStartVertical, t('inspector.alignLeft'))}
            {btn('hcenter', AlignCenterVertical, t('inspector.alignHCenter'))}
            {btn('right', AlignEndVertical, t('inspector.alignRight'))}
            {btn('top', AlignStartHorizontal, t('inspector.alignTop'))}
            {btn('vcenter', AlignCenterHorizontal, t('inspector.alignVCenter'))}
            {btn('bottom', AlignEndHorizontal, t('inspector.alignBottom'))}
          </div>
          <div className="mt-2 flex gap-1.5">
            <Button size="sm" variant="outline" disabled={readOnly || elements.length < 3} onClick={() => distribute('x')}>
              {t('inspector.distributeH')}
            </Button>
            <Button size="sm" variant="outline" disabled={readOnly || elements.length < 3} onClick={() => distribute('y')}>
              {t('inspector.distributeV')}
            </Button>
          </div>
        </Section>
      )}
      {!readOnly && (
        <Button
          variant="ghost"
          size="sm"
          className="text-danger"
          onClick={() => {
            actions.deleteItems(ids);
            useUI.getState().select([]);
          }}
        >
          <Trash2 />
          {t('inspector.deleteSelected')}
        </Button>
      )}
    </div>
  );
}
