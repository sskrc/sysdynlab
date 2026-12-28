import { AlertCircle, ArrowDownToLine, ArrowUpFromLine, ChartLine, ChevronRight, Info, Link2, Pencil } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import { canonicalName, nameForEquation, type LookupTable, type Variable, type VariableKind } from '@sysdynlab/model';
import { referencedNames } from '@sysdynlab/engine';
import { Button } from '@/components/ui/button';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Avatar, Badge, SegmentedControl, Switch } from '@/components/ui/misc';
import { Tooltip } from '@/components/ui/tooltip';
import { cn, formatNumber } from '@/lib/utils';
import { useEditor, useModel, usePeers, useSessionState } from '../session/hooks';
import { useSim } from '../sim/simStore';
import { useUI } from '../state/uiStore';
import { EquationEditor, insertIntoEditor, type EquationDiagnostic } from './EquationEditor';
import { LookupEditor } from './LookupEditor';
import { MiniChart } from './MiniChart';
import { VariableKindIcon } from './VariableKindIcon';
import { diagnosticText } from '../analysis/diagnosticText';
import { useEquationSuggest } from '../ai/suggest';

export function VariablePanel({ varId, elementId }: { varId: string; elementId?: string }) {
  const { t } = useTranslation();
  const { actions, session } = useEditor();
  const v = useModel((m) => m.variables[varId]);
  const readOnly = useSessionState((s) => s.readOnly);
  const variableNames = useModel(
    (m) => Object.values(m.variables).map((x) => x.name).sort(),
  );
  const diags = useSim((s) => s.byVar[varId]);
  const peers = usePeers().filter((p) => p.editing === varId);
  const focusEq = useUI((s) => s.focusEquationOf === varId);
  const containerRef = useRef<HTMLDivElement>(null);
  const suggestEquation = useEquationSuggest(varId, 'equation');
  const suggestInitial = useEquationSuggest(varId, 'initial');

  useEffect(() => {
    if (focusEq) useUI.getState().set({ focusEquationOf: null });
  }, [focusEq]);

  if (!v) return null;

  const fieldDiags = (field: string): EquationDiagnostic[] =>
    (diags ?? [])
      .filter((d) => (d.field ?? 'equation') === field)
      .map((d) => ({ start: d.start, end: d.end, severity: d.severity, message: diagnosticText(t, d) }));

  const setEditing = (on: boolean) => session.setPresence({ editing: on ? varId : null });

  const update = (patch: Partial<Variable>) => actions.updateVariable(varId, patch);
  const isLookupKind = v.kind === 'lookup' || v.kind === 'data';
  const kinds: VariableKind[] = v.kind === 'flow' ? ['flow'] : v.kind === 'stock' ? ['stock', 'aux'] : ['aux', 'lookup', 'data', 'stock'];

  return (
    <div ref={containerRef} className="space-y-5" onFocus={() => setEditing(true)} onBlur={() => setEditing(false)}>
      <NameHeader v={v} readOnly={readOnly} />
      {peers.length > 0 && (
        <div className="flex items-center gap-2 rounded-lg bg-warning-soft px-2.5 py-1.5 text-xs">
          {peers.map((p) => (
            <Avatar key={p.clientId} name={p.user.name} color={p.user.color} src={p.user.avatarUrl} size={18} />
          ))}
          <span>{t('inspector.othersEditing', { names: peers.map((p) => p.user.name).join(', ') })}</span>
        </div>
      )}
      {kinds.length > 1 && (
        <SegmentedControl
          size="sm"
          value={v.kind}
          onChange={(k) => {
            if (readOnly) return;
            const r = actions.setVariableKind(varId, k);
            if (!r.ok && r.reason) toast.error(t(r.reason));
          }}
          options={kinds.map((k) => ({ value: k, label: <><VariableKindIcon kind={k} className="text-current" />{t(`kinds.${k}`)}</> }))}
        />
      )}

      {v.kind === 'stock' && (
        <>
          <Section title={t('inspector.netFlow')} hint={t('inspector.netFlowHint')}>
            <EquationEditor
              key={`${varId}-rate`}
              value={v.equation ?? ''}
              onCommit={(eq) => eq !== v.equation && update({ equation: eq })}
              variableNames={variableNames}
              diagnostics={fieldDiags('equation')}
              readOnly={readOnly}
              placeholder={t('inspector.netFlowPlaceholder')}
            />
            <FlowList varId={varId} />
          </Section>
          <Section title={t('inspector.initialValue')}>
            <EquationEditor
              key={`${varId}-init`}
              value={v.initial ?? ''}
              onCommit={(eq) => eq !== v.initial && update({ initial: eq })}
              variableNames={variableNames}
              diagnostics={fieldDiags('initial')}
              readOnly={readOnly}
              autoFocus={focusEq}
              suggest={suggestInitial}
              minLines={1}
              placeholder={t('inspector.initialPlaceholder')}
            />
          </Section>
        </>
      )}

      {(v.kind === 'aux' || v.kind === 'flow') && (
        <Section title={v.lookup ? t('inspector.lookupInput') : t('inspector.equation')}>
          <EquationEditor
            key={`${varId}-eq`}
            value={v.equation ?? ''}
            onCommit={(eq) => eq !== v.equation && update({ equation: eq })}
            variableNames={variableNames}
            diagnostics={fieldDiags('equation')}
            readOnly={readOnly}
            autoFocus={focusEq}
            suggest={v.lookup ? undefined : suggestEquation}
            placeholder={t('inspector.equationPlaceholder')}
          />
          <InputsList varId={varId} elementId={elementId} onInsert={(name) => insertIntoEditor(containerRef.current, nameForEquation(name))} readOnly={readOnly} />
        </Section>
      )}

      {(v.kind === 'aux' || v.kind === 'flow') && (
        <div className="flex items-center justify-between">
          <span className="text-sm">{t('inspector.useLookup')}</span>
          <Switch
            checked={!!v.lookup}
            disabled={readOnly}
            onCheckedChange={(on) =>
              update({ lookup: on ? { points: [[0, 0], [0.5, 0.75], [1, 1]] } : undefined })
            }
          />
        </div>
      )}
      {(v.lookup || isLookupKind) && (
        <Section title={v.kind === 'data' ? t('inspector.dataSeries') : t('inspector.lookupTable')}>
          <LookupEditor
            value={v.lookup ?? { points: [[0, 0], [1, 1]] }}
            onChange={(lk: LookupTable) => update({ lookup: lk })}
            readOnly={readOnly}
            xLabel={v.kind === 'data' ? 'Time' : v.kind === 'lookup' ? 'x' : v.equation || 'x'}
          />
          {v.kind === 'data' && (
            <div className="mt-2">
              <SegmentedControl
                size="sm"
                value={v.lookup?.interpolation ?? 'linear'}
                onChange={(mode) => update({ lookup: { ...(v.lookup ?? { points: [] }), interpolation: mode } })}
                options={[
                  { value: 'linear', label: t('lookup.interpolate') },
                  { value: 'hold-backward', label: t('lookup.holdBackward') },
                  { value: 'look-forward', label: t('lookup.lookForward') },
                ]}
              />
            </div>
          )}
          {v.kind === 'lookup' && (
            <p className="mt-2 text-xs text-fg-muted">{t('inspector.lookupUsage', { name: nameForEquation(v.name) })}</p>
          )}
        </Section>
      )}

      <DiagnosticsList varId={varId} />
      <BehaviorPreview varId={varId} />

      <div className="grid grid-cols-2 gap-3">
        <Field label={t('inspector.units')} className="col-span-2">
          <UnitsField value={v.units ?? ''} readOnly={readOnly} onCommit={(u) => update({ units: u || undefined })} />
        </Field>
      </div>
      <RangeFields v={v} readOnly={readOnly} onChange={(range) => update({ range })} />
      <Field label={t('inspector.documentation')}>
        <DocField value={v.doc ?? ''} readOnly={readOnly} onCommit={(doc) => update({ doc: doc || undefined })} />
      </Field>
      <Advanced v={v} readOnly={readOnly} variableNames={variableNames} />
    </div>
  );
}

function NameHeader({ v, readOnly }: { v: Variable; readOnly: boolean }) {
  const { t } = useTranslation();
  const { actions } = useEditor();
  const [name, setName] = useState(v.name);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setName(v.name), [v.name]);
  const commit = () => {
    if (name.trim() === v.name) return;
    const r = actions.renameVariable(v.id, name);
    if (!r.ok) setErr(t(r.reason ?? 'names.invalid'));
    else setErr(null);
  };
  return (
    <div>
      <div className="flex items-center gap-2">
        <VariableKindIcon kind={v.kind} className="size-4" />
        <input
          value={name}
          disabled={readOnly}
          onChange={(e) => {
            setName(e.target.value);
            setErr(null);
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') setName(v.name);
          }}
          className="h-8 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1.5 text-base font-semibold hover:border-border focus:border-primary focus:bg-surface focus:outline-none disabled:opacity-100"
        />
        <Pencil className="size-3.5 shrink-0 text-fg-subtle" />
      </div>
      {err && <p className="mt-1 text-xs text-danger">{err}</p>}
    </div>
  );
}

export function Section({ title, hint, children, action }: { title: ReactNode; hint?: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <section>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <h4 className="flex items-center gap-1 text-xs font-medium text-fg-muted">
          {title}
          {hint && (
            <Tooltip content={hint}>
              <Info className="size-3 text-fg-subtle" />
            </Tooltip>
          )}
        </h4>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Inflows / outflows connected by pipes. */
function FlowList({ varId }: { varId: string }) {
  const { t } = useTranslation();
  const flows = useModel((m) => {
    const stockEls = new Set(Object.values(m.elements).filter((e) => e.type === 'stock' && e.varId === varId).map((e) => e.id));
    const inflows: string[] = [];
    const outflows: string[] = [];
    for (const e of Object.values(m.elements)) {
      if (e.type !== 'flow') continue;
      const name = m.variables[e.varId]?.name;
      if (!name) continue;
      if (stockEls.has(e.to)) inflows.push(name);
      if (stockEls.has(e.from)) outflows.push(name);
    }
    return { inflows: [...new Set(inflows)], outflows: [...new Set(outflows)] };
  });
  if (!flows.inflows.length && !flows.outflows.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
      {flows.inflows.map((n) => (
        <Badge key={`in-${n}`} tone="success">
          <ArrowDownToLine className="size-3" />
          {n}
        </Badge>
      ))}
      {flows.outflows.map((n) => (
        <Badge key={`out-${n}`} tone="danger">
          <ArrowUpFromLine className="size-3" />
          {n}
        </Badge>
      ))}
      <span className="sr-only">{t('inspector.flows')}</span>
    </div>
  );
}

/** Variables connected by arrows (Vensim's "Variables" list in the equation editor). */
function InputsList({ varId, onInsert, readOnly }: { varId: string; elementId?: string; onInsert: (name: string) => void; readOnly: boolean }) {
  const { t } = useTranslation();
  const v = useModel((m) => m.variables[varId]);
  const inputs = useModel((m) => {
    const mine = new Set(Object.values(m.elements).filter((e) => 'varId' in e && e.varId === varId).map((e) => e.id));
    const names: string[] = [];
    for (const c of Object.values(m.connectors)) {
      if (!mine.has(c.to)) continue;
      const from = m.elements[c.from];
      if (from && 'varId' in from) {
        const n = m.variables[from.varId]?.name;
        if (n) names.push(n);
      }
    }
    return [...new Set(names)].sort();
  });
  const used = useMemo(() => {
    try {
      return new Set(referencedNames(v?.equation ?? ''));
    } catch {
      return new Set<string>();
    }
  }, [v?.equation]);
  const missingLinks = useModel((m) => {
    const known = new Map(Object.values(m.variables).map((x) => [canonicalName(x.name), x.name]));
    return [...used].filter((n) => known.has(n) && !inputs.some((i) => canonicalName(i) === n)).map((n) => known.get(n)!);
  });
  if (!inputs.length && !missingLinks.length) return null;
  return (
    <div className="mt-2 space-y-1.5">
      {inputs.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Link2 className="size-3.5 text-fg-subtle" />
          {inputs.map((n) => {
            const isUsed = used.has(canonicalName(n));
            return (
              <Tooltip key={n} content={isUsed ? t('inspector.inputUsed') : t('inspector.inputUnused')}>
                <button
                  disabled={readOnly}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onInsert(n)}
                  className={cn(
                    'rounded-md border px-1.5 py-0.5 text-xs transition-colors',
                    isUsed ? 'border-border bg-surface-2 text-fg-muted' : 'border-warning bg-warning-soft text-fg hover:opacity-90',
                  )}
                >
                  {n}
                </button>
              </Tooltip>
            );
          })}
        </div>
      )}
      {missingLinks.length > 0 && (
        <p className="text-[11px] text-fg-subtle">{t('inspector.missingLinks', { names: missingLinks.join(', ') })}</p>
      )}
    </div>
  );
}

function DiagnosticsList({ varId }: { varId: string }) {
  const { t } = useTranslation();
  const diags = useSim((s) => s.byVar[varId]);
  const runError = useSim(useShallow((s) => (s.current?.error?.varName ? s.current.error : null)));
  const v = useModel((m) => m.variables[varId]);
  const list = diags ?? [];
  const showRun = runError && v && canonicalName(runError.varName ?? '') === canonicalName(v.name);
  if (!list.length && !showRun) return null;
  return (
    <div className="space-y-1.5">
      {list.map((d, i) => (
        <div
          key={i}
          className={cn(
            'flex gap-2 rounded-lg px-2.5 py-2 text-xs',
            d.severity === 'error' ? 'bg-danger-soft text-danger' : d.severity === 'warning' ? 'bg-warning-soft' : 'bg-surface-2 text-fg-muted',
          )}
        >
          <AlertCircle className="mt-px size-3.5 shrink-0" />
          <span>{diagnosticText(t, d)}</span>
        </div>
      ))}
      {showRun && (
        <div className="flex gap-2 rounded-lg bg-danger-soft px-2.5 py-2 text-xs text-danger">
          <AlertCircle className="mt-px size-3.5 shrink-0" />
          <span>
            {t(`diag.codes.${runError.code}`, { defaultValue: runError.message })}
            {runError.time !== undefined && ` (t = ${formatNumber(runError.time)})`}
          </span>
        </div>
      )}
    </div>
  );
}

function BehaviorPreview({ varId }: { varId: string }) {
  const { t } = useTranslation();
  const outputs = useSim((s) => s.outputsByVar[varId]);
  const current = useSim((s) => s.current);
  if (!outputs?.length || !current) return null;
  const series = outputs.slice(0, 6).map((o) => ({ name: o.key, data: current.series[o.key] })).filter((s) => s.data);
  if (!series.length) return null;
  const last = series[0].data![series[0].data!.length - 1];
  return (
    <Section
      title={t('inspector.behavior')}
      action={
        <Button
          size="sm"
          variant="ghost"
          className="h-6 px-1.5 text-[11px]"
          onClick={() => useUI.getState().set({ bottomOpen: true, bottomTab: 'graph', graphVars: [varId], graphPinned: true })}
        >
          <ChartLine />
          {t('inspector.openGraph')}
          <ChevronRight />
        </Button>
      }
    >
      <MiniChart time={current.time} series={series as { name: string; data: Float64Array }[]} />
      {outputs.length === 1 && (
        <p className="mt-1 text-right text-[11px] text-fg-subtle tabular-nums">
          {t('inspector.finalValue')}: {formatNumber(last)}
        </p>
      )}
    </Section>
  );
}

function UnitsField({ value, onCommit, readOnly }: { value: string; onCommit: (v: string) => void; readOnly: boolean }) {
  const { t } = useTranslation();
  const units = useModel((m) => [...new Set(Object.values(m.variables).map((x) => x.units).filter(Boolean) as string[])].sort());
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <>
      <Input
        list="sdl-units"
        value={v}
        disabled={readOnly}
        className="h-8"
        placeholder={t('inspector.unitsPlaceholder')}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => v !== value && onCommit(v.trim())}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      <datalist id="sdl-units">
        {[...new Set(['Dmnl', ...units])].map((u) => (
          <option key={u} value={u} />
        ))}
      </datalist>
    </>
  );
}

function DocField({ value, onCommit, readOnly }: { value: string; onCommit: (v: string) => void; readOnly: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return <Textarea rows={3} value={v} disabled={readOnly} onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onCommit(v)} />;
}

function RangeFields({ v, readOnly, onChange }: { v: Variable; readOnly: boolean; onChange: (r: Variable['range']) => void }) {
  const { t } = useTranslation();
  const r = v.range ?? {};
  const set = (k: 'min' | 'max' | 'step', s: string) => {
    const n = s.trim() === '' ? undefined : Number(s);
    if (n !== undefined && !Number.isFinite(n)) return;
    const next = { ...r, [k]: n };
    const clean = Object.fromEntries(Object.entries(next).filter(([, x]) => x !== undefined));
    onChange(Object.keys(clean).length ? clean : undefined);
  };
  if (v.kind === 'lookup' || v.kind === 'data') return null;
  return (
    <div>
      <div className="mb-1.5 text-xs font-medium text-fg-muted">{t('inspector.sliderRange')}</div>
      <div className="grid grid-cols-3 gap-2">
        {(['min', 'max', 'step'] as const).map((k) => (
          <Input
            key={`${v.id}-${k}-${r[k]}`}
            defaultValue={r[k] ?? ''}
            disabled={readOnly}
            placeholder={t(`inspector.${k}`)}
            className="h-8 text-xs"
            onBlur={(e) => set(k, e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        ))}
      </div>
    </div>
  );
}

function Advanced({ v, readOnly, variableNames }: { v: Variable; readOnly: boolean; variableNames: string[] }) {
  const { t } = useTranslation();
  const { actions } = useEditor();
  const dims = useModel((m) => Object.values(m.dimensions).map((d) => d.name));
  const [open, setOpen] = useState(!!(v.subscripts?.length || v.elementEquations?.length));
  const [subs, setSubs] = useState((v.subscripts ?? []).join(', '));
  useEffect(() => setSubs((v.subscripts ?? []).join(', ')), [v.subscripts]);
  return (
    <div className="rounded-xl border border-border">
      <button className="flex w-full items-center gap-1.5 px-3 py-2 text-xs font-medium text-fg-muted" onClick={() => setOpen((o) => !o)}>
        <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
        {t('inspector.advanced')}
      </button>
      {open && (
        <div className="space-y-4 border-t border-border p-3">
          <Field label={t('inspector.subscripts')} hint={dims.length ? t('inspector.subscriptsHint', { dims: dims.join(', ') }) : t('inspector.noDims')}>
            <Input
              value={subs}
              disabled={readOnly}
              className="h-8 font-mono text-xs"
              placeholder="region"
              onChange={(e) => setSubs(e.target.value)}
              onBlur={() => {
                const list = subs.split(',').map((s) => s.trim()).filter(Boolean);
                actions.updateVariable(v.id, { subscripts: list.length ? list : undefined });
              }}
            />
          </Field>
          {(v.elementEquations ?? []).map((ee, i) => (
            <div key={i} className="space-y-1.5 rounded-lg bg-surface-2 p-2">
              <div className="flex items-center justify-between font-mono text-xs text-fg-muted">
                [{ee.subscripts.join(', ')}]
                {!readOnly && (
                  <button
                    className="text-fg-subtle hover:text-danger"
                    onClick={() => actions.updateVariable(v.id, { elementEquations: v.elementEquations!.filter((_, j) => j !== i) })}
                  >
                    {t('common.delete')}
                  </button>
                )}
              </div>
              <EquationEditor
                value={ee.equation}
                minLines={1}
                readOnly={readOnly}
                variableNames={variableNames}
                onCommit={(eq) => {
                  const next = v.elementEquations!.map((x, j) => (j === i ? { ...x, equation: eq } : x));
                  actions.updateVariable(v.id, { elementEquations: next });
                }}
              />
            </div>
          ))}
          {!readOnly && !!v.subscripts?.length && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                const s = window.prompt(t('inspector.elementEquationPrompt'));
                if (!s) return;
                const list = s.split(',').map((x) => x.trim()).filter(Boolean);
                actions.updateVariable(v.id, { elementEquations: [...(v.elementEquations ?? []), { subscripts: list, equation: '' }] });
              }}
            >
              {t('inspector.addElementEquation')}
            </Button>
          )}
          {v.kind === 'stock' && (
            <div className="flex items-center justify-between">
              <span className="text-xs">{t('inspector.nonNegative')}</span>
              <Switch checked={!!v.nonNegative} disabled={readOnly} onCheckedChange={(on) => actions.updateVariable(v.id, { nonNegative: on || undefined })} />
            </div>
          )}
          <div className="flex items-center justify-between">
            <span className="text-xs">{t('inspector.supplementary')}</span>
            <Switch checked={!!v.supplementary} disabled={readOnly} onCheckedChange={(on) => actions.updateVariable(v.id, { supplementary: on || undefined })} />
          </div>
          <Field label={t('inspector.group')}>
            <Input
              defaultValue={v.group ?? ''}
              disabled={readOnly}
              className="h-8 text-xs"
              onBlur={(e) => actions.updateVariable(v.id, { group: e.target.value.trim() || undefined })}
            />
          </Field>
        </div>
      )}
    </div>
  );
}
