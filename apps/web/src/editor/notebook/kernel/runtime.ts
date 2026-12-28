import type { PyodideAPI } from 'pyodide';
import { compile, normalizeKey, numericLiteral, parseExpression, type Program } from '@sysdynlab/engine';
import { applyOps, describeModel, diagnose, type LinkMode } from '@sysdynlab/edit';
import { writeMdl } from '@sysdynlab/mdl';
import { canonicalName, type Model, type SimSettings } from '@sysdynlab/model';
import kernelPy from './python/sdl_kernel.py?raw';
import sysdynlabPy from './python/sysdynlab.py?raw';
import blackStubPy from './python/stubs/black.py?raw';
import type { KernelAction, KernelConfig, KernelContext, KernelFile, KernelOutput, KernelStatus } from './protocol';
import deps from './python-deps.json';

/** Callbacks of the environment the kernel runs in (the Web Worker, or a test). */
export interface KernelHost {
  status(status: KernelStatus, message?: string): void;
  action(action: KernelAction, transfer?: Transferable[]): void;
}

type PyFn = ((...args: unknown[]) => unknown) & { destroy?: () => void };
interface PyKernelModule {
  init: PyFn;
  prepare: PyFn;
  execute: PyFn;
  complete: PyFn;
}

const LIB_DIR = '/lib/sysdynlab';
const STUB_DIR = '/lib/sysdynlab-stubs';
const HOME = '/home/pyodide';
const FONT_PATH = `${HOME}/.sysdynlab/fonts/font.ttf`;
/** Files the user does not need to see in the file list. */
const HIDDEN = /^\.|\/\./;

/** Column-major simulation results as handed to Python (see `_frame` in sysdynlab.py). */
interface FramePayload {
  columns: string[];
  time: Float64Array;
  values: Float64Array;
  error: string | null;
}

function toFrame(time: Float64Array, series: Record<string, Float64Array>, error?: string | null): FramePayload {
  const columns = Object.keys(series);
  const values = new Float64Array(columns.length * time.length);
  columns.forEach((k, i) => values.set(series[k].subarray(0, time.length), i * time.length));
  return { columns, time, values, error: error ?? null };
}

/**
 * The Python side of a notebook: Pyodide + IPython + the `sysdynlab` module.
 * Platform independent: the Web Worker (./worker.ts) and the tests drive it.
 */
export class KernelRuntime {
  private k!: PyKernelModule;
  private model: Model | null = null;
  private results: KernelContext['results'] = null;
  private info: NonNullable<KernelContext['info']> = { projectName: '', readOnly: true };
  private program: { model: Model; program: Program | null; error?: string } | null = null;
  private pysdReady: Promise<void> | null = null;
  private onOutput: ((o: KernelOutput) => void) | null = null;
  private interrupt: Uint8Array | null = null;
  pythonVersion = '';

  private constructor(
    readonly py: PyodideAPI,
    private readonly config: KernelConfig,
    private readonly host: KernelHost,
  ) {}

  /** Loads IPython and sets the shell up. `py` is a freshly loaded Pyodide. */
  static async start(py: PyodideAPI, config: KernelConfig, host: KernelHost, fetchFont?: () => Promise<Uint8Array | null>): Promise<KernelRuntime> {
    const rt = new KernelRuntime(py, config, host);
    await rt.boot(fetchFont);
    return rt;
  }

  private async boot(fetchFont?: () => Promise<Uint8Array | null>) {
    const { py, config } = this;
    this.host.status('starting', 'IPython');
    const font = fetchFont?.().catch(() => null) ?? Promise.resolve(null);
    await py.loadPackage(deps.bootPackages, { messageCallback: (m: string) => this.loadMessage(m), errorCallback: (m: string) => this.loadMessage(m) });
    py.FS.mkdirTree(LIB_DIR);
    py.FS.mkdirTree(STUB_DIR);
    py.FS.mkdirTree(`${HOME}/.sysdynlab/fonts`);
    py.FS.writeFile(`${LIB_DIR}/sdl_kernel.py`, kernelPy);
    py.FS.writeFile(`${LIB_DIR}/sysdynlab.py`, sysdynlabPy);
    py.FS.writeFile(`${STUB_DIR}/black.py`, blackStubPy);
    const fontData = await font;
    if (fontData) py.FS.writeFile(FONT_PATH, fontData);
    py.registerJsModule('_sdl_bridge', this.bridge());
    py.runPython(`import sys\nsys.path.insert(0, ${JSON.stringify(LIB_DIR)})\nsys.path.append(${JSON.stringify(STUB_DIR)})`);
    if (config.interruptBuffer) {
      this.interrupt = new Uint8Array(config.interruptBuffer);
      py.setInterruptBuffer(this.interrupt);
    }
    this.k = py.pyimport('sdl_kernel') as unknown as PyKernelModule;
    this.pythonVersion = String(this.k.init((kind: string, payload: string) => this.emit(kind, payload), fontData ? FONT_PATH : null));
    this.host.status('idle');
  }

  private loadMessage(m: string) {
    // "Loading numpy, pandas" / "Loaded ..." / "No new packages to load"
    if (/^Loading /.test(m)) this.host.status('busy', m.replace(/^Loading /, '').trim());
  }

  /* -------------------------------------------------------------- context */

  setContext(ctx: KernelContext): void {
    if (ctx.model) {
      this.model = ctx.model;
      if (this.program && this.program.model !== ctx.model) this.program = null;
    }
    if (ctx.results !== undefined) this.results = ctx.results;
    if (ctx.info) this.info = ctx.info;
  }

  private compiled(): Program {
    if (!this.model) throw new Error('The model is not available');
    if (!this.program || this.program.model !== this.model) {
      const res = compile(this.model, { units: false });
      const errors = res.diagnostics.filter((d) => d.severity === 'error');
      this.program = {
        model: this.model,
        program: res.program,
        error: errors.length ? errors.slice(0, 3).map((d) => (d.varName ? `${d.varName}: ${d.message}` : d.message)).join('; ') : undefined,
      };
    }
    if (!this.program.program) throw new Error(`The model has errors: ${this.program.error ?? 'cannot compile'}`);
    return this.program.program;
  }

  /** Functions of the `_sdl_bridge` module used by sysdynlab.py. */
  private bridge() {
    const need = () => {
      if (!this.model) throw new Error('The model is not available');
      return this.model;
    };
    return {
      info: () => JSON.stringify(this.info),
      mdl: () => writeMdl(need()),
      model_json: () => JSON.stringify(need()),
      variables: () =>
        JSON.stringify(
          Object.values(need().variables)
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((v) => ({
              name: v.name,
              kind: v.kind,
              equation: v.equation,
              initial: v.initial ?? null,
              units: v.units ?? null,
              doc: v.doc ?? null,
              subscripts: v.subscripts?.join(',') ?? null,
            })),
        ),
      constants: () => JSON.stringify(this.compiled().constants.map((c) => ({ key: c.key, name: c.name, value: c.value }))),
      results: () => {
        const r = this.results;
        return r ? toFrame(r.time, r.series, r.error) : null;
      },
      simulate: (overridesJson: string, settingsJson: string) => {
        const program = this.compiled();
        const overrides = JSON.parse(overridesJson) as Record<string, number>;
        for (const k of Object.keys(overrides)) {
          if (!program.resolveKey(k)) throw new Error(`Unknown constant: ${k}`);
        }
        const r = program.run({ overrides, settings: JSON.parse(settingsJson) as Partial<SimSettings> });
        return toFrame(r.time.slice(), r.series, r.error ? r.error.message : null);
      },
      set_constant: (name: string, value: number) => this.setConstant(name, value),
      edit: (opsJson: string, optionsJson: string) => this.edit(opsJson, optionsJson),
      check: () => JSON.stringify(diagnose(need())),
      summary: () => JSON.stringify(describeModel(need())),
      add_run: (name: string, columns: string[], time: Float64Array, values: Float64Array, color: string) =>
        this.addRun(name, columns, time, values, color),
      ensure_pysd: () => this.ensurePysd(),
    };
  }

  private setConstant(name: string, value: number) {
    if (this.info.readOnly) throw new Error('You can only view this project, so the model cannot be changed');
    if (!Number.isFinite(value)) throw new Error(`Not a finite number: ${value}`);
    const model = this.model;
    if (!model) throw new Error('The model is not available');
    const c = canonicalName(name);
    const v = Object.values(model.variables).find((x) => canonicalName(x.name) === c);
    if (!v) throw new Error(`Unknown variable: ${name}`);
    const parsed = parseExpression(v.equation);
    const isConstant =
      (v.kind === 'aux' || v.kind === 'flow') && !v.subscripts?.length && !v.elementEquations?.length && !v.lookup && !!parsed.ast && numericLiteral(parsed.ast) !== undefined;
    if (!isConstant) throw new Error(`${v.name} is not a constant (its equation is "${v.equation}")`);
    const equation = String(value);
    // keep the local copy in step so that simulate() in the same cell sees the change
    this.model = { ...model, variables: { ...model.variables, [v.id]: { ...v, equation } } };
    this.host.action({ kind: 'setConstant', varId: v.id, name: v.name, value });
  }

  /**
   * Editing operations (as the REST API's /edit): applied to the local copy at
   * once, so that the rest of the cell sees them, and sent to the editor as a
   * patch, which writes it to the shared model as one undo step.
   */
  private edit(opsJson: string, optionsJson: string): string {
    const options = JSON.parse(optionsJson) as { dryRun?: boolean; links?: LinkMode };
    if (!options.dryRun && this.info.readOnly) throw new Error('You can only view this project, so the model cannot be changed');
    if (!this.model) throw new Error('The model is not available');
    const res = applyOps(this.model, JSON.parse(opsJson), { links: options.links, defaultView: this.info.viewId ?? undefined });
    if (!options.dryRun && res.changed) {
      this.model = res.model;
      this.host.action({ kind: 'applyPatch', patch: res.patch });
    }
    return JSON.stringify({ changed: res.changed, dryRun: !!options.dryRun, results: res.results, warnings: res.warnings, diagnosis: diagnose(res.model) });
  }

  private addRun(name: string, columns: string[], time: Float64Array, values: Float64Array, color: string): string[] {
    const n = time.length;
    const keys = new Map<string, string>();
    try {
      for (const o of this.compiled().outputs) keys.set(normalizeKey(o.key), o.key);
    } catch {
      for (const v of Object.values(this.model?.variables ?? {})) keys.set(normalizeKey(v.name), v.name);
    }
    const series: Record<string, Float64Array> = {};
    const matched: string[] = [];
    columns.forEach((col, i) => {
      const key = keys.get(normalizeKey(col));
      if (!key) return;
      series[key] = values.slice(i * n, (i + 1) * n);
      matched.push(col);
    });
    if (matched.length) {
      const t = time.slice();
      this.host.action({ kind: 'addRun', name, color: color || undefined, time: t, series }, [t.buffer, ...Object.values(series).map((s) => s.buffer)]);
    }
    return matched;
  }

  /** Installs PySD (once): Pyodide packages plus the pure-Python wheels of PySD and its dependencies. */
  ensurePysd(): Promise<void> {
    this.pysdReady ??= (async () => {
      this.host.status('busy', 'PySD');
      await this.py.loadPackage(this.config.pysdPackages, { messageCallback: (m: string) => this.loadMessage(m) });
      this.host.status('busy', 'PySD');
      const micropip = this.py.pyimport('micropip') as unknown as { install: { callKwargs(...args: unknown[]): Promise<void> } };
      await micropip.install.callKwargs(this.py.toPy(this.config.pysdWheels), { deps: false });
    })().catch((e) => {
      this.pysdReady = null;
      throw e;
    });
    return this.pysdReady;
  }

  /* ------------------------------------------------------------ execution */

  private emit(kind: string, payload: string) {
    const p = JSON.parse(payload) as Record<string, unknown>;
    let out: KernelOutput;
    switch (kind) {
      case 'stream':
        out = { output_type: 'stream', name: p.name === 'stderr' ? 'stderr' : 'stdout', text: String(p.text ?? '') };
        break;
      case 'display_data': {
        const displayId = (p.transient as { display_id?: string } | undefined)?.display_id;
        const data = (p.data ?? {}) as Record<string, unknown>;
        const metadata = (p.metadata ?? {}) as Record<string, unknown>;
        out =
          p.update && displayId
            ? { output_type: 'update_display_data', display_id: displayId, data, metadata }
            : { output_type: 'display_data', data, metadata, ...(displayId ? { display_id: displayId } : {}) };
        break;
      }
      case 'execute_result':
        out = {
          output_type: 'execute_result',
          data: (p.data ?? {}) as Record<string, unknown>,
          metadata: (p.metadata ?? {}) as Record<string, unknown>,
          execution_count: typeof p.execution_count === 'number' ? p.execution_count : null,
        };
        break;
      case 'error':
        out = { output_type: 'error', ename: String(p.ename), evalue: String(p.evalue), traceback: (p.traceback as string[]) ?? [] };
        break;
      case 'clear_output':
        out = { output_type: 'clear_output', wait: !!p.wait };
        break;
      default:
        return;
    }
    this.onOutput?.(out);
  }

  /** Runs one cell. Outputs are reported through `onOutput` while it runs. */
  async execute(code: string, onOutput: (o: KernelOutput) => void): Promise<{ ok: boolean; executionCount: number }> {
    this.onOutput = onOutput;
    if (this.interrupt) this.interrupt[0] = 0;
    try {
      const prep = JSON.parse(String(this.k.prepare(code))) as { transformed: string; packages: string[]; pysd: boolean };
      try {
        const messageCallback = (m: string) => this.loadMessage(m);
        if (prep.packages.length) await this.py.loadPackage(prep.packages, { messageCallback });
        await this.py.loadPackagesFromImports(prep.transformed, { messageCallback });
        if (prep.pysd) await this.ensurePysd();
      } catch (e) {
        onOutput({ output_type: 'stream', name: 'stderr', text: `Could not load the packages this cell needs: ${e instanceof Error ? e.message : String(e)}\n` });
      }
      this.host.status('busy');
      const res = JSON.parse(String(await (this.k.execute(code) as Promise<string>))) as { ok: boolean; count: number };
      return { ok: res.ok, executionCount: res.count };
    } finally {
      this.onOutput = null;
      this.host.status('idle');
    }
  }

  complete(code: string, pos: number): { matches: string[]; start: number; end: number } {
    return JSON.parse(String(this.k.complete(code, pos))) as { matches: string[]; start: number; end: number };
  }

  /* ---------------------------------------------------------------- files */

  /** Files in the working directory (recursively, without hidden ones). */
  listFiles(): KernelFile[] {
    const out: KernelFile[] = [];
    const walk = (dir: string, rel: string) => {
      for (const name of this.py.FS.readdir(dir) as string[]) {
        if (name === '.' || name === '..' || name.startsWith('.') || name === '__pycache__') continue;
        const path = `${dir}/${name}`;
        const st = this.py.FS.stat(path) as { mode: number; size: number; mtime: Date | number };
        const relPath = rel ? `${rel}/${name}` : name;
        if (this.py.FS.isDir(st.mode)) {
          if (out.length < 500) walk(path, relPath);
        } else if (!HIDDEN.test(relPath)) {
          out.push({ path: relPath, size: st.size, mtime: typeof st.mtime === 'number' ? st.mtime : st.mtime.getTime() });
        }
      }
    };
    walk(HOME, '');
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  private resolve(path: string): string {
    const clean = path.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.' && p !== '..');
    if (!clean.length) throw new Error('Invalid file name');
    return `${HOME}/${clean.join('/')}`;
  }

  readFile(path: string): Uint8Array {
    return this.py.FS.readFile(this.resolve(path)) as Uint8Array;
  }

  writeFile(path: string, data: Uint8Array): void {
    const full = this.resolve(path);
    this.py.FS.mkdirTree(full.slice(0, full.lastIndexOf('/')));
    this.py.FS.writeFile(full, data);
  }

  deleteFile(path: string): void {
    this.py.FS.unlink(this.resolve(path));
  }
}
