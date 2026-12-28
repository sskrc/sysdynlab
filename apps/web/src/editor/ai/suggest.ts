import { parseExpression, referencedNames } from '@sysdynlab/engine';
import { modelContextText } from '@sysdynlab/edit/model-text';
import { canonicalName, type Model } from '@sysdynlab/model';
import { useMemo } from 'react';
import { useEditor, useSessionState } from '../session/hooks';
import { fetchSuggestion } from './client';
import type { GhostSource } from './ghost';
import { pickedModel, useAiPrefs } from './prefs';

/** Names of the variables with an arrow into `varId`. */
export function inputNames(m: Model, varId: string): string[] {
  const mine = new Set(Object.values(m.elements).filter((e) => 'varId' in e && e.varId === varId).map((e) => e.id));
  const names = new Set<string>();
  for (const c of Object.values(m.connectors)) {
    if (!mine.has(c.to)) continue;
    const from = m.elements[c.from];
    if (!from || !('varId' in from) || from.varId === varId) continue;
    const n = m.variables[from.varId]?.name;
    if (n) names.add(n);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

/**
 * The part of a predicted expression that follows what the user typed, or null when the
 * prediction does not continue the typed text, does not parse or uses names the model does
 * not have (the language model made them up).
 */
export function ghostFor(typed: string, predicted: string, model: Model): string | null {
  const full = predicted.trim();
  if (!full) return null;
  let rest: string;
  if (!typed.trim()) rest = full;
  else if (full.toLowerCase().startsWith(typed.toLowerCase())) rest = full.slice(typed.length);
  else if (full.toLowerCase().startsWith(typed.trimEnd().toLowerCase())) {
    // the user ended with a space the prediction does not have
    rest = full.slice(typed.trimEnd().length).trimStart();
  } else return null;
  if (!rest.trim()) return null;
  const whole = typed.trim() ? typed + rest : rest;
  if (parseExpression(whole).errors.length) return null;
  const known = new Set<string>();
  for (const v of Object.values(model.variables)) known.add(canonicalName(v.name));
  for (const d of Object.values(model.dimensions)) {
    known.add(canonicalName(d.name));
    for (const e of d.elements) known.add(canonicalName(e));
  }
  if (referencedNames(whole).some((n) => !known.has(n))) return null;
  return rest;
}

/**
 * The prediction source of an equation field of the inspector, or undefined when predictions
 * are off (no AI on the server, turned off by the user, a viewer, a field without them).
 */
export function useEquationSuggest(varId: string, field: 'equation' | 'initial'): GhostSource | undefined {
  const ctx = useEditor();
  const on = useAiPrefs((s) => s.suggest);
  const readOnly = useSessionState((s) => s.readOnly);
  const enabled = ctx.features.aiSuggest && on && !readOnly;
  return useMemo<GhostSource | undefined>(() => {
    if (!enabled) return undefined;
    return async (text, signal) => {
      const model = ctx.session.store.getModel();
      const v = model.variables[varId];
      if (!v || (v.kind !== 'stock' && v.kind !== 'flow' && v.kind !== 'aux')) return null;
      // a stock's net rate follows its flows; a lookup's input is not an equation to guess
      if (field === 'equation' && (v.kind === 'stock' || v.lookup)) return null;
      const predicted = await fetchSuggestion(
        {
          projectId: ctx.project.id,
          ...pickedModel('suggest'),
          field,
          variable: {
            name: v.name,
            kind: v.kind,
            ...(v.units ? { units: v.units } : {}),
            ...(v.doc ? { doc: v.doc.slice(0, 2000) } : {}),
            inputs: inputNames(model, varId).slice(0, 100),
            ...(v.subscripts?.length ? { subscripts: v.subscripts } : {}),
          },
          text,
          model: modelContextText(model, 8000),
        },
        signal,
      );
      return predicted ? ghostFor(text, predicted, ctx.session.store.getModel()) : null;
    };
  }, [enabled, ctx, varId, field]);
}
