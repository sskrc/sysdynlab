export * from './parser/ast';
export { parseExpression, numericLiteral, NA, type ParseResult } from './parser/parser';
export { tokenize, tokenizeLenient, type Token, type TokenType } from './parser/tokenizer';
export { referencedNames, renameInEquation, SPECIAL_VARIABLES, type RenameOptions } from './parser/text';
export {
  listFunctions,
  registerFunction,
  unregisterFunction,
  isFunctionName,
  type FunctionInfo,
  type FunctionDef,
  type FunctionCategory,
} from './functions/registry';
export type { Diagnostic, Severity, DiagnosticField } from './diagnostics';
export { hasErrors } from './diagnostics';
export { compileModel as compile } from './compiler/compile';
export type {
  CompileOptions,
  CompileResult,
  Program,
  RunOptions,
  SimResult,
  SimError,
  OutputInfo,
  ConstantInfo,
} from './compiler/types';
export { normalizeKey } from './compiler/program';
export { formatValue } from './format';
export { makeTable, type RTable } from './runtime';
export { analyze, type Analysis, type Loop, type LoopOptions, type TreeNode } from './analysis/analyze';
export { checkSketch } from './analysis/sketch';
export { checkUnits, normalizeUnits } from './units/check';
export { parseUnits, formatUnits, canonicalUnit, type UnitMap } from './units/units';
export {
  runSensitivity,
  sampleParam,
  type Distribution,
  type SensitivityParam,
  type SensitivityConfig,
  type SensitivityBand,
  type SensitivityResult,
} from './sensitivity';
export { optimize, type OptimizeConfig, type OptimizeParam, type OptimizeResult, type Objective } from './optimize';
