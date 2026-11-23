import type { Model } from '@webvensim/model';
import { describeModel, type VariableSummary } from './describe';

function variableLine(v: VariableSummary, maxEq: number): string {
  const cut = (s: string) => {
    const one = s.replace(/\s+/g, ' ').trim();
    return one.length > maxEq ? `${one.slice(0, maxEq)}…` : one;
  };
  const head = [v.kind, v.units].filter(Boolean).join(', ');
  let line = `- ${v.name}${v.subscripts?.length ? `[${v.subscripts.join(',')}]` : ''} (${head})`;
  if (v.kind === 'flow') line += ` from ${v.from ?? 'cloud'} to ${v.to ?? 'cloud'}`;
  if (v.lookup) {
    const pts = v.lookup.points;
    line += ` table of ${Array.isArray(pts) ? pts.length : pts} points`;
  }
  if (v.equation !== undefined && v.equation !== '') line += ` = ${cut(v.equation)}`;
  else if (v.kind !== 'lookup' && v.kind !== 'data') line += ' = (empty)';
  if (v.kind === 'stock') line += `; initial ${v.initial ? cut(v.initial) : '(empty)'}`;
  if (v.elementEquations?.length) line += `; +${v.elementEquations.length} per-element definitions`;
  if (v.doc) line += ` — ${cut(v.doc)}`;
  if (v.views && v.views.length !== 1) line += v.views.length ? ` [views: ${v.views.join(', ')}]` : ' [not drawn]';
  else if (v.views) line += ` [view: ${v.views[0]}]`;
  return line;
}

/**
 * The open model as compact text for a language model: settings, views,
 * subscripts, one line per variable and scenarios. Long equations are
 * shortened and, past `maxChars`, variables are left out (with a note);
 * `get_variables` reads them in full.
 */
export function modelContextText(model: Model, maxChars = 24_000): string {
  const s = describeModel(model);
  const st = s.settings;
  const head = [
    `Simulation: time ${st.initialTime} to ${st.finalTime} ${st.timeUnits}, time step ${st.timeStep}${st.saveStep && st.saveStep !== st.timeStep ? `, save every ${st.saveStep}` : ''}, method ${st.method}`,
    `Views (diagram sheets): ${s.views.map((v) => `"${v.name}"`).join(', ') || 'none'}`,
  ];
  if (s.description) head.unshift(`Description: ${s.description.replace(/\s+/g, ' ').slice(0, 500)}`);
  if (s.dimensions.length) head.push(`Subscript ranges: ${s.dimensions.map((d) => `${d.name}: ${d.elements.join(', ')}`).join('; ')}`);
  const tail = s.scenarios.length ? [`Scenarios: ${s.scenarios.map((x) => `"${x.name}" (${Object.keys(x.overrides).length} constants)`).join(', ')}`] : [];

  const build = (maxEq: number): string[] => s.variables.map((v) => variableLine(v, maxEq));
  const budget = maxChars - head.join('\n').length - tail.join('\n').length - 200;
  let lines = build(400);
  if (lines.join('\n').length > budget) lines = build(80);
  let shown = lines.length;
  if (lines.join('\n').length > budget) {
    // keep a fifth of the room for the names of the variables left out
    const room = budget * 0.8;
    let total = 0;
    shown = 0;
    while (shown < lines.length && total + lines[shown]!.length + 1 <= room) total += lines[shown++]!.length + 1;
  }
  const vars = [`Variables (${s.variables.length}):`, ...lines.slice(0, shown)];
  if (!s.variables.length) vars.push('(none: the model is empty)');
  if (shown < lines.length) {
    let names = s.variables.slice(shown).map((v) => v.name).join(', ');
    const max = Math.max(100, Math.floor(budget * 0.2) - 80);
    if (names.length > max) names = `${names.slice(0, max)}…`;
    vars.push(`… ${lines.length - shown} more variables not listed (get_variables reads them): ${names}`);
  }
  return [...head, ...vars, ...tail].join('\n');
}
