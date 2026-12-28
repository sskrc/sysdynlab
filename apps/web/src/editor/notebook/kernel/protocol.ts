import type { ModelPatch } from '@sysdynlab/edit/patch';
import type { Model, NotebookOutput } from '@sysdynlab/model';

/** Where Pyodide and the extra Python wheels come from (see ./config.ts). */
export interface KernelConfig {
  /** Pyodide distribution, ending with "/" (pyodide.mjs, pyodide-lock.json, packages) */
  indexURL: string;
  /** Pure-Python wheels for PySD and its dependencies that Pyodide does not ship */
  pysdWheels: string[];
  /** Pyodide packages PySD needs */
  pysdPackages: string[];
  /** TrueType font with Japanese glyphs for matplotlib (optional) */
  fontUrl?: string;
  /** SharedArrayBuffer for KeyboardInterrupt (only when the page is cross-origin isolated) */
  interruptBuffer?: SharedArrayBuffer;
}

/** The editor's state the `sysdynlab` Python module reads. */
export interface KernelContext {
  model?: Model;
  /** current SysDynLab run (null: none) */
  results?: { time: Float64Array; series: Record<string, Float64Array>; error?: string } | null;
  /** `viewId`: the view the user is looking at (new variables are drawn there) */
  info?: { projectName: string; readOnly: boolean; viewId?: string | null };
}

/** Output message of a running cell (nbformat outputs plus display updates). */
export type KernelOutput =
  | NotebookOutput
  | { output_type: 'clear_output'; wait: boolean }
  | { output_type: 'update_display_data'; display_id: string; data: Record<string, unknown>; metadata?: Record<string, unknown> };

/** Something the Python code asked the editor to do. */
export type KernelAction =
  | { kind: 'setConstant'; varId: string; name: string; value: number }
  /** editing operations (sysdynlab.edit) applied to the kernel's copy of the model, as changes for the shared one */
  | { kind: 'applyPatch'; patch: ModelPatch }
  | { kind: 'addRun'; name: string; color?: string; time: Float64Array; series: Record<string, Float64Array> };

export type KernelStatus = 'starting' | 'idle' | 'busy' | 'dead';

export type KernelRequest =
  | { id: number; type: 'init'; config: KernelConfig }
  | { id: number; type: 'context'; context: KernelContext }
  | { id: number; type: 'execute'; code: string }
  | { id: number; type: 'complete'; code: string; pos: number }
  | { id: number; type: 'listFiles' }
  | { id: number; type: 'readFile'; path: string }
  | { id: number; type: 'writeFile'; path: string; data: Uint8Array }
  | { id: number; type: 'deleteFile'; path: string };

export interface KernelFile {
  path: string;
  size: number;
  mtime: number;
}

export type KernelResponse =
  | { id: number; type: 'ready'; python: string; pyodide: string }
  | { id: number; type: 'ok' }
  | { id: number; type: 'output'; output: KernelOutput }
  | { id: number; type: 'executed'; ok: boolean; executionCount: number }
  | { id: number; type: 'completed'; matches: string[]; start: number; end: number }
  | { id: number; type: 'files'; files: KernelFile[] }
  | { id: number; type: 'file'; data: Uint8Array }
  | { id: number; type: 'error'; message: string }
  /** not tied to a request */
  | { id: 0; type: 'status'; status: KernelStatus; message?: string }
  | { id: 0; type: 'action'; action: KernelAction };
