export type Severity = 'error' | 'warning' | 'info';

export type DiagnosticField = 'equation' | 'initial' | 'units' | 'lookup' | 'subscripts' | 'name' | 'settings';

export interface Diagnostic {
  severity: Severity;
  /** Stable i18n key, e.g. 'eq.syntax', 'eq.unknownVariable', 'units.mismatch' */
  code: string;
  params?: Record<string, string | number>;
  /** English fallback message */
  message: string;
  varId?: string;
  varName?: string;
  field?: DiagnosticField;
  /** Character span inside the field text */
  start?: number;
  end?: number;
  /**
   * Which definition of a subscripted variable the diagnostic refers to:
   * 0 = main definition, i > 0 = `elementEquations[i - 1]`.
   */
  defIndex?: number;
}

export function hasErrors(diags: Diagnostic[]): boolean {
  return diags.some((d) => d.severity === 'error');
}
