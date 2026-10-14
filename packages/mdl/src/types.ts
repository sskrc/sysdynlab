import type { Model } from '@webvensim/model';

export interface MdlWarning {
  /** Stable code usable as i18n key, e.g. `mdl.macro`, `mdl.externalData` */
  code: string;
  /** English message */
  message: string;
  /** 1-based line number in the source file, when known */
  line?: number;
  varName?: string;
}

export interface ParseMdlOptions {
  /** Name used for views without a name (default "View 1", "View 2", ...) */
  viewNameFallback?: string;
}

export interface ParseMdlResult {
  model: Model;
  warnings: MdlWarning[];
}
