/// <reference lib="webworker" />
import * as engine from '@webvensim/engine';
import '@/plugins/engineExtensions';
import type { Program } from '@webvensim/engine';
import type { RunData, RunRequest, WorkerRequest, WorkerResponse } from './protocol';

let program: Program | null = null;

function post(msg: WorkerResponse, transfer: Transferable[] = []) {
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg, transfer);
}

function doRun(req: RunRequest): RunData {
  if (!program) throw new Error('Model is not compiled');
  const t0 = performance.now();
  const r = program.run({ overrides: req.overrides, settings: req.settings, seed: req.seed });
  return { time: r.time, series: r.series, error: r.error, elapsedMs: performance.now() - t0 };
}

function transferables(d: RunData): Transferable[] {
  return [d.time.buffer, ...Object.values(d.series).map((s) => s.buffer)].filter(
    (b, i, arr) => arr.indexOf(b) === i,
  ) as Transferable[];
}

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  try {
    switch (msg.type) {
      case 'compile': {
        const t0 = performance.now();
        const res = engine.compile(msg.model);
        program = res.program;
        post({
          id: msg.id,
          type: 'compiled',
          ok: !!res.program,
          diagnostics: res.diagnostics,
          outputs: res.program?.outputs ?? [],
          constants: res.program?.constants ?? [],
          elapsedMs: performance.now() - t0,
        });
        break;
      }
      case 'run': {
        const data = doRun(msg.req);
        // copy arrays so that the program's internal buffers are never detached
        const copy: RunData = { ...data, time: data.time.slice(), series: {} };
        for (const [k, v] of Object.entries(data.series)) copy.series[k] = v.slice();
        post({ id: msg.id, type: 'run', data: copy }, transferables(copy));
        break;
      }
      case 'runMany': {
        const out: RunData[] = [];
        for (const r of msg.reqs) {
          const d = doRun(r);
          const copy: RunData = { ...d, time: d.time.slice(), series: {} };
          for (const [k, v] of Object.entries(d.series)) copy.series[k] = v.slice();
          out.push(copy);
        }
        post({ id: msg.id, type: 'runMany', data: out }, out.flatMap(transferables));
        break;
      }
      case 'units': {
        post({ id: msg.id, type: 'units', diagnostics: engine.checkUnits(msg.model) });
        break;
      }
      case 'loops': {
        const a = engine.analyze(msg.model);
        const max = msg.maxLoops ?? 500;
        const loops = a.loops({ maxLoops: max + 1, through: msg.through });
        post({ id: msg.id, type: 'loops', loops: loops.slice(0, max), truncated: loops.length > max });
        break;
      }
      case 'sensitivity': {
        if (!program) throw new Error('Model is not compiled');
        let last = 0;
        const result = engine.runSensitivity(program, {
          ...msg.config,
          onProgress: (done, total) => {
            const now = performance.now();
            if (now - last > 100) {
              last = now;
              post({ id: msg.id, type: 'progress', progress: done / total });
            }
          },
        });
        post({ id: msg.id, type: 'sensitivity', result });
        break;
      }
      case 'optimize': {
        if (!program) throw new Error('Model is not compiled');
        let last = 0;
        const result = engine.optimize(program, {
          ...msg.config,
          onProgress: (iteration, best) => {
            const now = performance.now();
            if (now - last > 100) {
              last = now;
              post({ id: msg.id, type: 'progress', progress: iteration, best });
            }
          },
        });
        post({ id: msg.id, type: 'optimize', result });
        break;
      }
    }
  } catch (e) {
    post({ id: msg.id, type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};
