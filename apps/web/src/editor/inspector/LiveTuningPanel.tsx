import { RotateCcw, Save, Search, Upload, Zap } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import { newId } from '@sysdynlab/model';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState, Slider, Switch } from '@/components/ui/misc';
import { formatNumber, SERIES_COLORS } from '@/lib/utils';
import { useAnnounceSlider, useSliderMovers } from '../canvas/ConstantSliders';
import { useEditor, useSessionState } from '../session/hooks';
import { useSim } from '../sim/simStore';
import type { ConstantInfo } from '../sim/protocol';
import { sliderRange } from '../sim/sliderRange';

export function LiveTuningPanel() {
  const { t } = useTranslation();
  const { sim, actions } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  const { liveTuning, constants, overrides, shared } = useSim(
    useShallow((s) => ({ liveTuning: s.liveTuning, constants: s.constants, overrides: s.overrides, shared: s.syncSliders })),
  );
  // viewers follow shared sliders but cannot move them
  const locked = readOnly && shared;
  const movers = useSliderMovers(shared);
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return constants.filter((c) => !s || c.key.toLowerCase().includes(s)).sort((a, b) => a.key.localeCompare(b.key));
  }, [constants, q]);

  if (!liveTuning) {
    return (
      <EmptyState
        icon={<Zap />}
        title={t('liveTuning.title')}
        description={t('liveTuning.description')}
        action={
          <Button variant="primary" onClick={() => sim.setLiveTuning(true)}>
            <Zap />
            {t('liveTuning.start')}
          </Button>
        }
      />
    );
  }
  const changed = Object.keys(overrides).length;

  const saveScenario = () => {
    const name = window.prompt(t('liveTuning.scenarioName'), t('liveTuning.defaultScenario', { n: new Date().toLocaleTimeString() }));
    if (!name) return;
    actions.saveScenario({ id: newId('s'), name, overrides: { ...overrides }, color: SERIES_COLORS[(Math.random() * SERIES_COLORS.length) | 0] });
    toast.success(t('liveTuning.scenarioSaved'));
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
    toast.success(t('liveTuning.applied'));
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-sm font-semibold">{t('liveTuning.title')}</div>
          <div className="text-xs text-fg-muted">{t('liveTuning.active', { count: constants.length })}</div>
        </div>
        <Button size="sm" variant="outline" onClick={() => sim.setLiveTuning(false)}>
          {t('liveTuning.stop')}
        </Button>
      </div>
      <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border px-3 py-2">
        <Switch className="mt-0.5" checked={shared} onCheckedChange={(on) => sim.setSyncSliders(on)} />
        <span className="text-xs">
          <span className="font-medium text-fg">{t('liveTuning.sync')}</span>
          <span className="mt-0.5 block text-fg-muted">
            {!shared ? t('liveTuning.syncOffHint') : locked ? t('liveTuning.syncViewerHint') : t('liveTuning.syncOnHint')}
          </span>
        </span>
      </label>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('liveTuning.search')} className="h-8 pl-8 text-xs" />
      </div>
      {changed > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {!locked && (
            <Button size="sm" variant="ghost" onClick={() => sim.resetOverrides()}>
              <RotateCcw />
              {t('liveTuning.resetAll')}
            </Button>
          )}
          {!readOnly && (
            <Button size="sm" variant="ghost" onClick={saveScenario}>
              <Save />
              {t('liveTuning.saveScenario')}
            </Button>
          )}
          {!readOnly && (
            <Button size="sm" variant="ghost" onClick={applyToModel}>
              <Upload />
              {t('liveTuning.applyToModel')}
            </Button>
          )}
        </div>
      )}
      {list.length === 0 && <p className="text-xs text-fg-muted">{t('liveTuning.noConstants')}</p>}
      <div className="space-y-4">
        {list.map((c) => (
          <ConstantRow
            key={c.key}
            c={c}
            value={overrides[c.key]}
            shared={shared}
            locked={locked}
            mover={movers.get(c.key)?.user}
          />
        ))}
      </div>
    </div>
  );
}

function ConstantRow({
  c,
  value,
  shared,
  locked,
  mover,
}: {
  c: ConstantInfo;
  value: number | undefined;
  shared: boolean;
  locked: boolean;
  mover?: { name: string; color: string };
}) {
  const { t } = useTranslation();
  const { sim } = useEditor();
  const announce = useAnnounceSlider(c.key, shared);
  const r = sliderRange(c);
  const cur = value ?? c.value;
  const isChanged = value !== undefined;
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2 text-xs">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className={isChanged ? 'font-medium text-primary' : 'text-fg'}>{c.key}</span>
          {mover && (
            <span
              className="truncate rounded px-1 text-[10px] leading-4 font-medium text-white"
              style={{ background: mover.color }}
              title={t('liveTuning.peerMoving', { name: mover.name })}
            >
              {mover.name}
            </span>
          )}
        </span>
        <span className="flex items-center gap-1">
          <input
            key={`${c.key}-${cur}`}
            defaultValue={formatNumber(cur, 6).replace(/,/g, '')}
            readOnly={locked}
            aria-label={c.key}
            className="h-6 w-20 rounded border border-transparent bg-transparent px-1 text-right font-mono tabular-nums hover:border-border focus:border-primary focus:outline-none read-only:hover:border-transparent"
            onBlur={(e) => {
              const n = Number(e.target.value);
              if (!locked && Number.isFinite(n) && n !== cur) sim.setOverride(c.key, n === c.value ? undefined : n);
            }}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
          {isChanged && !locked && (
            <button className="text-fg-subtle hover:text-fg" onClick={() => sim.setOverride(c.key, undefined)} aria-label={t('liveTuning.reset')}>
              <RotateCcw className="size-3" />
            </button>
          )}
        </span>
      </div>
      <Slider
        min={r.min}
        max={r.max}
        step={r.step}
        value={[cur]}
        disabled={locked}
        onValueChange={([v]) => {
          announce.onMove();
          sim.setOverride(c.key, v);
        }}
        onValueCommit={announce.onRelease}
      />
      <div className="mt-0.5 flex justify-between text-[10px] text-fg-subtle tabular-nums">
        <span>{formatNumber(r.min, 3)}</span>
        <span>{formatNumber(r.max, 3)}</span>
      </div>
    </div>
  );
}
