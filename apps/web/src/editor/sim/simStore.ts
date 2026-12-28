import type * as Y from 'yjs';
import { create } from 'zustand';
import { getSharedSlidersMap, type Model } from '@sysdynlab/model';
import { SERIES_COLORS } from '@/lib/utils';
import type { ModelStore } from '../session/ModelStore';
import type { ConstantInfo, Diagnostic, OutputInfo, RunData, RunRequest } from './protocol';
import { SimClient } from './simClient';

export interface Run {
  id: string;
  name: string;
  color: string;
  kind: 'current' | 'saved' | 'scenario';
  time: Float64Array;
  series: Record<string, Float64Array>;
  error?: RunData['error'];
  createdAt: number;
  overrides?: Record<string, number>;
  elapsedMs?: number;
}

export interface SimState {
  compiling: boolean;
  running: boolean;
  compileOk: boolean;
  compiledOnce: boolean;
  diagnostics: Diagnostic[];
  byVar: Record<string, Diagnostic[]>;
  outputs: OutputInfo[];
  /** varId -> output keys (several for subscripted variables) */
  outputsByVar: Record<string, OutputInfo[]>;
  constants: ConstantInfo[];
  current: Run | null;
  saved: Run[];
  scenarioRuns: Record<string, Run>;
  /** ids of saved / scenario runs displayed next to the current run */
  compare: string[];
  autoRun: boolean;
  liveTuning: boolean;
  /**
   * Live Tuning slider values are shared with everybody who has the project open
   * (kept in the project's Y.Doc); otherwise they are private to this browser tab.
   */
  syncSliders: boolean;
  /** Live Tuning slider overrides (constant key -> value), shared or private (see syncSliders) */
  overrides: Record<string, number>;
  /** model changed since the last run */
  stale: boolean;
  lastCompileMs: number;
  lastRunMs: number;
  workerError: string | null;
}

const initial: SimState = {
  compiling: false,
  running: false,
  compileOk: false,
  compiledOnce: false,
  diagnostics: [],
  byVar: {},
  outputs: [],
  outputsByVar: {},
  constants: [],
  current: null,
  saved: [],
  scenarioRuns: {},
  compare: [],
  autoRun: true,
  liveTuning: false,
  syncSliders: true,
  overrides: {},
  stale: true,
  lastCompileMs: 0,
  lastRunMs: 0,
  workerError: null,
};

export const useSim = create<SimState>(() => ({ ...initial }));

const LIVE_TUNING_KEY = 'sdl-live-tuning';
const SYNC_SLIDERS_KEY = 'sdl-live-tuning-sync';
/** Transaction origin of slider changes (not part of the undo history). */
const SLIDER_ORIGIN = { source: 'liveTuning' };

/** On unless the user turned it off in this browser. */
function preference(key: string): boolean {
  try {
    return localStorage.getItem(key) !== 'off';
  } catch {
    return true;
  }
}

function storePreference(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? 'on' : 'off');
  } catch {
    /* ignore */
  }
}

/** Where the shared slider values live and whether this user may change them. */
export interface SharedSliders {
  doc: Y.Doc;
  canWrite(): boolean;
}

function groupBy<T>(items: T[], key: (t: T) => string | undefined): Record<string, T[]> {
  const out: Record<string, T[]> = {};
  for (const it of items) {
    const k = key(it);
    if (!k) continue;
    (out[k] ??= []).push(it);
  }
  return out;
}

let runSeq = 0;

/** Watches the model, recompiles in the worker and (auto-)runs simulations. */
export class SimController {
  readonly client = new SimClient();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private compiledFrom: Pick<Model, 'variables' | 'dimensions' | 'settings'> | null = null;
  private compileGen = 0;
  private runGen = 0;
  private unsub: () => void;
  private runQueued = false;
  private running = false;
  private readonly sharedSliders: Y.Map<number>;

  constructor(
    private readonly store: ModelStore,
    private readonly shared: SharedSliders,
  ) {
    this.sharedSliders = getSharedSlidersMap(shared.doc);
    const syncSliders = preference(SYNC_SLIDERS_KEY);
    useSim.setState({
      ...initial,
      liveTuning: preference(LIVE_TUNING_KEY),
      syncSliders,
      overrides: syncSliders ? this.readShared() : {},
      saved: [],
      compare: [],
    });
    this.unsub = store.subscribe(() => this.onModelChange());
    this.sharedSliders.observe(this.onSharedSliders);
    this.schedule(0);
  }

  private readShared(): Record<string, number> {
    const out: Record<string, number> = {};
    this.sharedSliders.forEach((v, k) => {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    });
    return out;
  }

  /** Somebody (possibly this tab) moved a shared slider. */
  private onSharedSliders = () => {
    const s = useSim.getState();
    if (!s.syncSliders) return;
    useSim.setState({ overrides: this.readShared() });
    if (s.liveTuning) void this.run();
  };

  private lastScenarios: Model['scenarios'] | null = null;
  private scenarioTimer: ReturnType<typeof setTimeout> | null = null;

  private onModelChange() {
    const m = this.store.getModel();
    const c = this.compiledFrom;
    if (m.scenarios !== this.lastScenarios) {
      this.lastScenarios = m.scenarios;
      if (this.scenarioTimer) clearTimeout(this.scenarioTimer);
      this.scenarioTimer = setTimeout(() => void this.runScenarios(), 300);
    }
    if (c && c.variables === m.variables && c.dimensions === m.dimensions && c.settings === m.settings) return;
    useSim.setState({ stale: true });
    this.schedule(250);
  }

  private schedule(ms: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.compile(), ms);
  }

  async compile(): Promise<boolean> {
    const m = this.store.getModel();
    const gen = ++this.compileGen;
    this.compiledFrom = { variables: m.variables, dimensions: m.dimensions, settings: m.settings };
    useSim.setState({ compiling: true });
    try {
      const res = await this.client.compile(m);
      if (gen !== this.compileGen) return false;
      useSim.setState({
        compiling: false,
        compiledOnce: true,
        compileOk: res.ok,
        diagnostics: res.diagnostics,
        byVar: groupBy(res.diagnostics, (d) => d.varId),
        outputs: res.outputs,
        outputsByVar: groupBy(res.outputs, (o) => o.varId),
        constants: res.constants,
        lastCompileMs: res.elapsedMs,
        workerError: null,
      });
      const s = useSim.getState();
      if (res.ok && (s.autoRun || s.liveTuning)) await this.run();
      if (res.ok && Object.keys(this.store.getModel().scenarios).length) await this.runScenarios();
      return res.ok;
    } catch (e) {
      if (gen === this.compileGen) useSim.setState({ compiling: false, workerError: e instanceof Error ? e.message : String(e) });
      return false;
    }
  }

  /** Runs the current model (with Live Tuning overrides). Coalesces bursts of requests. */
  async run(): Promise<void> {
    if (this.running) {
      this.runQueued = true;
      return;
    }
    const s = useSim.getState();
    if (!s.compileOk) return;
    this.running = true;
    const gen = ++this.runGen;
    useSim.setState({ running: true });
    try {
      const req: RunRequest = { overrides: s.liveTuning ? s.overrides : undefined };
      const res = await this.client.request<'run'>({ type: 'run', req });
      if (gen === this.runGen) {
        const run: Run = {
          id: 'current',
          name: 'Current',
          color: SERIES_COLORS[0],
          kind: 'current',
          time: res.data.time,
          series: res.data.series,
          error: res.data.error,
          createdAt: Date.now(),
          overrides: req.overrides,
          elapsedMs: res.data.elapsedMs,
        };
        useSim.setState({ current: run, running: false, stale: false, lastRunMs: res.data.elapsedMs });
      }
    } catch (e) {
      useSim.setState({ running: false, workerError: e instanceof Error ? e.message : String(e) });
    } finally {
      this.running = false;
      if (this.runQueued) {
        this.runQueued = false;
        void this.run();
      }
    }
  }

  async runScenarios(): Promise<void> {
    const scenarios = Object.values(this.store.getModel().scenarios);
    if (!scenarios.length || !useSim.getState().compileOk) {
      useSim.setState({ scenarioRuns: {} });
      return;
    }
    let res: Awaited<ReturnType<typeof this.client.request<'runMany'>>>;
    try {
      res = await this.client.request<'runMany'>({
        type: 'runMany',
        reqs: scenarios.map((sc) => ({ overrides: sc.overrides, settings: sc.settings })),
      });
    } catch (e) {
      useSim.setState({ scenarioRuns: {}, workerError: e instanceof Error ? e.message : String(e) });
      return;
    }
    const runs: Record<string, Run> = {};
    scenarios.forEach((sc, i) => {
      const d = res.data[i];
      runs[sc.id] = {
        id: `scenario:${sc.id}`,
        name: sc.name,
        color: sc.color ?? SERIES_COLORS[(i + 3) % SERIES_COLORS.length],
        kind: 'scenario',
        time: d.time,
        series: d.series,
        error: d.error,
        createdAt: Date.now(),
        overrides: sc.overrides,
      };
    });
    useSim.setState({ scenarioRuns: runs });
  }

  saveCurrentRun(name: string): Run | null {
    const cur = useSim.getState().current;
    if (!cur) return null;
    const saved = useSim.getState().saved;
    const run: Run = {
      ...cur,
      id: `saved:${++runSeq}:${Date.now()}`,
      name,
      kind: 'saved',
      color: SERIES_COLORS[(saved.length + 1) % SERIES_COLORS.length],
      createdAt: Date.now(),
    };
    useSim.setState({ saved: [...saved, run], compare: [...useSim.getState().compare, run.id] });
    return run;
  }

  /**
   * Adds results computed elsewhere (e.g. PySD in a notebook) as a saved run shown next to the
   * current one. A run with the same name from the same source is replaced.
   */
  addExternalRun(source: string, name: string, time: Float64Array, series: Record<string, Float64Array>, color?: string): Run {
    const { saved, compare } = useSim.getState();
    const prev = saved.find((r) => r.id.startsWith(`${source}:`) && r.name === name);
    const run: Run = {
      id: prev?.id ?? `${source}:${++runSeq}:${Date.now()}`,
      name,
      kind: 'saved',
      color: color || prev?.color || SERIES_COLORS[(saved.length + 1) % SERIES_COLORS.length],
      time,
      series,
      createdAt: Date.now(),
    };
    useSim.setState({
      saved: prev ? saved.map((r) => (r === prev ? run : r)) : [...saved, run],
      compare: compare.includes(run.id) ? compare : [...compare, run.id],
    });
    return run;
  }

  /** Whether this user can move the sliders (viewers cannot change shared values). */
  canMoveSliders(): boolean {
    return !useSim.getState().syncSliders || this.shared.canWrite();
  }

  setOverride(key: string, value: number | undefined): void {
    if (useSim.getState().syncSliders) {
      if (!this.shared.canWrite()) return;
      // the observer updates the state and re-runs, here and for everybody else
      this.shared.doc.transact(() => {
        if (value === undefined) this.sharedSliders.delete(key);
        else this.sharedSliders.set(key, value);
      }, SLIDER_ORIGIN);
      return;
    }
    const o = { ...useSim.getState().overrides };
    if (value === undefined) delete o[key];
    else o[key] = value;
    useSim.setState({ overrides: o });
    void this.run();
  }

  resetOverrides(): void {
    if (useSim.getState().syncSliders) {
      if (!this.shared.canWrite()) return;
      this.shared.doc.transact(() => {
        for (const key of [...this.sharedSliders.keys()]) this.sharedSliders.delete(key);
      }, SLIDER_ORIGIN);
      return;
    }
    useSim.setState({ overrides: {} });
    void this.run();
  }

  setLiveTuning(on: boolean): void {
    // stopping Live Tuning drops private values; shared ones stay for the others
    const overrides = useSim.getState().syncSliders ? this.readShared() : {};
    useSim.setState({ liveTuning: on, ...(on ? {} : { overrides }) });
    storePreference(LIVE_TUNING_KEY, on);
    void this.run();
  }

  /**
   * Switches between shared and private slider values. Going private keeps the
   * current values as a starting point; going shared adopts the shared values.
   */
  setSyncSliders(on: boolean): void {
    useSim.setState({ syncSliders: on, overrides: on ? this.readShared() : { ...useSim.getState().overrides } });
    storePreference(SYNC_SLIDERS_KEY, on);
    void this.run();
  }

  destroy(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.scenarioTimer) clearTimeout(this.scenarioTimer);
    this.sharedSliders.unobserve(this.onSharedSliders);
    this.unsub();
    this.client.terminate();
  }
}

/** All runs that are currently visible in graphs (current first). */
export function visibleRuns(s: SimState): Run[] {
  const out: Run[] = [];
  if (s.current) out.push(s.current);
  for (const id of s.compare) {
    const r = s.saved.find((x) => x.id === id) ?? Object.values(s.scenarioRuns).find((x) => x.id === id);
    if (r) out.push(r);
  }
  return out;
}
