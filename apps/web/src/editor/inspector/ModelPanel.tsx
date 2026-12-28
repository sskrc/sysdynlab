import { Eye, EyeOff, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { newId, type Scenario } from '@sysdynlab/model';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';
import { SERIES_COLORS, cn } from '@/lib/utils';
import { useEditor, useModel, useSessionState } from '../session/hooks';
import { useSim } from '../sim/simStore';
import { SimSettingsForm } from '../toolbar/SimSettingsForm';
import { Section } from './VariablePanel';

export function ModelPanel() {
  const { t } = useTranslation();
  const { actions } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  const description = useModel((m) => m.info.description ?? '');
  const [desc, setDesc] = useState(description);
  useEffect(() => setDesc(description), [description]);
  const stats = useModel((m) => {
    const vars = Object.values(m.variables);
    return {
      stock: vars.filter((v) => v.kind === 'stock').length,
      flow: vars.filter((v) => v.kind === 'flow').length,
      aux: vars.filter((v) => v.kind === 'aux').length,
      lookup: vars.filter((v) => v.kind === 'lookup' || v.kind === 'data').length,
      connectors: Object.keys(m.connectors).length,
      views: Object.keys(m.views).length,
      dims: Object.keys(m.dimensions).length,
    };
  });
  return (
    <div className="space-y-6">
      <Section title={t('model.simulation')}>
        <SimSettingsForm />
      </Section>
      <Section title={t('model.description')}>
        <Textarea
          rows={3}
          value={desc}
          disabled={readOnly}
          placeholder={t('model.descriptionPlaceholder')}
          onChange={(e) => setDesc(e.target.value)}
          onBlur={() => desc !== description && actions.updateInfo({ description: desc || undefined })}
        />
      </Section>
      <Section title={t('model.statistics')}>
        <div className="grid grid-cols-3 gap-2">
          {(Object.entries(stats) as [string, number][]).map(([k, n]) => (
            <div key={k} className="rounded-lg bg-surface-2 px-2.5 py-2">
              <div className="text-base font-semibold tabular-nums">{n}</div>
              <div className="text-[11px] text-fg-muted">{t(`model.stats.${k}`)}</div>
            </div>
          ))}
        </div>
      </Section>
      <ScenariosSection />
    </div>
  );
}

function ScenariosSection() {
  const { t } = useTranslation();
  const { actions } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  const scenarios = useModel((m) => Object.values(m.scenarios).sort((a, b) => a.name.localeCompare(b.name)));
  const { compare, scenarioRuns, overrides } = useSim(useShallow((s) => ({ compare: s.compare, scenarioRuns: s.scenarioRuns, overrides: s.overrides })));
  const [editing, setEditing] = useState<string | null>(null);

  const add = () => {
    const sc: Scenario = {
      id: newId('s'),
      name: t('model.newScenario', { n: scenarios.length + 1 }),
      overrides: { ...overrides },
      color: SERIES_COLORS[(scenarios.length + 3) % SERIES_COLORS.length],
    };
    actions.saveScenario(sc);
    setEditing(sc.id);
  };
  const toggleCompare = (runId: string) => {
    const c = useSim.getState().compare;
    useSim.setState({ compare: c.includes(runId) ? c.filter((x) => x !== runId) : [...c, runId] });
  };

  return (
    <Section
      title={t('model.scenarios')}
      hint={t('model.scenariosHint')}
      action={
        !readOnly && (
          <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[11px]" onClick={add}>
            <Plus />
            {t('model.addScenario')}
          </Button>
        )
      }
    >
      {scenarios.length === 0 && <p className="text-xs text-fg-subtle">{t('model.noScenarios')}</p>}
      <div className="space-y-2">
        {scenarios.map((sc) => {
          const runId = scenarioRuns[sc.id]?.id ?? `scenario:${sc.id}`;
          const shown = compare.includes(runId);
          return (
            <div key={sc.id} className="rounded-lg border border-border">
              <div className="flex items-center gap-2 px-2.5 py-1.5">
                <span className="size-2.5 rounded-full" style={{ background: sc.color ?? SERIES_COLORS[3] }} />
                <button className="min-w-0 flex-1 truncate text-left text-sm" onClick={() => setEditing(editing === sc.id ? null : sc.id)}>
                  {sc.name}
                </button>
                <span className="text-[11px] text-fg-subtle">{t('model.overrideCount', { count: Object.keys(sc.overrides).length })}</span>
                <Button size="icon-sm" variant="ghost" onClick={() => toggleCompare(runId)} aria-label={t('model.showInGraph')} title={t('model.showInGraph')}>
                  {shown ? <Eye className="text-primary" /> : <EyeOff />}
                </Button>
                {!readOnly && (
                  <Button size="icon-sm" variant="ghost" onClick={() => actions.deleteScenario(sc.id)} aria-label={t('common.delete')}>
                    <Trash2 />
                  </Button>
                )}
              </div>
              {editing === sc.id && <ScenarioEditor sc={sc} readOnly={readOnly} />}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function ScenarioEditor({ sc, readOnly }: { sc: Scenario; readOnly: boolean }) {
  const { t } = useTranslation();
  const { actions } = useEditor();
  const constants = useSim((s) => s.constants);
  const [name, setName] = useState(sc.name);
  const [text, setText] = useState(
    Object.entries(sc.overrides)
      .map(([k, v]) => `${k} = ${v}`)
      .join('\n'),
  );
  const [error, setError] = useState<string | null>(null);
  const save = () => {
    const overrides: Record<string, number> = {};
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      const i = line.lastIndexOf('=');
      const k = line.slice(0, i).trim();
      const v = Number(line.slice(i + 1));
      if (i < 0 || !k || !Number.isFinite(v)) {
        setError(t('model.scenarioParseError', { line }));
        return;
      }
      overrides[k] = v;
    }
    setError(null);
    actions.saveScenario({ ...sc, name: name.trim() || sc.name, overrides });
  };
  return (
    <div className="space-y-2 border-t border-border p-2.5">
      <input
        value={name}
        disabled={readOnly}
        onChange={(e) => setName(e.target.value)}
        onBlur={save}
        className="h-7 w-full rounded-md border border-border bg-surface px-2 text-sm"
      />
      <textarea
        value={text}
        disabled={readOnly}
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        rows={Math.max(3, text.split('\n').length)}
        placeholder={constants[0] ? `${constants[0].key} = ${constants[0].value * 1.5}` : 'contact rate = 6'}
        className={cn('w-full rounded-md border bg-surface px-2 py-1.5 font-mono text-xs', error ? 'border-danger' : 'border-border')}
      />
      {error ? <p className="text-xs text-danger">{error}</p> : <p className="text-[11px] text-fg-subtle">{t('model.scenarioHint')}</p>}
    </div>
  );
}
