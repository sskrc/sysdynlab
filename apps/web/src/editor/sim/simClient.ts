import type { Model } from '@sysdynlab/model';
import type { WorkerRequest, WorkerResponse } from './protocol';

type Pending = {
  resolve: (r: WorkerResponse) => void;
  reject: (e: Error) => void;
  onProgress?: (progress: number, best?: number) => void;
};

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
export type RequestBody = DistributiveOmit<WorkerRequest, 'id'>;

/** Promise-based wrapper around the simulation worker. Requests are processed in order. */
export class SimClient {
  private worker: Worker;
  private seq = 0;
  private pending = new Map<number, Pending>();

  constructor() {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const p = this.pending.get(ev.data.id);
      if (!p) return;
      if (ev.data.type === 'progress') {
        p.onProgress?.(ev.data.progress, ev.data.best);
        return;
      }
      this.pending.delete(ev.data.id);
      if (ev.data.type === 'error') p.reject(new Error(ev.data.message));
      else p.resolve(ev.data);
    };
    this.worker.onerror = (ev) => {
      const err = new Error(ev.message || 'Simulation worker crashed');
      this.pending.forEach((p) => p.reject(err));
      this.pending.clear();
    };
  }

  request<T extends WorkerResponse['type']>(
    body: RequestBody,
    onProgress?: (progress: number, best?: number) => void,
  ): Promise<Extract<WorkerResponse, { type: T }>> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (r: WorkerResponse) => void, reject, onProgress });
      this.worker.postMessage({ ...body, id } as WorkerRequest);
    });
  }

  compile(model: Model) {
    return this.request<'compiled'>({ type: 'compile', model });
  }

  terminate(): void {
    this.worker.terminate();
    this.pending.forEach((p) => p.reject(new Error('terminated')));
    this.pending.clear();
  }
}
