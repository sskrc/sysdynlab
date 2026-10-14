import type { LookupTable, Variable, VariableKind, SimSettings } from '@webvensim/model';
import type { Expr } from '../parser/ast';
import type { DimInfo } from './dimensions';
import type { Diagnostic } from '../diagnostics';

export interface Flags {
  /** depends on the current time */
  time: boolean;
  random: boolean;
  /** depends on simulation settings (TIME STEP, ...) */
  settings: boolean;
}

export type SlotKind = 'aux' | 'stock' | 'state' | 'initial';

/** One scalar storage location of the simulation state vector `v`. */
export interface Slot {
  index: number;
  kind: SlotKind;
  /** owning variable (for internal slots: the variable whose equation created it) */
  vi: VarInfo | null;
  tuple: number;
  internal: boolean;
  label: string;
  /** aux: value expression; stock: net rate expression */
  code: string;
  deps: Set<number>;
  flags: Flags;
  /** stock/state/initial: initial value; aux: value during initialization (ACTIVE INITIAL) */
  initCode?: string;
  initDeps?: Set<number>;
  /** statements executed right before the initial value is assigned */
  initPre?: string;
  /** statements executed right after the initial value is assigned */
  initExtra?: string;
  /** discrete state: next value, evaluated at the end of each step */
  update?: string;
  nonNegative?: boolean;
  isStatic?: boolean;
  isConst?: boolean;
}

export interface DefInfo {
  /** 0 = main definition, i = elementEquations[i - 1] */
  index: number;
  subscripts: string[];
  equation: string;
  initial?: string;
  lookup?: LookupTable;
  eq: Expr | null;
  init: Expr | null;
  eqError: boolean;
  initError: boolean;
}

export interface TupleDef {
  def: DefInfo;
  /** dimension (canonical) -> element (canonical) */
  binding: Map<string, string>;
  /** position of this tuple in the definition's enumeration (for constant lists) */
  ordinal: number;
}

export interface VarInfo {
  v: Variable;
  canonical: string;
  isStock: boolean;
  /** standalone lookup table (no value slot) */
  isTable: boolean;
  dims: DimInfo[];
  strides: number[];
  size: number;
  defs: DefInfo[];
  tupleDefs: (TupleDef | null)[];
  slots: Int32Array;
  tables: Int32Array | null;
  broken: boolean;
}

/* ---------------------------------------------------------------- public */

export interface OutputInfo {
  /** e.g. "Population" or "Population[north]" */
  key: string;
  varId: string;
  name: string;
  /** display names of the subscript elements */
  subscripts: string[];
  kind: VariableKind;
  units?: string;
}

export interface ConstantInfo {
  key: string;
  name: string;
  varId: string;
  subscripts: string[];
  value: number;
  range?: { min?: number; max?: number; step?: number };
  units?: string;
}

export interface RunOptions {
  /** key (display/canonical name, optionally subscripted like "x[a]") -> value. A bare name of a subscripted constant sets all elements. */
  overrides?: Record<string, number>;
  settings?: Partial<SimSettings>;
  /** seed for RANDOM functions (default 1) */
  seed?: number;
}

export interface SimError {
  code: string;
  message: string;
  time?: number;
  varName?: string;
}

export interface SimResult {
  time: Float64Array;
  series: Record<string, Float64Array>;
  error?: SimError;
  /** override keys that did not match any constant */
  unknownOverrides?: string[];
}

export interface Program {
  outputs: OutputInfo[];
  constants: ConstantInfo[];
  /** model settings the program was compiled with */
  settings: SimSettings;
  run(opts?: RunOptions): SimResult;
  /** Resolves a user-supplied name ("birth rate", "Pop[North]") to an output key. */
  resolveKey(name: string): string | undefined;
  /** Number of state vector entries / integrated stocks (incl. internal ones). */
  stats: { slots: number; stocks: number; states: number; constants: number };
  /** Generated JavaScript (for debugging) */
  source: string;
}

export interface CompileOptions {
  /** Run the units check and include its warnings (default true). */
  units?: boolean;
}

export interface CompileResult {
  diagnostics: Diagnostic[];
  program: Program | null;
}
