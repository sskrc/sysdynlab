import { randomUUID } from 'node:crypto';
import type { NotebookOutput } from '@webvensim/model';
import type { Collab } from '../collab/hocuspocus';
import { HttpError } from '../lib/errors';

/**
 * Runs notebook cells for AI assistants and scripts. Python runs in the
 * browser (Pyodide), so a request is handed to a browser where the same user
 * has the project open:
 *
 *   1. the server sends that user's editor connections a `notebook-run` notice (requestId only),
 *   2. one page claims the request with its session (POST /api/notebook-runs/:id/claim) and gets
 *      the cells — a notice alone runs nothing, so collaborators cannot make others run code,
 *   3. the page runs the cells like a click on "Run" and posts the outputs back (…/result).
 */

/** The outputs of one cell as the browser reports them. */
export interface CellRunResult {
  cellId: string;
  /** false when the cell was not run (markdown, deleted, or an earlier cell failed) */
  ran: boolean;
  ok: boolean;
  executionCount: number | null;
  outputs: NotebookOutput[];
}

export interface RunOutcome {
  status: 'done' | 'timeout';
  results: CellRunResult[];
}

interface RunRequest {
  id: string;
  userId: string;
  projectId: string;
  notebookId: string;
  cellIds: string[];
  claimed: boolean;
  onClaim: () => void;
  onResult: (results: CellRunResult[]) => void;
  expires: number;
}

/** How long a page has to claim a request. */
const CLAIM_MS = 20_000;
const MAX_PENDING_PER_USER = 20;

export class NotebookRuns {
  private requests = new Map<string, RunRequest>();

  constructor(private readonly collab: Pick<Collab, 'notifyUser'>) {}

  private gc(now = Date.now()) {
    for (const [id, r] of this.requests) if (r.expires < now) this.requests.delete(id);
  }

  /**
   * Runs cells in a browser of `userId`. Resolves with the outputs, or with
   * status `timeout` (the cells keep running; their outputs appear in the notebook).
   */
  async run(userId: string, projectId: string, notebookId: string, cellIds: string[], timeoutMs: number, projectUrl: string): Promise<RunOutcome> {
    this.gc();
    if ([...this.requests.values()].filter((r) => r.userId === userId).length >= MAX_PENDING_PER_USER) {
      throw new HttpError(429, 'too_many_runs', 'Too many notebook runs are waiting');
    }
    const id = randomUUID();
    let claimed!: () => void;
    let finished!: (results: CellRunResult[]) => void;
    const claimP = new Promise<void>((resolve) => (claimed = resolve));
    const resultP = new Promise<CellRunResult[]>((resolve) => (finished = resolve));
    const request: RunRequest = {
      id,
      userId,
      projectId,
      notebookId,
      cellIds,
      claimed: false,
      onClaim: claimed,
      onResult: finished,
      expires: Date.now() + CLAIM_MS + timeoutMs + 60_000,
    };
    const noBrowser = () =>
      new HttpError(
        409,
        'no_browser',
        `Python runs in the browser: open the project in WebVensim (${projectUrl}) with the same account, then try again.`,
      );
    this.requests.set(id, request);
    try {
      if (this.collab.notifyUser(projectId, userId, { type: 'notebook-run', requestId: id }) === 0) throw noBrowser();
      const timer = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms).unref());
      if ((await Promise.race([claimP.then(() => true), timer(CLAIM_MS, false)])) === false) throw noBrowser();
      const results = await Promise.race([resultP, timer(timeoutMs, null)]);
      return results ? { status: 'done', results } : { status: 'timeout', results: [] };
    } finally {
      // a late result is not needed any more
      this.requests.delete(id);
    }
  }

  /** The page's claim: the first one gets the cells to run, others get 409. */
  claim(id: string, userId: string): { projectId: string; notebookId: string; cellIds: string[] } {
    const r = this.requests.get(id);
    if (!r || r.userId !== userId) throw new HttpError(404, 'run_not_found', 'Run request not found');
    if (r.claimed) throw new HttpError(409, 'run_claimed', 'Another window runs these cells');
    r.claimed = true;
    r.onClaim();
    return { projectId: r.projectId, notebookId: r.notebookId, cellIds: r.cellIds };
  }

  complete(id: string, userId: string, results: CellRunResult[]): void {
    const r = this.requests.get(id);
    if (!r || r.userId !== userId || !r.claimed) return; // timed out meanwhile: nobody waits
    r.onResult(results);
  }
}
