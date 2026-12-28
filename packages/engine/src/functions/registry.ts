import { canonicalName } from '@sysdynlab/model';
import { BUILTINS, UNSUPPORTED_FUNCTIONS, type BuiltinDef } from './builtins';

export type FunctionCategory =
  | 'math'
  | 'logic'
  | 'time'
  | 'delay'
  | 'lookup'
  | 'random'
  | 'array'
  | 'stock'
  | 'other';

/** Public description of a function (for autocomplete and help). */
export interface FunctionInfo {
  /** Display name, e.g. "IF THEN ELSE" */
  name: string;
  /** e.g. "IF THEN ELSE(condition, value if true, value if false)" */
  signature: string;
  category: FunctionCategory;
  /** Localized descriptions keyed by locale ("en", "ja", ...) */
  description: { en: string; ja?: string; [locale: string]: string | undefined };
  minArgs: number;
  /** -1 = unlimited */
  maxArgs: number;
  /** true for engine builtins, false for plugin functions */
  builtin: boolean;
  /** Stateful functions keep memory between time steps (delays, smooths, ...). */
  stateful?: boolean;
}

/** Extension point: a pure scalar function contributed by a plugin. */
export interface FunctionDef {
  name: string;
  signature?: string;
  category?: FunctionCategory;
  description?: { en: string; ja?: string; [locale: string]: string | undefined };
  minArgs?: number;
  maxArgs?: number;
  /**
   * Implementation. Receives the evaluated arguments.
   * If `usesTime` is set, `time` and `timeStep` are appended to the arguments.
   */
  impl: (...args: number[]) => number;
  usesTime?: boolean;
  /** Units rule for the units checker. Default: 'unknown'. */
  units?: 'same-as-first' | 'dimensionless' | 'unknown';
}

export interface ExtensionFunction extends FunctionDef {
  canonical: string;
  index: number;
}

const extensions = new Map<string, ExtensionFunction>();
const extensionList: ExtensionFunction[] = [];
let builtinIndex: Map<string, BuiltinDef> | null = null;

function builtins(): Map<string, BuiltinDef> {
  if (!builtinIndex) {
    builtinIndex = new Map();
    for (const b of BUILTINS) {
      builtinIndex.set(canonicalName(b.name), b);
      for (const alias of b.aliases ?? []) builtinIndex.set(canonicalName(alias), b);
    }
  }
  return builtinIndex;
}

export function getBuiltin(canonical: string): BuiltinDef | undefined {
  return builtins().get(canonical);
}

export function getExtension(canonical: string): ExtensionFunction | undefined {
  return extensions.get(canonical);
}

/** Function implementations of registered plugin functions, indexed by `ExtensionFunction.index`. */
export function extensionImpls(): ((...args: number[]) => number)[] {
  return extensionList.map((e) => e.impl);
}

/** True if `canonical` names a builtin, registered or known-unsupported function. */
export function isFunctionName(canonical: string): boolean {
  return builtins().has(canonical) || extensions.has(canonical) || UNSUPPORTED_FUNCTIONS.has(canonical);
}

export function isUnsupportedFunction(canonical: string): boolean {
  return UNSUPPORTED_FUNCTIONS.has(canonical) && !builtins().has(canonical) && !extensions.has(canonical);
}

/**
 * Registers a plugin function. Names are case/space/underscore-insensitive.
 * Builtin functions cannot be overridden.
 */
export function registerFunction(def: FunctionDef): void {
  const canonical = canonicalName(def.name);
  if (!canonical) throw new Error('Function name is empty');
  if (builtins().has(canonical)) throw new Error(`Cannot override builtin function ${def.name}`);
  const existing = extensions.get(canonical);
  if (existing) {
    const updated: ExtensionFunction = { ...def, canonical, index: existing.index };
    extensions.set(canonical, updated);
    extensionList[existing.index] = updated;
    return;
  }
  const ext: ExtensionFunction = { ...def, canonical, index: extensionList.length };
  extensions.set(canonical, ext);
  extensionList.push(ext);
}

export function unregisterFunction(name: string): void {
  const canonical = canonicalName(name);
  const ext = extensions.get(canonical);
  if (!ext) return;
  extensions.delete(canonical);
  // keep the slot (indices are baked into compiled programs) but make it inert
  extensionList[ext.index] = { ...ext, impl: () => NaN };
}

export function listFunctions(): FunctionInfo[] {
  const out: FunctionInfo[] = BUILTINS.filter((b) => !b.hidden).map((b) => ({
    name: b.name,
    signature: b.signature,
    category: b.category,
    description: b.description,
    minArgs: b.minArgs,
    maxArgs: b.maxArgs,
    builtin: true,
    stateful: b.stateful,
  }));
  for (const e of extensions.values()) {
    out.push({
      name: e.name,
      signature: e.signature ?? `${e.name}(...)`,
      category: e.category ?? 'other',
      description: e.description ?? { en: '' },
      minArgs: e.minArgs ?? 0,
      maxArgs: e.maxArgs ?? -1,
      builtin: false,
    });
  }
  return out;
}
