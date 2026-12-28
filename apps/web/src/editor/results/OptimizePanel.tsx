import { Play, Save, Square, Target, Trash2, Upload, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import { newId } from '@sysdynlab/model';
import type { Objective, OptimizeParam, OptimizeResult } from '@sysdynlab/engine';
import { Button } from '@/components/ui/button';
import { EmptyState, SegmentedControl } from '@/components/ui/misc';
import { formatNumber, SERIES_COLORS } from '@/lib/utils';
import { useEditor, useModel, useSessionState } from '../session/hooks';
import { SimClient } from '../sim/simClient';
import { useSim } from '../sim/simStore';
import { NumCell } from './SensitivityPanel';

type Mode = 'maximize' | 'minimize' | 'calibrate';
type At = 'final' | 'sum' | 'mean' | 'max' | 'min';

interface Row extends OptimizeParam {
  id: number;
}
let seq = 0;

/** Parameter optimization (Nelder–Mead) and calibration against data. */
export function OptimizePanel() {
  const { t } = useTranslation();
  const { session, actions, sim } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  const { constants, outputs, compileOk } = useSim(useShallow((s) => ({ constants: s.constants, outputs: s.outputs, compileOk: s.compileOk })));
  const dataVars = useModel((m) => Object.values(m.variables).filter((v) => v.kind === 'data' && v.lookup?.points.length));
  const [mode, setMode] = useState<Mode>('maximize');
  const [target, setTarget] = useState('');
  const [at, setAt] = useState<At>('final');
  const [dataText, setDataText] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [maxIter, setMaxIter] = useState(300);
  const [progress, setProgress] = useState<{ it: number; best?: number } | null>(null);
  const [result, setResult] = useState<OptimizeResult | null>(null);
  const clientRef = useRef<SimClient | null>(null);
  // stop a running analysis when the panel goes away
  useEffect(
    () => () => {
      clientRef.current?.terminate();
      clientRef.current = null;
    },
    [],
  );

  const targetKey = target || outputs[0]?.key || '';
  const update = (id: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const parseData = (): [number, number][] => {
    const pts: [number, number][] = [];
    for (const line of dataText.split(/\r?\n/)) {
      const nums = line.split(/[\s,;\t]+/).filter(Boolean).map(Number);
      if (nums.length >= 2 && nums.every(Number.isFinite)) pts.push([nums[0], nums[1]]);
    }
    return pts;
  };

  const run = async () => {
    let objective: Objective;
    if (mode === 'calibrate') {
      const data = parseData();
      if (data.length < 2) {
        toast.error(t('opt.data'));
        return;
      }
      objective = { type: 'calibrate', key: targetKey, data };
    } else objective = { type: mode, key: targetKey, at };
    const client = new SimClient();
    clientRef.current = client;
    setProgress({ it: 0 });
    setResult(null);
    try {
      const compiled = await client.compile(session.store.getModel());
      if (!compiled.ok) throw new Error(t('sim.cannotRun'));
      const res = await client.request<'optimize'>(
        { type: 'optimize', config: { params: rows.map(({ id: _id, ...p }) => p), objective, maxIterations: maxIter } },
        (it, best) => setProgress({ it, best }),
      );
      setResult(res.result);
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

  const saveScenario = () => {
    if (!result) return;
    actions.saveScenario({ id: newId('s'), name: `${t('opt.best')} (${formatNumber(result.value)})`, overrides: result.best, color: SERIES_COLORS[4] });
    toast.success(t('liveTuning.scenarioSaved'));
  };
  const tryInLiveTuning = () => {
    if (!result) return;
    useSim.setState({ overrides: { ...useSim.getState().overrides, ...result.best } });
    sim.setLiveTuning(true);
  };
  const applyToModel = () => {
    if (!result) return;
    const m = actions.model;
    actions.transact(() => {
      for (const [key, value] of Object.entries(result.best)) {
        const c = constants.find((x) => x.key === key);
        if (c && !key.includes('[') && m.variables[c.varId]) actions.updateVariable(c.varId, { equation: String(Number(value.toPrecision(8))) });
      }
    });
    toast.success(t('liveTuning.applied'));
  };

  const unused = constants.filter((c) => !rows.some((r) => r.key === c.key));

  return (
    <div className="flex h-full min-h-0">
      <div className="scrollbar-thin w-[420px] shrink-0 space-y-3 overflow-y-auto border-r border-border p-3">
        <div>
          <div className="text-sm font-semibold">{t('opt.title')}</div>
          <div className="text-xs text-fg-muted">{t('opt.description')}</div>
        </div>
        <SegmentedControl
          size="sm"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'maximize', label: t('opt.maximize') },
            { value: 'minimize', label: t('opt.minimize') },
            { value: 'calibrate', label: t('opt.calibrate') },
          ]}
        />
        <div className="grid grid-cols-2 gap-2">
          <label className="col-span-2 block text-xs">
            <span className="mb-0.5 block text-[10px] text-fg-subtle">{t('opt.target')}</span>
            <select value={targetKey} onChange={(e) => setTarget(e.target.value)} className="h-8 w-full rounded-lg border border-border bg-surface px-2 text-xs">
              {outputs.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.key}
                </option>
              ))}
            </select>
          </label>
          {mode !== 'calibrate' && (
            <label className="col-span-2 block text-xs">
              <span className="mb-0.5 block text-[10px] text-fg-subtle">{t('opt.at')}</span>
              <select value={at} onChange={(e) => setAt(e.target.value as At)} className="h-8 w-full rounded-lg border border-border bg-surface px-2 text-xs">
                <option value="final">{t('opt.atFinal')}</option>
                <option value="sum">{t('opt.atSum')}</option>
                <option value="mean">mean</option>
                <option value="max">max</option>
                <option value="min">min</option>
              </select>
            </label>
          )}
        </div>
        {mode === 'calibrate' && (
          <div className="space-y-1.5">
            <div className="text-[10px] text-fg-subtle">{t('opt.data')}</div>
            {dataVars.length > 0 && (
              <select
                value=""
                onChange={(e) => {
                  const v = dataVars.find((x) => x.id === e.target.value);
                  if (v?.lookup) setDataText(v.lookup.points.map((p) => `${p[0]}, ${p[1]}`).join('\n'));
                }}
                className="h-7 w-full rounded-md border border-border bg-surface px-1.5 text-xs"
              >
                <option value="">{t('kinds.data')}…</option>
                {dataVars.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            )}
            <textarea
              value={dataText}
              onChange={(e) => setDataText(e.target.value)}
              rows={5}
              placeholder={'0, 100\n10, 180\n20, 260'}
              className="w-full rounded-lg border border-border bg-surface p-2 font-mono text-xs"
            />
          </div>
        )}
        <div className="space-y-2">
          <div className="text-xs font-medium text-fg-muted">{t('opt.parameters')}</div>
          {rows.map((r) => (
            <div key={r.id} className="flex items-end gap-1.5">
              <span className="min-w-0 flex-1 truncate pb-1.5 text-xs font-medium">{r.key}</span>
              <div className="w-20">
                <NumCell label={t('sens.min')} value={r.min} onChange={(v) => update(r.id, { min: v })} />
              </div>
              <div className="w-20">
                <NumCell label={t('sens.max')} value={r.max} onChange={(v) => update(r.id, { max: v })} />
              </div>
              <button className="p-1.5 text-fg-subtle hover:text-danger" onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))} aria-label={t('common.remove')}>
                <Trash2 className="size-3.5" />
              </button>
            </div>
          ))}
          {unused.length > 0 && (
            <select
              value=""
              onChange={(e) => {
                const c = constants.find((x) => x.key === e.target.value);
                if (!c) return;
                const v = c.value;
                setRows((rs) => [
                  ...rs,
                  { id: ++seq, key: c.key, min: c.range?.min ?? (v === 0 ? 0 : Math.min(v * 0.1, v * 10)), max: c.range?.max ?? (v === 0 ? 1 : Math.max(v * 0.1, v * 10)), initial: v },
                ]);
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
        <NumCell label={t('opt.iterations')} value={maxIter} onChange={(v) => setMaxIter(Math.max(10, Math.min(10000, Math.round(v))))} />
        {progress === null ? (
          <Button variant="primary" className="w-full" disabled={!rows.length || !compileOk || !targetKey} onClick={() => void run()}>
            <Play />
            {t('opt.run')}
          </Button>
        ) : (
          <Button variant="outline" className="w-full" onClick={stop}>
            <Square />
            {t('opt.running')} {progress.it > 0 && `#${progress.it}`} {progress.best !== undefined && `· ${formatNumber(Math.abs(progress.best))}`}
          </Button>
        )}
      </div>
      <div className="scrollbar-thin min-w-0 flex-1 overflow-y-auto p-4">
        {!result ? (
          <EmptyState icon={<Target />} title={t('opt.title')} description={t('opt.description')} />
        ) : (
          <div className="max-w-xl space-y-4">
            <div className="flex items-baseline gap-3">
              <div className="text-sm font-semibold">{t('opt.best')}</div>
              <div className="text-xs text-fg-muted">
                {t('opt.payoff')}: <span className="font-mono text-fg">{formatNumber(result.value, 6)}</span> · {t('opt.iterations')}: {result.iterations}
                {result.converged ? ' ✓' : ''}
              </div>
            </div>
            <table className="w-full text-sm">
              <tbody>
                {Object.entries(result.best).map(([k, v]) => (
                  <tr key={k} className="border-b border-border">
                    <td className="py-1.5 pr-4">{k}</td>
                    <td className="py-1.5 text-right font-mono tabular-nums">{formatNumber(v, 6)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={tryInLiveTuning}>
                <Zap />
                {t('panels.liveTuning')}
              </Button>
              <Button size="sm" variant="outline" onClick={saveScenario} disabled={readOnly}>
                <Save />
                {t('opt.saveScenario')}
              </Button>
              <Button size="sm" variant="outline" onClick={applyToModel} disabled={readOnly}>
                <Upload />
                {t('opt.apply')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
