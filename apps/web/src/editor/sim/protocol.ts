import type { Model, SimSettings } from '@webvensim/model';
import type {
  ConstantInfo,
  Diagnostic,
  OptimizeConfig,
  OptimizeResult,
  OutputInfo,
  SensitivityConfig,
  SensitivityResult,
} from '@webvensim/engine';

export type { ConstantInfo, Diagnostic, OptimizeConfig, OptimizeResult, OutputInfo, SensitivityConfig, SensitivityResult };

/** Configs sent to the worker (callbacks are added inside the worker). */
export type SensitivityRequest = Omit<SensitivityConfig, 'onProgress'>;
export type OptimizeRequest = Omit<OptimizeConfig, 'onProgress'>;

export interface RunRequest {
  overrides?: Record<string, number>;
  settings?: Partial<SimSettings>;
  seed?: number;
}

export interface RunData {
  time: Float64Array;
  series: Record<string, Float64Array>;
  error?: { code: string; message: string; time?: number; varName?: string };
  elapsedMs: number;
}

export interface LoopInfo {
  varIds: string[];
  polarity: '+' | '-' | '?';
}

export type WorkerRequest =
  | { id: number; type: 'compile'; model: Model }
  | { id: number; type: 'run'; req: RunRequest }
  | { id: number; type: 'runMany'; reqs: RunRequest[] }
  | { id: number; type: 'units'; model: Model }
  | { id: number; type: 'loops'; model: Model; maxLoops?: number; through?: string }
  | { id: number; type: 'sensitivity'; config: SensitivityRequest }
  | { id: number; type: 'optimize'; config: OptimizeRequest };

export type WorkerResponse =
  | { id: number; type: 'compiled'; diagnostics: Diagnostic[]; outputs: OutputInfo[]; constants: ConstantInfo[]; ok: boolean; elapsedMs: number }
  | { id: number; type: 'run'; data: RunData }
  | { id: number; type: 'runMany'; data: RunData[] }
  | { id: number; type: 'units'; diagnostics: Diagnostic[] }
  | { id: number; type: 'loops'; loops: LoopInfo[]; truncated: boolean }
  | { id: number; type: 'sensitivity'; result: SensitivityResult }
  | { id: number; type: 'optimize'; result: OptimizeResult }
  | { id: number; type: 'progress'; progress: number; best?: number }
  | { id: number; type: 'error'; message: string };
