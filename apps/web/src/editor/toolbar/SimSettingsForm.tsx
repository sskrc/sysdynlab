import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { IntegrationMethod, SimSettings } from '@sysdynlab/model';
import { Field, Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useEditor, useModel, useSessionState } from '../session/hooks';

const TIME_UNITS = ['Second', 'Minute', 'Hour', 'Day', 'Week', 'Month', 'Quarter', 'Year'];

/** Editor for INITIAL TIME / FINAL TIME / TIME STEP / SAVEPER / method / time units. */
export function SimSettingsForm() {
  const { t } = useTranslation();
  const { actions } = useEditor();
  const settings = useModel((m) => m.settings);
  const readOnly = useSessionState((s) => s.readOnly);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <NumberField label={t('settings.initialTime')} value={settings.initialTime} disabled={readOnly} onCommit={(v) => actions.updateSettings({ initialTime: v })} />
        <NumberField label={t('settings.finalTime')} value={settings.finalTime} disabled={readOnly} onCommit={(v) => actions.updateSettings({ finalTime: v })} />
        <NumberField
          label={t('settings.timeStep')}
          value={settings.timeStep}
          disabled={readOnly}
          positive
          onCommit={(v) => actions.updateSettings({ timeStep: v })}
        />
        <NumberField
          label={t('settings.saveStep')}
          value={settings.saveStep ?? settings.timeStep}
          disabled={readOnly}
          positive
          onCommit={(v) => actions.updateSettings({ saveStep: v })}
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('settings.timeUnits')}>
          <UnitsInput value={settings.timeUnits} disabled={readOnly} onCommit={(v) => actions.updateSettings({ timeUnits: v })} />
        </Field>
        <Field label={t('settings.method')}>
          <Select<IntegrationMethod>
            value={settings.method}
            disabled={readOnly}
            onValueChange={(v) => actions.updateSettings({ method: v })}
            options={[
              { value: 'euler', label: 'Euler' },
              { value: 'rk2', label: 'Runge-Kutta 2' },
              { value: 'rk4', label: 'Runge-Kutta 4' },
            ]}
          />
        </Field>
      </div>
      <SettingsWarning settings={settings} />
    </div>
  );
}

function SettingsWarning({ settings }: { settings: SimSettings }) {
  const { t } = useTranslation();
  const steps = (settings.finalTime - settings.initialTime) / settings.timeStep;
  if (settings.finalTime <= settings.initialTime) return <p className="text-xs text-danger">{t('settings.finalBeforeInitial')}</p>;
  if (steps > 2_000_000) return <p className="text-xs text-warning">{t('settings.tooManySteps', { steps: Math.round(steps).toLocaleString() })}</p>;
  return <p className="text-xs text-fg-subtle">{t('settings.stepsInfo', { steps: Math.round(steps).toLocaleString() })}</p>;
}

function UnitsInput({ value, onCommit, disabled }: { value: string; onCommit: (v: string) => void; disabled?: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <>
      <Input
        list="sdl-time-units"
        value={v}
        disabled={disabled}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => v.trim() && v !== value && onCommit(v.trim())}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        className="h-8"
      />
      <datalist id="sdl-time-units">
        {TIME_UNITS.map((u) => (
          <option key={u} value={u} />
        ))}
      </datalist>
    </>
  );
}

export function NumberField({
  label,
  value,
  onCommit,
  disabled,
  positive,
}: {
  label: string;
  value: number;
  onCommit: (v: number) => void;
  disabled?: boolean;
  positive?: boolean;
}) {
  const [text, setText] = useState(String(value));
  const [err, setErr] = useState(false);
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = evalNumber(text);
    if (n === null || (positive && n <= 0)) {
      setErr(true);
      return;
    }
    setErr(false);
    if (n !== value) onCommit(n);
  };
  return (
    <Field label={label}>
      <Input
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
        className={err ? 'h-8 border-danger' : 'h-8'}
        inputMode="decimal"
      />
    </Field>
  );
}

/** Accepts plain numbers and simple fractions like "1/16" or "0.25". */
export function evalNumber(s: string): number | null {
  const txt = s.trim();
  if (!txt) return null;
  const m = /^(-?[\d.]+(?:e-?\d+)?)\s*\/\s*([\d.]+(?:e-?\d+)?)$/i.exec(txt);
  if (m) {
    const r = Number(m[1]) / Number(m[2]);
    return Number.isFinite(r) ? r : null;
  }
  const n = Number(txt);
  return Number.isFinite(n) ? n : null;
}
