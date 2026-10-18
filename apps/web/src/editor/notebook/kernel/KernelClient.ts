import type {
  KernelAction,
  KernelContext,
  KernelFile,
  KernelOutput,
  KernelRequest,
  KernelResponse,
  KernelStatus,
} from './protocol';
import { resolveKernelConfig } from './config';

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
type RequestBody = DistributiveOmit<KernelRequest, 'id'>;

interface Pending {
  resolve: (r: KernelResponse) => void;
  reject: (e: Error) => void;
  onOutput?: (o: KernelOutput) => void;
}

export interface KernelInfo {
  status: KernelStatus;
  /** what the kernel is doing (e.g. the packages it loads) */
  message?: string;
  python?: string;
  pyodide?: string;
  /** why the kernel could not start or died */
  error?: string;
  /** whether "interrupt" can stop running code (needs a cross-origin isolated page) */
  canInterrupt: boolean;
}

export interface KernelListener {
  status(info: KernelInfo): void;
  action(action: KernelAction): void;
}

/** Main-thread handle of one Python kernel (a Web Worker with Pyodide, see ./worker.ts). */
export class KernelClient {
  private worker: Worker;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private interruptBuffer: Uint8Array | null = null;
  private started: Promise<void> | null = null;
  info: KernelInfo;

  constructor(private readonly listener: KernelListener) {
    const sab = typeof SharedArrayBuffer !== 'undefined' && globalThis.crossOriginIsolated ? new SharedArrayBuffer(1) : null;
    this.interruptBuffer = sab ? new Uint8Array(sab) : null;
    this.info = { status: 'starting', canInterrupt: !!sab };
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'python-kernel' });
    this.worker.onmessage = (ev: MessageEvent<KernelResponse>) => this.onMessage(ev.data);
    this.worker.onerror = (ev) => this.die(ev.message || 'The Python kernel crashed');
  }

  private setInfo(patch: Partial<KernelInfo>) {
    this.info = { ...this.info, ...patch };
    this.listener.status(this.info);
  }

  private onMessage(msg: KernelResponse) {
    if (msg.id === 0) {
      if (msg.type === 'status') {
        if (this.info.status === 'dead') return;
        this.setInfo({ status: msg.status, message: msg.message, ...(msg.status === 'dead' ? { error: msg.message } : {}) });
      } else if (msg.type === 'action') this.listener.action(msg.action);
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return;
    if (msg.type === 'output') {
      p.onOutput?.(msg.output);
      return;
    }
    this.pending.delete(msg.id);
    if (msg.type === 'error') p.reject(new Error(msg.message));
    else p.resolve(msg);
  }

  private die(error: string) {
    this.setInfo({ status: 'dead', error, message: undefined });
    this.pending.forEach((p) => p.reject(new Error(error)));
    this.pending.clear();
  }

  private request<T extends KernelResponse['type']>(body: RequestBody, onOutput?: (o: KernelOutput) => void, transfer: Transferable[] = []) {
    const id = ++this.seq;
    return new Promise<Extract<KernelResponse, { type: T }>>((resolve, reject) => {
      if (this.info.status === 'dead') {
        reject(new Error(this.info.error ?? 'The Python kernel is not running'));
        return;
      }
      this.pending.set(id, { resolve: resolve as (r: KernelResponse) => void, reject, onOutput });
      this.worker.postMessage({ ...body, id } as KernelRequest, transfer);
    });
  }

  /** Starts Python (once). Resolves when the kernel is ready. */
  start(): Promise<void> {
    this.started ??= (async () => {
      this.setInfo({ status: 'starting', message: 'Python' });
      const config = await resolveKernelConfig();
      const res = await this.request<'ready'>({
        type: 'init',
        config: { ...config, interruptBuffer: this.interruptBuffer?.buffer as SharedArrayBuffer | undefined },
      });
      this.setInfo({ status: 'idle', message: undefined, python: res.python, pyodide: res.pyodide });
    })().catch((e: unknown) => {
      this.die(e instanceof Error ? e.message : String(e));
      throw e;
    });
    return this.started;
  }

  /** Waits for the start: the worker must have its runtime before it gets the context. */
  async setContext(context: KernelContext): Promise<unknown> {
    await this.start();
    return this.request<'ok'>({ type: 'context', context });
  }

  async execute(code: string, onOutput: (o: KernelOutput) => void): Promise<{ ok: boolean; executionCount: number }> {
    await this.start();
    const res = await this.request<'executed'>({ type: 'execute', code }, onOutput);
    return { ok: res.ok, executionCount: res.executionCount };
  }

  /** Completions; empty while the kernel is busy (it cannot answer before the cell finishes). */
  async complete(code: string, pos: number): Promise<{ matches: string[]; start: number; end: number }> {
    if (this.info.status !== 'idle') return { matches: [], start: pos, end: pos };
    const res = await this.request<'completed'>({ type: 'complete', code, pos });
    return { matches: res.matches, start: res.start, end: res.end };
  }

  /** Raises KeyboardInterrupt in the running code. Returns false if this page cannot interrupt. */
  interrupt(): boolean {
    if (!this.interruptBuffer) return false;
    this.interruptBuffer[0] = 2; // SIGINT
    return true;
  }

  async listFiles(): Promise<KernelFile[]> {
    await this.start();
    return (await this.request<'files'>({ type: 'listFiles' })).files;
  }

  async readFile(path: string): Promise<Uint8Array> {
    await this.start();
    return (await this.request<'file'>({ type: 'readFile', path })).data;
  }

  async writeFile(path: string, data: Uint8Array): Promise<void> {
    await this.start();
    await this.request<'ok'>({ type: 'writeFile', path, data }, undefined, [data.buffer as ArrayBuffer]);
  }

  async deleteFile(path: string): Promise<void> {
    await this.start();
    await this.request<'ok'>({ type: 'deleteFile', path });
  }

  terminate(): void {
    this.worker.terminate();
    this.die('The Python kernel was stopped');
  }
}
