import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  FileText,
  GitBranch,
  GitMerge,
  Info,
  Loader2,
  Repeat,
  Ruler,
  Search,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { analyze } from '@sysdynlab/engine';
import type { Model, Variable } from '@sysdynlab/model';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge, EmptyState, SegmentedControl } from '@/components/ui/misc';
import { Select } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { canvasCommands } from '../canvas/commands';
import { useEditor, useModel } from '../session/hooks';
import { useSim } from '../sim/simStore';
import { useUI } from '../state/uiStore';
import { VariableKindIcon } from '../inspector/VariableKindIcon';
import type { Diagnostic, LoopInfo } from '../sim/protocol';
import { diagnosticText } from './diagnosticText';

type Tab = 'check' | 'causes' | 'uses' | 'loops' | 'units' | 'document';

/** Selects the variable's element (switching views if needed) and centers it. */
export function revealVariable(model: Model, varId: string): void {
  const ui = useUI.getState();
  const els = Object.values(model.elements).filter((e) => 'varId' in e && e.varId === varId);
  const el = els.find((e) => e.view === ui.viewId && e.type !== 'alias') ?? els.find((e) => e.type !== 'alias') ?? els[0];
  if (!el) return;
  if (el.view !== ui.viewId) ui.setView(el.view);
  ui.select([el.id]);
  setTimeout(() => canvasCommands.current?.reveal(el.id), 30);
}

function useSelectedVarId(): string | null {
  return useModel((m) => {
    const sel = useUI.getState().selection;
    const el = sel.length === 1 ? m.elements[sel[0]] : undefined;
    return el && 'varId' in el ? el.varId : null;
  });
}

export function AnalysisPanel() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('check');
  const tabs: { id: Tab; icon: typeof Info; label: string }[] = [
    { id: 'check', icon: CheckCircle2, label: t('analysis.check') },
    { id: 'causes', icon: GitMerge, label: t('analysis.causes') },
    { id: 'uses', icon: GitBranch, label: t('analysis.uses') },
    { id: 'loops', icon: Repeat, label: t('analysis.loops') },
    { id: 'units', icon: Ruler, label: t('analysis.units') },
    { id: 'document', icon: FileText, label: t('analysis.document') },
  ];
  // re-render on selection changes so trees follow the selection
  useUI((s) => s.selection);
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap gap-1 border-b border-border px-3 py-2">
        {tabs.map(({ id, icon: Icon, label }) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium',
              tab === id ? 'bg-primary-soft text-primary' : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
            )}
          >
            <Icon className="size-3.5" />
            {label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 p-3">
        {tab === 'check' && <CheckTab />}
        {(tab === 'causes' || tab === 'uses') && <TreeTab mode={tab} />}
        {tab === 'loops' && <LoopsTab />}
        {tab === 'units' && <UnitsTab />}
        {tab === 'document' && <DocumentTab />}
      </div>
    </div>
  );
}

function DiagnosticRow({ d, model }: { d: Diagnostic; model: Model }) {
  const { t } = useTranslation();
  const Icon = d.severity === 'error' ? AlertCircle : d.severity === 'warning' ? AlertTriangle : Info;
  return (
    <button
      onClick={() => d.varId && revealVariable(model, d.varId)}
      className="flex w-full gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-surface-2"
    >
      <Icon
        className={cn('mt-px size-3.5 shrink-0', d.severity === 'error' ? 'text-danger' : d.severity === 'warning' ? 'text-warning' : 'text-fg-subtle')}
      />
      <span className="min-w-0">
        {d.varName && <span className="font-medium">{d.varName}: </span>}
        <span className="text-fg-muted">{diagnosticText(t, d)}</span>
      </span>
    </button>
  );
}

function CheckTab() {
  const { t } = useTranslation();
  const model = useModel((m) => m);
  const diagnostics = useSim((s) => s.diagnostics);
  const runError = useSim((s) => s.current?.error);
  const [filter, setFilter] = useState<'all' | 'error' | 'warning'>('all');
  const list = diagnostics.filter((d) => filter === 'all' || d.severity === filter);
  const errors = diagnostics.filter((d) => d.severity === 'error').length;
  const warnings = diagnostics.filter((d) => d.severity === 'warning').length;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <SegmentedControl
          size="sm"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: t('analysis.all') },
            { value: 'error', label: `${t('analysis.errors')} ${errors}` },
            { value: 'warning', label: `${t('analysis.warnings')} ${warnings}` },
          ]}
        />
      </div>
      {runError && (
        <div className="rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">
          <div className="font-medium">{t('diag.runtimeError')}</div>
          <div>
            {t(`diag.codes.${runError.code}`, { defaultValue: runError.message })}
            {runError.varName && ` — ${runError.varName}`}
            {runError.time !== undefined && ` (t = ${runError.time})`}
          </div>
        </div>
      )}
      {diagnostics.length === 0 && !runError ? (
        <EmptyState icon={<CheckCircle2 className="text-success" />} title={t('analysis.noProblems')} description={t('analysis.noProblemsHint')} />
      ) : (
        <div className="space-y-0.5">
          {list.map((d, i) => (
            <DiagnosticRow key={i} d={d} model={model} />
          ))}
        </div>
      )}
    </div>
  );
}

function VariableChooser({ value, onChange }: { value: string | null; onChange: (id: string) => void }) {
  const { t } = useTranslation();
  const vars = useModel((m) => Object.values(m.variables).sort((a, b) => a.name.localeCompare(b.name)));
  return (
    <Select
      size="sm"
      value={value ?? undefined}
      onValueChange={onChange}
      placeholder={t('analysis.chooseVariable')}
      options={vars.map((v) => ({ value: v.id, label: v.name }))}
    />
  );
}

function TreeTab({ mode }: { mode: 'causes' | 'uses' }) {
  const { t } = useTranslation();
  const model = useModel((m) => m);
  const selected = useSelectedVarId();
  const [chosen, setChosen] = useState<string | null>(null);
  const root = chosen ?? selected;
  useEffect(() => setChosen(null), [selected]);
  const analysis = useMemo(() => {
    try {
      return analyze(model);
    } catch {
      return null;
    }
  }, [model]);
  if (!analysis) return null;
  const next = (id: string) => (mode === 'causes' ? analysis.causes(id) : analysis.uses(id));
  return (
    <div className="space-y-3">
      <VariableChooser value={root} onChange={setChosen} />
      {!root ? (
        <p className="text-xs text-fg-muted">{t('analysis.selectVariable')}</p>
      ) : (
        <div className="text-xs">
          <TreeNode id={root} model={model} next={next} depth={0} path={new Set()} defaultOpen />
        </div>
      )}
      <p className="text-[11px] text-fg-subtle">{mode === 'causes' ? t('analysis.causesHint') : t('analysis.usesHint')}</p>
    </div>
  );
}

function TreeNode({
  id,
  model,
  next,
  depth,
  path,
  defaultOpen,
}: {
  id: string;
  model: Model;
  next: (id: string) => string[];
  depth: number;
  path: Set<string>;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(!!defaultOpen || depth < 1);
  const v: Variable | undefined = model.variables[id];
  const children = next(id);
  const cyclic = path.has(id);
  const childPath = useMemo(() => new Set([...path, id]), [path, id]);
  if (!v) return null;
  return (
    <div>
      <div className="flex items-center gap-1 rounded-md py-0.5 hover:bg-surface-2" style={{ paddingLeft: depth * 14 }}>
        <button className="flex size-4 items-center justify-center text-fg-subtle" onClick={() => setOpen((o) => !o)} disabled={!children.length || cyclic}>
          {children.length > 0 && !cyclic && <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />}
        </button>
        <button className="flex min-w-0 items-center gap-1.5" onClick={() => revealVariable(model, id)}>
          <VariableKindIcon kind={v.kind} />
          <span className={cn('truncate', depth === 0 && 'font-semibold', cyclic && 'text-fg-subtle italic')}>{v.name}</span>
          {cyclic && <Repeat className="size-3 text-warning" />}
        </button>
      </div>
      {open && !cyclic && depth < 12 && children.map((c) => <TreeNode key={c} id={c} model={model} next={next} depth={depth + 1} path={childPath} />)}
    </div>
  );
}

function LoopsTab() {
  const { t } = useTranslation();
  const { sim } = useEditor();
  const model = useModel((m) => m);
  const variables = model.variables;
  const selected = useSelectedVarId();
  const [onlySelected, setOnlySelected] = useState(false);
  const [loops, setLoops] = useState<LoopInfo[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [busy, setBusy] = useState(false);
  const highlight = useUI((s) => s.highlight);
  const throughId = onlySelected ? selected : null;
  const deps = useMemo(() => JSON.stringify(Object.values(model.variables).map((v) => [v.id, v.equation, v.initial])), [model.variables]);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    sim.client
      .request<'loops'>({ type: 'loops', model, maxLoops: 500, through: throughId ?? undefined })
      .then((r) => {
        if (cancelled) return;
        setLoops(r.loops);
        setTruncated(r.truncated);
      })
      .catch(() => !cancelled && setLoops([]))
      .finally(() => !cancelled && setBusy(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deps, throughId, sim]);

  const sorted = useMemo(() => [...(loops ?? [])].sort((a, b) => a.varIds.length - b.varIds.length), [loops]);
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-fg-muted">
          {busy ? <Loader2 className="inline size-3.5 animate-spin" /> : t('analysis.loopCount', { count: loops?.length ?? 0 })}
          {truncated && ` (${t('analysis.truncated')})`}
        </span>
        <label className="flex items-center gap-1.5 text-xs">
          <input type="checkbox" checked={onlySelected} onChange={(e) => setOnlySelected(e.target.checked)} disabled={!selected} />
          {t('analysis.throughSelected')}
        </label>
      </div>
      {highlight && (
        <Button size="sm" variant="ghost" onClick={() => useUI.getState().set({ highlight: null })}>
          {t('analysis.clearHighlight')}
        </Button>
      )}
      <div className="space-y-1">
        {sorted.map((loop, i) => {
          const active = highlight?.loop && highlight.varIds.join() === loop.varIds.join();
          const kind = loop.polarity === '+' ? 'R' : loop.polarity === '-' ? 'B' : '?';
          return (
            <button
              key={i}
              onClick={() => useUI.getState().set({ highlight: active ? null : { varIds: loop.varIds, loop: true } })}
              className={cn('flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left text-xs', active ? 'border-warning bg-warning-soft' : 'border-border hover:bg-surface-2')}
            >
              <Badge tone={kind === 'R' ? 'success' : kind === 'B' ? 'primary' : 'neutral'} className="shrink-0">
                {kind === '?' ? t('analysis.loopUnknown') : kind === 'R' ? t('analysis.reinforcing') : t('analysis.balancing')}
              </Badge>
              <span className="min-w-0 text-fg-muted">
                <span className="mr-1 font-medium text-fg">{t('analysis.loopLength', { count: loop.varIds.length })}</span>
                {loop.varIds.map((id) => variables[id]?.name ?? '?').join(' → ')} → …
              </span>
            </button>
          );
        })}
      </div>
      {!busy && loops?.length === 0 && <EmptyState icon={<Repeat />} title={t('analysis.noLoops')} />}
      <p className="text-[11px] text-fg-subtle">{t('analysis.loopsHint')}</p>
    </div>
  );
}

function UnitsTab() {
  const { t } = useTranslation();
  const { sim } = useEditor();
  const model = useModel((m) => m);
  const [diags, setDiags] = useState<Diagnostic[] | null>(null);
  const [busy, setBusy] = useState(false);
  const run = () => {
    setBusy(true);
    sim.client
      .request<'units'>({ type: 'units', model })
      .then((r) => setDiags(r.diagnostics))
      .catch(() => setDiags([]))
      .finally(() => setBusy(false));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(run, []);
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs text-fg-muted">{t('analysis.unitsHint')}</span>
        <Button size="sm" variant="outline" onClick={run} disabled={busy}>
          {busy && <Loader2 className="animate-spin" />}
          {t('analysis.recheck')}
        </Button>
      </div>
      {diags && diags.length === 0 && <EmptyState icon={<CheckCircle2 className="text-success" />} title={t('analysis.unitsOk')} />}
      <div className="space-y-0.5">
        {diags?.map((d, i) => (
          <DiagnosticRow key={i} d={d} model={model} />
        ))}
      </div>
    </div>
  );
}

function DocumentTab() {
  const { t } = useTranslation();
  const model = useModel((m) => m);
  const [q, setQ] = useState('');
  const vars = useMemo(() => {
    const s = q.trim().toLowerCase();
    return Object.values(model.variables)
      .filter((v) => !s || v.name.toLowerCase().includes(s) || v.equation.toLowerCase().includes(s) || (v.doc ?? '').toLowerCase().includes(s))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [model.variables, q]);
  return (
    <div className="space-y-3">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('analysis.searchEquations')} className="h-8 pl-8 text-xs" />
      </div>
      <div className="space-y-2">
        {vars.map((v) => (
          <button key={v.id} onClick={() => revealVariable(model, v.id)} className="block w-full rounded-lg border border-border px-2.5 py-2 text-left hover:bg-surface-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <VariableKindIcon kind={v.kind} />
              {v.name}
              {v.subscripts?.length ? <span className="font-mono font-normal text-fg-subtle">[{v.subscripts.join(',')}]</span> : null}
              {v.units && <span className="ml-auto font-normal text-fg-subtle">{v.units}</span>}
            </div>
            <div className="mt-1 font-mono text-[11px] break-words text-fg-muted">
              {v.kind === 'stock'
                ? `INTEG(${v.equation || '0'}, ${v.initial || '?'})`
                : v.kind === 'lookup' || v.kind === 'data'
                  ? `(${(v.lookup?.points ?? []).map((p) => `(${p[0]},${p[1]})`).join(',')})`
                  : v.lookup
                    ? `WITH LOOKUP(${v.equation}, …)`
                    : v.equation || '—'}
            </div>
            {v.doc && <div className="mt-1 text-[11px] text-fg-subtle">{v.doc}</div>}
          </button>
        ))}
      </div>
    </div>
  );
}
