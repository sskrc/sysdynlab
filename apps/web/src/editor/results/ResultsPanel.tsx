import { BarChart3, ChartLine, Download, GitFork, History, LayoutDashboard, Pin, PinOff, Plus, Save, Search, Sigma, Table2, Target, Trash2, X } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import { analyze } from '@webvensim/engine';
import { newId, type GraphDef, type Model } from '@webvensim/model';
import { Button } from '@/components/ui/button';
import { EmptyState, Popover, PopoverContent, PopoverTrigger, Switch } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip } from '@/components/ui/tooltip';
import { useCompact } from '@/lib/media';
import { cn, formatNumber, relativeTime, SERIES_COLORS } from '@/lib/utils';
import { useEditor, useModel, useSessionState } from '../session/hooks';
import { useSim, visibleRuns, type Run } from '../sim/simStore';
import { useUI, type BottomTab } from '../state/uiStore';
import { VariableKindIcon } from '../inspector/VariableKindIcon';
import { exportResultsCsv } from '../io/exporters';
import { canvasCommands } from '../canvas/commands';
import { Chart, type ChartSeries } from './Chart';
import { SensitivityPanel } from './SensitivityPanel';
import { OptimizePanel } from './OptimizePanel';
import { localized, usePlugins } from '@/plugins/registry';

export function ResultsPanel() {
  const { t, i18n } = useTranslation();
  const tab = useUI((s) => s.bottomTab);
  const panels = usePlugins().flatMap((p) => p.resultPanels ?? []);
  const compact = useCompact();
  return (
    <Tabs value={tab} onValueChange={(v) => useUI.getState().set({ bottomTab: v as BottomTab })} className="flex h-full flex-col">
      <div className="flex shrink-0 items-center justify-between border-b border-border px-2 py-1">
        <TabsList>
          <TabsTrigger value="graph">
            <ChartLine />
            {t('results.graph')}
          </TabsTrigger>
          <TabsTrigger value="table">
            <Table2 />
            {t('results.table')}
          </TabsTrigger>
          <TabsTrigger value="strip">
            <GitFork />
            {t('results.strip')}
          </TabsTrigger>
          <TabsTrigger value="runs">
            <History />
            {t('results.runs')}
          </TabsTrigger>
          <TabsTrigger value="sensitivity">
            <Sigma />
            {t('results.sensitivity')}
          </TabsTrigger>
          <TabsTrigger value="optimize">
            <Target />
            {t('results.optimize')}
          </TabsTrigger>
          {panels.map((p) => (
            <TabsTrigger key={p.id} value={`plugin:${p.id}`}>
              {p.icon && <p.icon />}
              {localized(p.label, i18n.resolvedLanguage ?? 'en')}
            </TabsTrigger>
          ))}
        </TabsList>
        {!compact && <RunStatus />}
      </div>
      <div className="min-h-0 flex-1">
        <TabsContent value="graph" className="h-full">
          <GraphTab />
        </TabsContent>
        <TabsContent value="table" className="h-full">
          <TableTab />
        </TabsContent>
        <TabsContent value="strip" className="h-full">
          <StripTab />
        </TabsContent>
        <TabsContent value="runs" className="h-full">
          <RunsTab />
        </TabsContent>
        {/* kept mounted so configurations and results survive tab switches */}
        <TabsContent value="sensitivity" forceMount className="h-full data-[state=inactive]:hidden">
          <SensitivityPanel />
        </TabsContent>
        <TabsContent value="optimize" forceMount className="h-full data-[state=inactive]:hidden">
          <OptimizePanel />
        </TabsContent>
        {panels.map((p) => (
          <TabsContent key={p.id} value={`plugin:${p.id}`} className="h-full">
            <p.component />
          </TabsContent>
        ))}
      </div>
    </Tabs>
  );
}

function RunStatus() {
  const { t } = useTranslation();
  const { current, stale, running, autoRun } = useSim(useShallow((s) => ({ current: s.current, stale: s.stale, running: s.running, autoRun: s.autoRun })));
  if (!current) return null;
  return (
    <span className={cn('px-2 text-[11px] tabular-nums', stale && !autoRun ? 'text-warning' : 'text-fg-subtle')}>
      {running ? t('results.running') : stale && !autoRun ? t('results.stale') : t('results.lastRun', { ms: (current.elapsedMs ?? 0).toFixed(1), points: current.time.length })}
    </span>
  );
}

/** Variable ids shown in graph/table: pinned list, or the selected variables. */
function useGraphVarIds(): { ids: string[]; pinned: boolean } {
  const { graphVars, graphPinned, selection } = useUI(useShallow((s) => ({ graphVars: s.graphVars, graphPinned: s.graphPinned, selection: s.selection })));
  const selectedVars = useModel((m) => {
    const ids: string[] = [];
    for (const id of selection) {
      const el = m.elements[id];
      if (el && 'varId' in el && !ids.includes(el.varId)) ids.push(el.varId);
    }
    return ids;
  });
  return graphPinned ? { ids: graphVars, pinned: true } : { ids: selectedVars, pinned: false };
}

function buildSeries(ids: string[], runs: Run[], outputsByVar: Record<string, { key: string }[]>): ChartSeries[] {
  const keys = ids.flatMap((id) => (outputsByVar[id] ?? []).map((o) => o.key));
  const out: ChartSeries[] = [];
  keys.forEach((key, ki) => {
    runs.forEach((run, ri) => {
      const data = run.series[key];
      if (!data) return;
      out.push({
        name: runs.length > 1 ? `${key} — ${run.name}` : key,
        color: keys.length === 1 ? run.color : SERIES_COLORS[ki % SERIES_COLORS.length],
        dashed: keys.length > 1 && ri > 0,
        time: run.time,
        data,
      });
    });
  });
  return out;
}

export function VariablePicker({ onPick, exclude }: { onPick: (id: string) => void; exclude: string[] }) {
  const { t } = useTranslation();
  const vars = useModel((m) => Object.values(m.variables).sort((a, b) => a.name.localeCompare(b.name)));
  const outputsByVar = useSim((s) => s.outputsByVar);
  const [q, setQ] = useState('');
  const list = vars.filter((v) => !exclude.includes(v.id) && outputsByVar[v.id] && (!q || v.name.toLowerCase().includes(q.toLowerCase())));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" className="h-7">
          <Plus />
          {t('results.addVariable')}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-2">
        <div className="relative mb-1.5">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('results.searchVariables')}
            className="h-8 w-full rounded-lg border border-border bg-surface-2 pr-2 pl-8 text-xs outline-none focus:border-primary"
          />
        </div>
        <div className="scrollbar-thin max-h-64 overflow-auto">
          {list.slice(0, 300).map((v) => (
            <button key={v.id} onClick={() => onPick(v.id)} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-surface-2">
              <VariableKindIcon kind={v.kind} />
              <span className="truncate">{v.name}</span>
            </button>
          ))}
          {list.length === 0 && <div className="px-2 py-3 text-center text-xs text-fg-subtle">{t('common.noResults')}</div>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function GraphToolbar({ ids, pinned }: { ids: string[]; pinned: boolean }) {
  const { t } = useTranslation();
  const { actions, project } = useEditor();
  const variables = useModel((m) => m.variables);
  const graphs = useModel((m) => Object.values(m.graphs));
  const readOnly = useSessionState((s) => s.readOnly);
  const outputsByVar = useSim((s) => s.outputsByVar);
  const pin = (list: string[]) => useUI.getState().set({ graphPinned: true, graphVars: list });
  const saveGraph = () => {
    if (!ids.length) return;
    const name = window.prompt(t('results.graphName'), ids.map((id) => variables[id]?.name).join(', '));
    if (!name) return;
    const g: GraphDef = { id: newId('g'), name, kind: 'line', series: ids.map((id) => ({ variable: variables[id]?.name ?? id })) };
    actions.saveGraph(g);
    toast.success(t('results.graphSaved'));
  };
  /** Places a live graph of these variables on the current diagram view. */
  const addToDiagram = () => {
    const viewId = useUI.getState().viewId;
    if (!viewId || !ids.length) return;
    const c = canvasCommands.current?.viewCenter() ?? { x: 0, y: 0 };
    const id = actions.createGraph(viewId, c.x, c.y, ids.map((id) => variables[id]?.name).filter(Boolean) as string[]);
    useUI.getState().select([id]);
  };
  const openGraph = (g: GraphDef) => {
    const byName = new Map(Object.values(variables).map((v) => [v.name.toLowerCase(), v.id]));
    pin(g.series.map((s) => byName.get(s.variable.replace(/\[.*$/, '').toLowerCase())).filter(Boolean) as string[]);
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-2 py-1">
      <Tooltip content={pinned ? t('results.unpin') : t('results.pin')}>
        <Button size="icon-sm" variant="ghost" active={pinned} onClick={() => (pinned ? useUI.getState().set({ graphPinned: false }) : pin(ids))}>
          {pinned ? <Pin /> : <PinOff />}
        </Button>
      </Tooltip>
      {ids.map((id) => (
        <span key={id} className="inline-flex h-6 items-center gap-1 rounded-md bg-surface-2 pr-1 pl-2 text-xs">
          {variables[id]?.name ?? '?'}
          <button className="text-fg-subtle hover:text-fg" onClick={() => pin(ids.filter((x) => x !== id))} aria-label={t('common.remove')}>
            <X className="size-3" />
          </button>
        </span>
      ))}
      <VariablePicker exclude={ids} onPick={(id) => pin([...ids, id])} />
      <div className="flex-1" />
      {graphs.length > 0 && (
        <select
          className="h-7 rounded-md border border-border bg-surface px-1.5 text-xs"
          value=""
          onChange={(e) => {
            const g = graphs.find((x) => x.id === e.target.value);
            if (g) openGraph(g);
          }}
        >
          <option value="">{t('results.savedGraphs')}</option>
          {graphs.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      )}
      {!readOnly && (
        <Tooltip content={t('results.addToDiagram')}>
          <Button size="icon-sm" variant="ghost" disabled={!ids.length} onClick={addToDiagram}>
            <LayoutDashboard />
          </Button>
        </Tooltip>
      )}
      {!readOnly && (
        <Tooltip content={t('results.saveGraph')}>
          <Button size="icon-sm" variant="ghost" disabled={!ids.length} onClick={saveGraph}>
            <Save />
          </Button>
        </Tooltip>
      )}
      <Tooltip content={t('io.exportCsv')}>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={!ids.length}
          onClick={() => exportResultsCsv(project.name, ids.flatMap((id) => (outputsByVar[id] ?? []).map((o) => o.key)))}
        >
          <Download />
        </Button>
      </Tooltip>
    </div>
  );
}

function GraphTab() {
  const { t } = useTranslation();
  const { ids, pinned } = useGraphVarIds();
  const sim = useSim(useShallow((s) => ({ current: s.current, compare: s.compare, saved: s.saved, scenarioRuns: s.scenarioRuns, outputsByVar: s.outputsByVar })));
  const variables = useModel((m) => m.variables);
  const timeUnits = useModel((m) => m.settings.timeUnits);
  const [zero, setZero] = useState(false);
  const runs = useMemo(() => visibleRuns(sim as never), [sim]);
  const series = useMemo(() => buildSeries(ids, runs, sim.outputsByVar), [ids, runs, sim.outputsByVar]);
  const units = [...new Set(ids.map((id) => variables[id]?.units).filter(Boolean))];
  return (
    <div className="flex h-full flex-col">
      <GraphToolbar ids={ids} pinned={pinned} />
      <div className="relative min-h-0 flex-1">
        {!sim.current ? (
          <EmptyState icon={<ChartLine />} title={t('results.noRun')} description={t('results.noRunHint')} />
        ) : !ids.length ? (
          <EmptyState icon={<ChartLine />} title={t('results.selectToGraph')} description={t('results.selectToGraphHint')} />
        ) : (
          <>
            <Chart series={series} xLabel={timeUnits} yLabel={units.length === 1 ? units[0] : undefined} zeroBased={zero} />
            <label className="absolute right-3 bottom-1 flex items-center gap-1.5 text-[11px] text-fg-muted">
              <Switch checked={zero} onCheckedChange={setZero} className="scale-75" />
              {t('results.zeroBased')}
            </label>
          </>
        )}
      </div>
    </div>
  );
}

const ROW_H = 26;

function TableTab() {
  const { t } = useTranslation();
  const { ids, pinned } = useGraphVarIds();
  const sim = useSim(useShallow((s) => ({ current: s.current, compare: s.compare, saved: s.saved, scenarioRuns: s.scenarioRuns, outputsByVar: s.outputsByVar })));
  const runs = useMemo(() => visibleRuns(sim as never), [sim]);
  const series = useMemo(() => buildSeries(ids, runs, sim.outputsByVar), [ids, runs, sim.outputsByVar]);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(200);
  const ref = useRef<HTMLDivElement>(null);
  const time = runs[0]?.time;
  const n = time?.length ?? 0;
  const start = Math.max(0, Math.floor(scroll / ROW_H) - 5);
  const end = Math.min(n, Math.ceil((scroll + height) / ROW_H) + 5);
  return (
    <div className="flex h-full flex-col">
      <GraphToolbar ids={ids} pinned={pinned} />
      {!time || !series.length ? (
        <EmptyState icon={<Table2 />} title={!sim.current ? t('results.noRun') : t('results.selectToGraph')} />
      ) : (
        <div
          ref={(el) => {
            (ref as { current: HTMLDivElement | null }).current = el;
            if (el && el.clientHeight !== height) setHeight(el.clientHeight);
          }}
          className="scrollbar-thin min-h-0 flex-1 overflow-auto"
          onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
        >
          <table className="w-full border-collapse text-xs tabular-nums">
            <thead className="sticky top-0 z-10 bg-surface-2">
              <tr>
                <th className="border-b border-border px-3 py-1.5 text-right font-medium text-fg-muted">Time</th>
                {series.map((s) => (
                  <th key={s.name} className="border-b border-border px-3 py-1.5 text-right font-medium whitespace-nowrap" style={{ color: s.color }}>
                    {s.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr style={{ height: start * ROW_H }} />
              {Array.from({ length: end - start }, (_, k) => {
                const i = start + k;
                return (
                  <tr key={i} style={{ height: ROW_H }} className="odd:bg-surface-2/40">
                    <td className="px-3 text-right text-fg-muted">{formatNumber(time[i], 6)}</td>
                    {series.map((s) => (
                      <td key={s.name} className="px-3 text-right font-mono">
                        {formatNumber(s.data[i], 6)}
                      </td>
                    ))}
                  </tr>
                );
              })}
              <tr style={{ height: (n - end) * ROW_H }} />
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function StripTab() {
  const { t } = useTranslation();
  const model = useModel((m) => m);
  const selection = useUI((s) => s.selection);
  const { current, outputsByVar } = useSim(useShallow((s) => ({ current: s.current, outputsByVar: s.outputsByVar })));
  const el = selection.length === 1 ? model.elements[selection[0]] : undefined;
  const varId = el && 'varId' in el ? el.varId : null;
  const causes = useMemo(() => {
    if (!varId) return [];
    try {
      return analyze(model).causes(varId);
    } catch {
      return [];
    }
  }, [model, varId]);
  if (!current) return <EmptyState icon={<GitFork />} title={t('results.noRun')} />;
  if (!varId) return <EmptyState icon={<GitFork />} title={t('results.stripSelect')} description={t('results.stripHint')} />;
  const ids = [varId, ...causes];
  return (
    <div className="scrollbar-thin grid h-full auto-rows-[140px] grid-cols-1 gap-2 overflow-y-auto p-2 md:grid-cols-2 xl:grid-cols-3">
      {ids.map((id, i) => (
        <StripCell key={id} model={model} id={id} first={i === 0} run={current} outputsByVar={outputsByVar} />
      ))}
    </div>
  );
}

function StripCell({ model, id, first, run, outputsByVar }: { model: Model; id: string; first: boolean; run: Run; outputsByVar: Record<string, { key: string }[]> }) {
  const v = model.variables[id];
  const series = useMemo(() => buildSeries([id], [run], outputsByVar), [id, run, outputsByVar]);
  return (
    <div className={cn('flex flex-col rounded-lg border bg-surface', first ? 'border-primary' : 'border-border')}>
      <div className="flex items-center gap-1.5 px-2 pt-1.5 text-xs font-medium">
        {v && <VariableKindIcon kind={v.kind} />}
        <span className="truncate">{v?.name}</span>
        {v?.units && <span className="ml-auto text-[10px] font-normal text-fg-subtle">{v.units}</span>}
      </div>
      <div className="min-h-0 flex-1">
        <Chart series={series} compact showLegend={false} />
      </div>
    </div>
  );
}

function RunsTab() {
  const { t, i18n } = useTranslation();
  const { sim } = useEditor();
  const s = useSim(useShallow((x) => ({ current: x.current, saved: x.saved, compare: x.compare, scenarioRuns: x.scenarioRuns })));
  const scenarios = useModel((m) => m.scenarios);
  const toggle = (id: string) => useSim.setState({ compare: s.compare.includes(id) ? s.compare.filter((x) => x !== id) : [...s.compare, id] });
  const save = () => {
    const name = window.prompt(t('results.runName'), t('results.defaultRunName', { n: s.saved.length + 1 }));
    if (name) sim.saveCurrentRun(name);
  };
  const locale = i18n.resolvedLanguage ?? 'en';
  const row = (r: Run, extra?: React.ReactNode) => (
    <div key={r.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-2">
      <span className="h-0.5 w-5 rounded-full" style={{ background: r.color, height: 3 }} />
      <span className="min-w-0 flex-1 truncate text-sm">{r.name}</span>
      {r.error && <span className="text-[11px] text-danger">{t('diag.runtimeError')}</span>}
      <span className="text-[11px] text-fg-subtle">{relativeTime(new Date(r.createdAt).toISOString(), locale)}</span>
      {extra}
    </div>
  );
  return (
    <div className="flex h-full gap-4 overflow-auto p-3">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="mb-1 flex items-center justify-between">
          <h4 className="text-xs font-medium text-fg-muted">{t('results.currentRun')}</h4>
          <Button size="sm" variant="outline" className="h-7" disabled={!s.current} onClick={save}>
            <Save />
            {t('results.saveRun')}
          </Button>
        </div>
        {s.current ? row(s.current) : <p className="px-2 text-xs text-fg-subtle">{t('results.noRun')}</p>}
        <h4 className="mt-3 mb-1 text-xs font-medium text-fg-muted">{t('results.savedRuns')}</h4>
        {s.saved.length === 0 && <p className="px-2 text-xs text-fg-subtle">{t('results.noSavedRuns')}</p>}
        {s.saved.map((r) =>
          row(
            r,
            <>
              <Switch checked={s.compare.includes(r.id)} onCheckedChange={() => toggle(r.id)} />
              <Button size="icon-sm" variant="ghost" onClick={() => useSim.setState({ saved: s.saved.filter((x) => x.id !== r.id), compare: s.compare.filter((x) => x !== r.id) })}>
                <Trash2 />
              </Button>
            </>,
          ),
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <h4 className="mb-1 text-xs font-medium text-fg-muted">{t('model.scenarios')}</h4>
        {Object.values(scenarios).length === 0 && <p className="px-2 text-xs text-fg-subtle">{t('model.noScenarios')}</p>}
        {Object.values(scenarios).map((sc) => {
          const r = s.scenarioRuns[sc.id];
          if (!r) return null;
          return row(r, <Switch checked={s.compare.includes(r.id)} onCheckedChange={() => toggle(r.id)} />);
        })}
        <p className="pt-2 text-[11px] text-fg-subtle">
          <BarChart3 className="mr-1 inline size-3" />
          {t('results.runsHint')}
        </p>
      </div>
    </div>
  );
}
