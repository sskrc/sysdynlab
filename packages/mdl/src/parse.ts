import {
  DEFAULT_SETTINGS,
  MODEL_SCHEMA_VERSION,
  canonicalName,
  createEmptyModel,
  newId,
  type Dimension,
  type ElementEquation,
  type LookupTable,
  type Model,
  type Variable,
  type VariableKind,
} from '@sysdynlab/model';
import { evalNumeric } from './control';
import {
  convertTabbedArray,
  parseLhs,
  parseSubscriptDef,
  parseUnits,
  splitEntries,
  stripMacros,
  tidyExpr,
  type Lhs,
  type RawEntry,
} from './equations';
import { isExternalLookup, parseLookup } from './lookup';
import { containsCall, findClose, matchWholeCall, startsWithCall } from './scan';
import { buildSketch, graphsFromSketch, parseSketchSection } from './sketch';
import type { MdlWarning, ParseMdlOptions, ParseMdlResult } from './types';

const CONTROL_NAMES = ['initial time', 'final time', 'time step', 'saveper'] as const;
type ControlName = (typeof CONTROL_NAMES)[number];

const DATA_KEYWORD_RE = /^:(INTERPOLATE|RAW|HOLD BACKWARD|LOOK FORWARD|IGNORE)\s*:/i;
const EXTERNAL_RE = /\bGET[\s_]+(XLS|DIRECT|123|VDF|DATA)\b|\bGET[\s_]+DATA[\s_]+AT[\s_]+TIME\b/i;

interface Def {
  kind: 'component' | 'lookup' | 'data';
  lhs: Lhs;
  rhs: string;
  entry: RawEntry;
}

interface AnalyzedDef {
  kind: VariableKind;
  equation: string;
  initial?: string;
  lookup?: LookupTable;
}

export function parseMdl(input: string, opts: ParseMdlOptions = {}): ParseMdlResult {
  const warnings: MdlWarning[] = [];
  const model = createEmptyModel();
  model.views = {};
  model.info = { schemaVersion: MODEL_SCHEMA_VERSION, source: 'vensim-mdl' };

  let text = input.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  // encoding header like {UTF-8} (blank it out to keep line numbers)
  text = text.replace(/^\s*\{[^}\n]*\}/, (m) => m.replace(/[^\n]/g, ' '));

  // `\\\---///` starts the sketch section (some hand-edited files use only two backslashes)
  const marker = /^[ \t]*\\{2,3}---\/\/\//m.exec(text);
  let sketchStart = marker ? marker.index : -1;
  if (sketchStart < 0) {
    const settingsStart = text.indexOf('///---\\\\\\');
    sketchStart = settingsStart;
  }
  const eqText = sketchStart >= 0 ? text.slice(0, sketchStart) : text;
  const sketchText = sketchStart >= 0 ? text.slice(sketchStart) : '';
  const sketchFirstLine = sketchStart >= 0 ? eqText.split('\n').length : 0;

  const { text: noMacros, macros } = stripMacros(eqText);
  for (const m of macros) {
    warnings.push({
      code: 'mdl.macro',
      message: `Macro "${m.name}" is not supported and was skipped`,
      line: m.line,
      varName: m.name,
    });
  }
  const macroNames = macros.map((m) => m.name).filter(Boolean);

  const entries = splitEntries(noMacros);

  const varDefs = new Map<string, { name: string; defs: Def[] }>();
  const control = new Map<ControlName, RawEntry & { rhs: string }>();
  const dimDefs: { name: string; body: string; entry: RawEntry }[] = [];
  const equivalences: { name: string; other: string; entry: RawEntry }[] = [];

  for (const entry of entries) {
    const lhs = parseLhs(entry.eq);
    if (!lhs.name) {
      warnings.push({ code: 'mdl.unparsable', message: `Could not parse definition: ${entry.eq.slice(0, 60)}`, line: entry.line });
      continue;
    }
    const cname = canonicalName(lhs.name);
    const rest = lhs.rest;
    let def: Def | null = null;
    if (rest.startsWith('<->')) {
      equivalences.push({ name: lhs.name, other: rest.slice(3).trim(), entry });
      continue;
    } else if (rest.startsWith('==')) {
      def = { kind: 'component', lhs, rhs: rest.slice(2), entry };
    } else if (rest.startsWith(':=')) {
      def = { kind: 'data', lhs, rhs: rest.slice(2), entry };
    } else if (rest.startsWith('=')) {
      def = { kind: 'component', lhs, rhs: rest.slice(1), entry };
    } else if (rest.startsWith('(')) {
      def = { kind: 'lookup', lhs, rhs: rest, entry };
    } else if (/^:(THE CONDITION|TEST INPUT):/i.test(rest)) {
      warnings.push({
        code: 'mdl.realityCheck',
        message: `Reality check "${lhs.name}" is not supported and was skipped`,
        line: entry.line,
        varName: lhs.name,
      });
      continue;
    } else if (DATA_KEYWORD_RE.test(rest)) {
      const after = rest.replace(DATA_KEYWORD_RE, '').trim();
      def = { kind: 'data', lhs, rhs: after.startsWith(':=') ? after.slice(2) : after, entry };
    } else if (rest.startsWith(':')) {
      dimDefs.push({ name: lhs.name, body: rest.slice(1), entry });
      continue;
    } else if (rest.trim() === '') {
      def = { kind: 'data', lhs, rhs: '', entry };
    } else {
      warnings.push({ code: 'mdl.unparsable', message: `Could not parse definition of "${lhs.name}"`, line: entry.line, varName: lhs.name });
      continue;
    }
    if ((CONTROL_NAMES as readonly string[]).includes(cname) && lhs.subscripts.length === 0) {
      control.set(cname as ControlName, { ...entry, rhs: def.rhs });
      continue;
    }
    let rec = varDefs.get(cname);
    if (!rec) {
      rec = { name: lhs.name, defs: [] };
      varDefs.set(cname, rec);
    }
    rec.defs.push(def);
  }

  /* ---------------- dimensions ---------------- */
  const dimsByName = new Map<string, Dimension>();
  for (const d of dimDefs) {
    const parsed = parseSubscriptDef(d.body);
    if (parsed.external) {
      warnings.push({
        code: 'mdl.externalData',
        message: `Subscript range "${d.name}" is read from an external file and is left empty`,
        line: d.entry.line,
        varName: d.name,
      });
    }
    const dim: Dimension = { id: newId('d'), name: d.name, elements: parsed.elements };
    if (parsed.mappings.length) dim.mappings = parsed.mappings;
    if (d.entry.doc) dim.doc = d.entry.doc;
    dimsByName.set(canonicalName(d.name), dim);
    model.dimensions[dim.id] = dim;
  }
  for (const e of equivalences) {
    const target = dimsByName.get(canonicalName(e.other));
    const dim: Dimension = {
      id: newId('d'),
      name: e.name,
      elements: target ? [...target.elements] : [],
      equivalentTo: e.other,
    };
    if (e.entry.doc) dim.doc = e.entry.doc;
    dimsByName.set(canonicalName(e.name), dim);
    model.dimensions[dim.id] = dim;
  }
  const expandSub = (name: string, depth = 0): string[] => {
    const dim = dimsByName.get(canonicalName(name));
    if (!dim || depth > 10) return [name];
    return dim.elements.flatMap((e) => (dimsByName.has(canonicalName(e)) ? expandSub(e, depth + 1) : [e]));
  };

  /* ---------------- variables ---------------- */
  const vars = new Map<string, Variable>();
  for (const [cname, rec] of varDefs) {
    const defs = expandExcepts(rec.defs, expandSub, warnings);
    if (defs.length === 0) continue;
    const analyzed = defs.map((d) => analyzeDef(d, warnings, macroNames));
    const main = analyzed[0];
    const first = defs[0];
    const variable: Variable = {
      id: newId('var'),
      name: rec.name,
      kind: main.kind,
      equation: main.equation,
    };
    if (main.initial !== undefined) variable.initial = main.initial;
    if (main.lookup) variable.lookup = main.lookup;
    if (first.lhs.subscripts.length) variable.subscripts = first.lhs.subscripts;
    if (defs.length > 1) {
      const extra: ElementEquation[] = [];
      for (let k = 1; k < defs.length; k++) {
        const a = analyzed[k];
        if ((a.kind === 'stock') !== (main.kind === 'stock')) {
          warnings.push({
            code: 'mdl.mixedDefinition',
            message: `Definitions of "${rec.name}" mix stock and non-stock equations`,
            line: defs[k].entry.line,
            varName: rec.name,
          });
        }
        const ee: ElementEquation = { subscripts: defs[k].lhs.subscripts, equation: a.equation };
        if (a.initial !== undefined) ee.initial = a.initial;
        // data definitions carry an empty table only on the variable itself
        if (a.lookup && (a.lookup.points.length > 0 || a.kind === 'lookup')) ee.lookup = a.lookup;
        extra.push(ee);
      }
      variable.elementEquations = extra;
    }
    const unitsSrc = defs.find((d) => d.entry.units.trim() !== '')?.entry.units ?? '';
    const ui = parseUnits(unitsSrc);
    if (ui.units) variable.units = ui.units;
    if (ui.range) variable.range = ui.range;
    const doc = defs.find((d) => d.entry.doc.trim() !== '')?.entry.doc;
    if (doc) variable.doc = doc;
    if (first.entry.group && first.entry.group.toLowerCase() !== 'control') variable.group = first.entry.group;
    if (defs.some((d) => d.entry.flags.some((f) => /:SUPPLEMENTARY/i.test(f)))) variable.supplementary = true;
    model.variables[variable.id] = variable;
    vars.set(cname, variable);
  }

  /* ---------------- control / settings ---------------- */
  const settings = { ...DEFAULT_SETTINGS };
  const evalStack = new Set<string>();
  const cache = new Map<string, number | undefined>();
  const resolve = (name: string): number | undefined => {
    if (name === 'time') return settings.initialTime;
    if (cache.has(name)) return cache.get(name);
    if (evalStack.has(name) || evalStack.size > 20) return undefined;
    let src: string | undefined;
    const ctl = control.get(name as ControlName);
    if (ctl) src = ctl.rhs;
    else {
      const v = vars.get(name);
      if (v && v.kind === 'aux' && !v.subscripts && !v.elementEquations) src = v.equation;
    }
    if (src === undefined) return undefined;
    evalStack.add(name);
    const r = evalNumeric(tidyExpr(src), resolve);
    evalStack.delete(name);
    cache.set(name, r);
    return r;
  };
  const evalControl = (name: ControlName): number | undefined => {
    const ctl = control.get(name);
    if (!ctl) return undefined;
    const v = resolve(name);
    if (v === undefined) {
      warnings.push({
        code: 'mdl.controlExpression',
        message: `Could not evaluate ${name.toUpperCase()} = ${tidyExpr(ctl.rhs)}; using a default`,
        line: ctl.line,
        varName: name.toUpperCase(),
      });
    }
    return v;
  };
  settings.initialTime = 0;
  const it = evalControl('initial time');
  settings.initialTime = it ?? DEFAULT_SETTINGS.initialTime;
  settings.finalTime = evalControl('final time') ?? DEFAULT_SETTINGS.finalTime;
  const ts = evalControl('time step');
  settings.timeStep = ts !== undefined && ts > 0 ? ts : DEFAULT_SETTINGS.timeStep;
  const sp = evalControl('saveper');
  settings.saveStep = sp !== undefined && sp > 0 ? sp : settings.timeStep;
  for (const n of ['final time', 'initial time', 'time step', 'saveper'] as const) {
    const ctl = control.get(n);
    const u = ctl ? parseUnits(ctl.units).units : undefined;
    if (u) {
      settings.timeUnits = u;
      break;
    }
  }
  for (const n of CONTROL_NAMES) {
    if (!control.has(n)) {
      warnings.push({ code: 'mdl.missingControl', message: `${n.toUpperCase()} is not defined; using a default`, varName: n.toUpperCase() });
    }
  }

  /* ---------------- sketch ---------------- */
  const skip = new Set<string>(['time', ...CONTROL_NAMES, ...macroNames.map((m) => canonicalName(m))]);
  if (sketchText) {
    const sk = parseSketchSection(sketchText, sketchFirstLine, warnings);
    if (sk.method) settings.method = sk.method;
    buildSketch(sk, { model, vars, skip, warnings, viewNameFallback: opts.viewNameFallback ?? 'View' });
    graphsFromSketch(sk, model);
  }
  model.settings = settings;
  if (Object.keys(model.views).length === 0) {
    const fallback = createEmptyModel(`${opts.viewNameFallback ?? 'View'} 1`);
    model.views = fallback.views;
  }
  return { model, warnings };
}

/* ------------------------------------------------------------------------ */

function analyzeDef(d: Def, warnings: MdlWarning[], macroNames: string[]): AnalyzedDef {
  const name = d.lhs.name;
  const line = d.entry.line;
  if (d.kind === 'lookup') {
    const table = parseLookup(d.rhs);
    if (!table) {
      if (isExternalLookup(d.rhs)) {
        warnings.push({ code: 'mdl.externalData', message: `Lookup "${name}" is read from an external file`, line, varName: name });
        // keep the call text so that it survives a round trip
        const t = d.rhs.trim();
        const inner = t.startsWith('(') && findClose(t, 0) === t.length - 1 ? t.slice(1, -1) : t;
        return { kind: 'lookup', equation: tidyExpr(inner), lookup: { points: [] } };
      } else {
        warnings.push({ code: 'mdl.badLookup', message: `Could not parse lookup table of "${name}"`, line, varName: name });
      }
      return { kind: 'lookup', equation: '', lookup: { points: [] } };
    }
    return { kind: 'lookup', equation: '', lookup: table };
  }
  if (d.kind === 'data') {
    const eq = tidyExpr(d.rhs);
    warnings.push({
      code: 'mdl.externalData',
      message: eq ? `Data variable "${name}" (${eq.slice(0, 40)}) needs external data` : `Data variable "${name}" needs external data`,
      line,
      varName: name,
    });
    return { kind: 'data', equation: eq, lookup: { points: [] } };
  }
  let rhs = d.rhs;
  if (startsWithCall(rhs, 'TABBED ARRAY')) {
    const open = rhs.indexOf('(');
    const close = findClose(rhs, open);
    if (open >= 0 && close > open) rhs = convertTabbedArray(rhs.slice(open + 1, close));
  }
  if (startsWithCall(rhs, 'A FUNCTION OF')) return { kind: 'aux', equation: '' };
  if (isExternalLookup(rhs) && (matchWholeCall(rhs, 'GET XLS LOOKUPS') || matchWholeCall(rhs, 'GET DIRECT LOOKUPS'))) {
    warnings.push({ code: 'mdl.externalData', message: `Lookup "${name}" is read from an external file`, line, varName: name });
    return { kind: 'lookup', equation: tidyExpr(rhs), lookup: { points: [] } };
  }
  if (EXTERNAL_RE.test(rhs)) {
    warnings.push({ code: 'mdl.externalData', message: `"${name}" reads external data (${tidyExpr(rhs).slice(0, 40)})`, line, varName: name });
  }
  for (const m of macroNames) {
    if (containsCall(rhs, m)) {
      warnings.push({ code: 'mdl.macroUsed', message: `"${name}" uses unsupported macro "${m}"`, line, varName: name });
    }
  }
  const integ = matchWholeCall(rhs, 'INTEG');
  if (integ) {
    if (integ.length === 2) return { kind: 'stock', equation: argExpr(integ[0]), initial: argExpr(integ[1]) };
    warnings.push({ code: 'mdl.badInteg', message: `INTEG of "${name}" must have 2 arguments`, line, varName: name });
  }
  const wl = matchWholeCall(rhs, 'WITH LOOKUP');
  if (wl && wl.length === 2) {
    const table = parseLookup(wl[1]);
    if (table) return { kind: 'aux', equation: argExpr(wl[0]), lookup: table };
    warnings.push({ code: 'mdl.badLookup', message: `Could not parse WITH LOOKUP table of "${name}"`, line, varName: name });
  }
  return { kind: 'aux', equation: tidyExpr(rhs) };
}

/** Tidies a function argument; Vensim's `A FUNCTION OF(...)` placeholder becomes empty. */
function argExpr(s: string): string {
  return startsWithCall(s, 'A FUNCTION OF') ? '' : tidyExpr(s);
}

/** Replaces `:EXCEPT:` definitions by explicit element definitions. */
function expandExcepts(defs: Def[], expandSub: (n: string) => string[], warnings: MdlWarning[]): Def[] {
  if (!defs.some((d) => d.lhs.except.length)) return defs;
  const out: Def[] = [];
  for (const d of defs) {
    if (!d.lhs.except.length) {
      out.push(d);
      continue;
    }
    const lists = d.lhs.subscripts.map((s) => expandSub(s));
    const total = lists.reduce((n, l) => n * Math.max(1, l.length), 1);
    if (total > 5000) {
      warnings.push({
        code: 'mdl.except',
        message: `:EXCEPT: of "${d.lhs.name}" is too large to expand and was ignored`,
        line: d.entry.line,
        varName: d.lhs.name,
      });
      out.push({ ...d, lhs: { ...d.lhs, except: [] } });
      continue;
    }
    const exceptSets = d.lhs.except.map((g) => g.map((s) => new Set(expandSub(s).map(canonicalName))));
    const combos: string[][] = [[]];
    for (const l of lists) {
      const next: string[][] = [];
      for (const c of combos) for (const e of l) next.push([...c, e]);
      combos.splice(0, combos.length, ...next);
    }
    for (const combo of combos) {
      const excluded = exceptSets.some((g) => g.every((set, i) => i >= combo.length || set.has(canonicalName(combo[i]))));
      if (excluded) continue;
      const rhs = substituteSubscripts(d.rhs, d.lhs.subscripts, combo);
      out.push({ ...d, rhs, lhs: { ...d.lhs, subscripts: combo, except: [] } });
    }
  }
  return out;
}

/** Inside `[...]` groups, replaces dimension names by concrete elements. */
function substituteSubscripts(rhs: string, dims: string[], elems: string[]): string {
  const map = new Map<string, string>();
  dims.forEach((d, i) => {
    if (canonicalName(d) !== canonicalName(elems[i])) map.set(canonicalName(d), elems[i]);
  });
  if (map.size === 0) return rhs;
  return rhs.replace(/\[([^\]]*)\]/g, (_m, inner: string) => {
    const parts = inner.split(',').map((p) => {
      const t = p.trim();
      const bang = t.endsWith('!');
      const key = canonicalName(bang ? t.slice(0, -1) : t);
      const rep = map.get(key);
      return rep && !bang ? rep : t;
    });
    return `[${parts.join(',')}]`;
  });
}
