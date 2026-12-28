import { canonicalName, type Model } from '@sysdynlab/model';
import type { Diagnostic } from '../diagnostics';
import { referencedNames } from '../parser/text';

/**
 * Compares the sketch with the equations (like Vensim's "Check Model"):
 * - sketch.missingLink: an equation uses a variable but no arrow is drawn
 * - sketch.unusedLink: an arrow is drawn but the target's equation does not use the source
 * Both are reported with severity 'info'.
 */
export function checkSketch(model: Model): Diagnostic[] {
  const out: Diagnostic[] = [];
  const vars = Object.values(model.variables ?? {});
  const byName = new Map(vars.map((v) => [canonicalName(v.name), v]));
  const deps = new Map<string, Set<string>>();
  for (const v of vars) {
    const set = new Set<string>();
    const texts = [v.equation, v.initial, ...(v.elementEquations ?? []).flatMap((d) => [d.equation, d.initial])];
    for (const t of texts) {
      if (!t) continue;
      for (const n of referencedNames(t)) {
        const target = byName.get(n);
        if (target && target.id !== v.id) set.add(target.id);
      }
    }
    deps.set(v.id, set);
  }

  const elementVar = new Map<string, string>();
  const placed = new Set<string>();
  for (const e of Object.values(model.elements ?? {})) {
    if ('varId' in e && e.varId) {
      elementVar.set(e.id, e.varId);
      placed.add(e.varId);
    }
  }
  const linked = new Set<string>();
  for (const c of Object.values(model.connectors ?? {})) {
    const a = elementVar.get(c.from);
    const b = elementVar.get(c.to);
    if (!a || !b) continue;
    linked.add(`${a}>${b}`);
    const target = model.variables[b];
    if (target && !deps.get(b)?.has(a)) {
      out.push({
        severity: 'info',
        code: 'sketch.unusedLink',
        params: { from: model.variables[a]?.name ?? '?', to: target.name },
        message: `There is an arrow from ${model.variables[a]?.name} to ${target.name}, but ${target.name} does not use it`,
        varId: b,
        varName: target.name,
      });
    }
  }
  // pipes: flow <-> stock relations
  for (const e of Object.values(model.elements ?? {})) {
    if (e.type !== 'flow') continue;
    for (const end of [e.from, e.to]) {
      const s = elementVar.get(end);
      if (s) {
        linked.add(`${e.varId}>${s}`);
        linked.add(`${s}>${e.varId}`);
      }
    }
  }
  for (const v of vars) {
    if (!placed.has(v.id)) continue;
    for (const d of deps.get(v.id) ?? []) {
      if (!placed.has(d) || linked.has(`${d}>${v.id}`)) continue;
      out.push({
        severity: 'info',
        code: 'sketch.missingLink',
        params: { from: model.variables[d]?.name ?? '?', to: v.name },
        message: `${v.name} uses ${model.variables[d]?.name}, but no arrow is drawn`,
        varId: v.id,
        varName: v.name,
      });
    }
  }
  return out;
}
