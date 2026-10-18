/// <reference lib="webworker" />
/**
 * Notebook kernel: Pyodide (CPython in WebAssembly) running in a Web Worker,
 * so that Python code never blocks the editor. See ./runtime.ts.
 */
import '@/plugins/engineExtensions';
import type { loadPyodide as LoadPyodide } from 'pyodide';
import { KernelRuntime, type KernelHost } from './runtime';
import type { KernelRequest, KernelResponse } from './protocol';

const scope = self as unknown as DedicatedWorkerGlobalScope;
let runtime: KernelRuntime | null = null;
/** Requests are handled one after the other (a cell may await packages). */
let queue: Promise<void> = Promise.resolve();

function post(msg: KernelResponse, transfer: Transferable[] = []) {
  scope.postMessage(msg, transfer);
}

const host: KernelHost = {
  status: (status, message) => post({ id: 0, type: 'status', status, message }),
  action: (action, transfer) => post({ id: 0, type: 'action', action }, transfer),
};

function need(): KernelRuntime {
  if (!runtime) throw new Error('The kernel is not running');
  return runtime;
}

async function handle(msg: KernelRequest): Promise<void> {
  switch (msg.type) {
    case 'init': {
      host.status('starting', 'Python');
      const { config } = msg;
      const mod = (await import(/* @vite-ignore */ `${config.indexURL}pyodide.mjs`)) as { loadPyodide: typeof LoadPyodide };
      const py = await mod.loadPyodide({ indexURL: config.indexURL });
      const fetchFont = config.fontUrl
        ? async () => {
            const res = await fetch(config.fontUrl!);
            return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
          }
        : undefined;
      runtime = await KernelRuntime.start(py, config, host, fetchFont);
      post({ id: msg.id, type: 'ready', python: runtime.pythonVersion, pyodide: py.version });
      return;
    }
    case 'context':
      need().setContext(msg.context);
      post({ id: msg.id, type: 'ok' });
      return;
    case 'execute': {
      const res = await need().execute(msg.code, (output) => post({ id: msg.id, type: 'output', output }));
      post({ id: msg.id, type: 'executed', ok: res.ok, executionCount: res.executionCount });
      return;
    }
    case 'complete':
      post({ id: msg.id, type: 'completed', ...need().complete(msg.code, msg.pos) });
      return;
    case 'listFiles':
      post({ id: msg.id, type: 'files', files: need().listFiles() });
      return;
    case 'readFile': {
      const data = need().readFile(msg.path).slice();
      post({ id: msg.id, type: 'file', data }, [data.buffer]);
      return;
    }
    case 'writeFile':
      need().writeFile(msg.path, msg.data);
      post({ id: msg.id, type: 'ok' });
      return;
    case 'deleteFile':
      need().deleteFile(msg.path);
      post({ id: msg.id, type: 'ok' });
      return;
  }
}

scope.onmessage = (ev: MessageEvent<KernelRequest>) => {
  const msg = ev.data;
  queue = queue.then(() =>
    handle(msg).catch((e: unknown) => {
      if (msg.type === 'init') host.status('dead', e instanceof Error ? e.message : String(e));
      post({ id: msg.id, type: 'error', message: e instanceof Error ? e.message : String(e) });
    }),
  );
};
