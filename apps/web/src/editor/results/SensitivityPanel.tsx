import { Play, Sigma, Square, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import type { Distribution, SensitivityParam, SensitivityResult } from '@sysdynlab/engine';
import { Button } from '@/components/ui/button';
import { EmptyState, Switch } from '@/components/ui/misc';
import { cn } from '@/lib/utils';
import { useEditor, useModel } from '../session/hooks';
import { SimClient } from '../sim/simClient';
import { useSim } from '../sim/simStore';
import type { ConstantInfo } from '../sim/protocol';
import { Chart, type ChartBand, type ChartSeries } from './Chart';

interface ParamRow extends SensitivityParam {
  id: number;
}

let rowSeq = 0;

function defaultParam(c: ConstantInfo): ParamRow {
  const v = c.value;
  const min = c.range?.min ?? (v === 0 ? 0 : v * 0.5);
  const max = c.range?.max ?? (v === 0 ? 1 : v * 1.5);
  return { id: ++rowSeq, key: c.key, distribution: 'uniform', min: Math.min(min, max), max: Math.max(min, max), mean: v, sd: Math.abs(v) * 0.1 || 0.1, mode: v };
}

const numInput =
  'h-7 w-full min-w-0 rounded-md border border-border bg-surface px-1.5 text-right font-mono text-xs tabular-nums focus:border-primary focus:outline-none';

/** Monte Carlo sensitivity analysis (runs in its own worker). */
export function SensitivityPanel() {
  const { t } = useTranslation();
  const { session } = useEditor();
  const { constants, outputs, current, compileOk } = useSim(
    useShallow((s) => ({ constants: s.constants, outputs: s.outputs, current: s.current, compileOk: s.compileOk })),
  );
  const timeUnits = useModel((m) => m.settings.timeUnits);
  const [params, setParams] = useState<ParamRow[]>([]);
  const [runs, setRuns] = useState(200);
  const [seed, setSeed] = useState(1);
  const [latin, setLatin] = useState(true);
  const [output, setOutput] = useState<string>('');
  const [result, setResult] = useState<{ res: SensitivityResult; output: string; ms: number } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const clientRef = useRef<SimClient | null>(null);
  // stop a running analysis when the panel goes away
  useEffect(
    () => () => {
      clientRef.current?.terminate();
      clientRef.current = null;
    },
    [],
  );

  const outKey = output || outputs.find((o) => o.kind === 'stock')?.key || outputs[0]?.key || '';
  const update = (id: number, patch: Partial<ParamRow>) => setParams((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  const run = async () => {
    if (!params.length || !outKey) return;
    const client = new SimClient();
    clientRef.current = client;
    setProgress(0);
    const t0 = performance.now();
    try {
      const compiled = await client.compile(session.store.getModel());
      if (!compiled.ok) throw new Error(t('sim.cannotRun'));
      const res = await client.request<'sensitivity'>(
        {
          type: 'sensitivity',
          config: {
            runs,
            seed,
            sampling: latin ? 'latin' : 'random',
            params: params.map(({ id: _id, ...p }) => p),
            outputs: [outKey],
            percentiles: [5, 25, 50, 75, 95],
          },
        },
        (p) => setProgress(p),
      );
      setResult({ res: res.result, output: outKey, ms: performance.now() - t0 });
    } catch (e) {
      if (clientRef.current === client) toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      client.terminate();
      if (clientRef.current === client) {
        clientRef.current = null;
        setProgress(null);
      }
    }
  };
  const stop = () => {
    clientRef.current?.terminate();
    clientRef.current = null;
    setProgress(null);
  };

  const chart = useMemo(() => {
    if (!result) return null;
    const band = result.res.outputs[result.output];
    if (!band) return null;
    const time = result.res.time;
    const color = '#2563eb';
    const bands: ChartBand[] = [
      { name: '100%', color, time, lower: band.min, upper: band.max, opacity: 0.1 },
      { name: '90%', color, time, lower: band.percentiles['5'], upper: band.percentiles['95'], opacity: 0.16 },
      { name: '50%', color, time, lower: band.percentiles['25'], upper: band.percentiles['75'], opacity: 0.24 },
    ].filter((b) => b.lower && b.upper);
    const series: ChartSeries[] = [];
    if (band.percentiles['50']) series.push({ name: t('sens.median'), color, time, data: band.percentiles['50'] });
    series.push({ name: t('sens.mean_line'), color: '#7c3aed', time, data: band.mean, dashed: true, width: 1.4 });
    const base = current?.series[result.output];
    if (base && current) series.push({ name: 'Base', color: '#64748b', time: current.time, data: base, width: 1.2 });
    return { bands, series };
  }, [result, current, t]);

  const unused = constants.filter((c) => !params.some((p) => p.key === c.key));

  return (
    <div className="flex h-full min-h-0">
      <div className="scrollbar-thin w-[420px] shrink-0 space-y-3 overflow-y-auto border-r border-border p-3">
        <div>
          <div className="text-sm font-semibold">{t('sens.title')}</div>
          <div className="text-xs text-fg-muted">{t('sens.description')}</div>
        </div>
        <div className="space-y-2">
          <div className="text-xs font-medium text-fg-muted">{t('sens.parameters')}</div>
          {params.map((p) => (
            <div key={p.id} className="space-y-1.5 rounded-lg border border-border p-2">
              <div className="flex items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate text-xs font-medium">{p.key}</span>
                <select
                  value={p.distribution}
                  onChange={(e) => update(p.id, { distribution: e.target.value as Distribution })}
                  className="h-7 rounded-md border border-border bg-surface px-1 text-xs"
                >
                  {(['uniform', 'normal', 'triangular'] as const).map((d) => (
                    <option key={d} value={d}>
                      {t(`sens.${d}`)}
                    </option>
                  ))}
                </select>
                <button className="p-1 text-fg-subtle hover:text-danger" onClick={() => setParams((ps) => ps.filter((x) => x.id !== p.id))} aria-label={t('common.remove')}>
                  <Trash2 className="size-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <NumCell label={t('sens.min')} value={p.min} onChange={(v) => update(p.id, { min: v })} />
                <NumCell label={t('sens.max')} value={p.max} onChange={(v) => update(p.id, { max: v })} />
                {p.distribution === 'normal' && <NumCell label={t('sens.sd')} value={p.sd ?? 0} onChange={(v) => update(p.id, { sd: v })} />}
                {p.distribution === 'normal' && <NumCell label={t('sens.mean')} value={p.mean ?? 0} onChange={(v) => update(p.id, { mean: v })} />}
                {p.distribution === 'triangular' && <NumCell label={t('sens.mode')} value={p.mode ?? 0} onChange={(v) => update(p.id, { mode: v })} />}
              </div>
            </div>
          ))}
          {unused.length > 0 && (
            <select
              value=""
              onChange={(e) => {
                const c = constants.find((x) => x.key === e.target.value);
                if (c) setParams((ps) => [...ps, defaultParam(c)]);
              }}
              className="h-8 w-full rounded-lg border border-dashed border-border-strong bg-surface px-2 text-xs text-fg-muted"
            >
              <option value="">+ {t('sens.addParameter')}</option>
              {unused.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.key} ({c.value})
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <NumCell label={t('sens.runs')} value={runs} onChange={(v) => setRuns(Math.max(2, Math.min(100000, Math.round(v))))} />
          <NumCell label={t('sens.seed')} value={seed} onChange={(v) => setSeed(Math.round(v))} />
        </div>
        <label className="flex items-center justify-between text-xs">
          Latin hypercube
          <Switch checked={latin} onCheckedChange={setLatin} />
        </label>
        <div>
          <div className="mb-1 text-xs font-medium text-fg-muted">{t('sens.output')}</div>
          <select value={outKey} onChange={(e) => setOutput(e.target.value)} className="h-8 w-full rounded-lg border border-border bg-surface px-2 text-xs">
            {outputs.map((o) => (
              <option key={o.key} value={o.key}>
                {o.key}
              </option>
            ))}
          </select>
        </div>
        {progress === null ? (
          <Button variant="primary" className="w-full" disabled={!params.length || !compileOk} onClick={() => void run()}>
            <Play />
            {t('sens.run')}
          </Button>
        ) : (
          <div className="space-y-1.5">
            <div className="h-1.5 overflow-hidden rounded-full bg-surface-3">
              <div className="h-full bg-primary transition-[width]" style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
            <Button variant="outline" className="w-full" onClick={stop}>
              <Square />
              {t('sens.running', { runs })}
            </Button>
          </div>
        )}
        {!params.length && <p className="text-xs text-fg-subtle">{t('sens.noParams')}</p>}
      </div>
      <div className={cn('relative min-w-0 flex-1')}>
        {chart ? (
          <>
            <Chart series={chart.series} bands={chart.bands} xLabel={timeUnits} yLabel={result?.output} />
            <div className="absolute right-3 bottom-1 text-[11px] text-fg-subtle">
              {t('sens.done', { runs: result!.res.runs, ms: Math.round(result!.ms) })}
              {result!.res.failed > 0 && ` · ${result!.res.failed} failed`}
            </div>
          </>
        ) : (
          <EmptyState icon={<Sigma />} title={t('sens.title')} description={t('sens.description')} />
        )}
      </div>
    </div>
  );
}

export function NumCell({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <label className="block">
      <span className="mb-0.5 block text-[10px] text-fg-subtle">{label}</span>
      <input
        key={value}
        className={numInput}
        defaultValue={value}
        onBlur={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n)) onChange(n);
        }}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    </label>
  );
}

