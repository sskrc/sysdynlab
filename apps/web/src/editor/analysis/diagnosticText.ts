import type { TFunction } from 'i18next';
import type { Diagnostic } from '../sim/protocol';

/** Localized text of an engine diagnostic (falls back to the English message). */
export function diagnosticText(t: TFunction, d: Pick<Diagnostic, 'code' | 'message' | 'params'>): string {
  return t(`diag.codes.${d.code}`, { ...(d.params ?? {}), defaultValue: d.message }) as string;
}
