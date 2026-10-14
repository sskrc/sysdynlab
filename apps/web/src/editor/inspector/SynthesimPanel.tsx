import { RotateCcw, Save, Search, Upload, Zap } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import { newId } from '@webvensim/model';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState, Slider } from '@/components/ui/misc';
import { formatNumber, SERIES_COLORS } from '@/lib/utils';
import { useEditor, useSessionState } from '../session/hooks';
import { useSim } from '../sim/simStore';
import { sliderRange } from '../sim/sliderRange';

export function SynthesimPanel() {
  const { t } = useTranslation();
  const { sim, actions } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  const { synthesim, constants, overrides } = useSim(useShallow((s) => ({ synthesim: s.synthesim, constants: s.constants, overrides: s.overrides })));
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return constants.filter((c) => !s || c.key.toLowerCase().includes(s)).sort((a, b) => a.key.localeCompare(b.key));
  }, [constants, q]);

  if (!synthesim) {
    return (
      <EmptyState
        icon={<Zap />}
        title={t('synthesim.title')}
        description={t('synthesim.description')}
        action={
          <Button variant="primary" onClick={() => sim.setSynthesim(true)}>
            <Zap />
            {t('synthesim.start')}
          </Button>
        }
      />
    );
  }
  const changed = Object.keys(overrides).length;

  const saveScenario = () => {
    const name = window.prompt(t('synthesim.scenarioName'), t('synthesim.defaultScenario', { n: new Date().toLocaleTimeString() }));
    if (!name) return;
    actions.saveScenario({ id: newId('s'), name, overrides: { ...overrides }, color: SERIES_COLORS[(Math.random() * SERIES_COLORS.length) | 0] });
    toast.success(t('synthesim.scenarioSaved'));
  };
  const applyToModel = () => {
    const m = actions.model;
    actions.transact(() => {
      for (const [key, value] of Object.entries(overrides)) {
        const c = constants.find((x) => x.key === key);
        if (!c || key.includes('[')) continue;
        const v = m.variables[c.varId];
        if (v) actions.updateVariable(v.id, { equation: String(value) });
      }
    });
    sim.resetOverrides();
    toast.success(t('synthesim.applied'));
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-sm font-semibold">{t('synthesim.title')}</div>
          <div className="text-xs text-fg-muted">{t('synthesim.active', { count: constants.length })}</div>
        </div>
        <Button size="sm" variant="outline" onClick={() => sim.setSynthesim(false)}>
          {t('synthesim.stop')}
        </Button>
      </div>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('synthesim.search')} className="h-8 pl-8 text-xs" />
      </div>
      {changed > 0 && (
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="ghost" onClick={() => sim.resetOverrides()}>
            <RotateCcw />
            {t('synthesim.resetAll')}
          </Button>
          {!readOnly && (
            <Button size="sm" variant="ghost" onClick={saveScenario}>
              <Save />
              {t('synthesim.saveScenario')}
            </Button>
          )}
          {!readOnly && (
            <Button size="sm" variant="ghost" onClick={applyToModel}>
              <Upload />
              {t('synthesim.applyToModel')}
            </Button>
          )}
        </div>
      )}
      {list.length === 0 && <p className="text-xs text-fg-muted">{t('synthesim.noConstants')}</p>}
      <div className="space-y-4">
        {list.map((c) => {
          const r = sliderRange(c);
          const cur = overrides[c.key] ?? c.value;
          const isChanged = c.key in overrides;
          return (
            <div key={c.key}>
              <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                <span className={isChanged ? 'font-medium text-primary' : 'text-fg'}>{c.key}</span>
                <span className="flex items-center gap-1">
                  <input
                    key={`${c.key}-${cur}`}
                    defaultValue={formatNumber(cur, 6).replace(/,/g, '')}
                    className="h-6 w-20 rounded border border-transparent bg-transparent px-1 text-right font-mono tabular-nums hover:border-border focus:border-primary focus:outline-none"
                    onBlur={(e) => {
                      const n = Number(e.target.value);
                      if (Number.isFinite(n)) sim.setOverride(c.key, n === c.value ? undefined : n);
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                  />
                  {isChanged && (
                    <button className="text-fg-subtle hover:text-fg" onClick={() => sim.setOverride(c.key, undefined)} aria-label={t('synthesim.reset')}>
                      <RotateCcw className="size-3" />
                    </button>
                  )}
                </span>
              </div>
              <Slider min={r.min} max={r.max} step={r.step} value={[cur]} onValueChange={([v]) => sim.setOverride(c.key, v)} />
              <div className="mt-0.5 flex justify-between text-[10px] text-fg-subtle tabular-nums">
                <span>{formatNumber(r.min, 3)}</span>
                <span>{formatNumber(r.max, 3)}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
