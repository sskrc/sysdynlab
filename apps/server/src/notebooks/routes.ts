import type { NotebookOutput } from '@webvensim/model';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/sessions';
import type { AppContext } from '../context';
import { parseBody, parseUuid } from '../lib/validation';
import { requireRole } from '../projects/access';
import { DEFAULT_RUN_TIMEOUT_S, addCells, changeCell, listProjectNotebooks, readProjectNotebook, runCells } from './service';

const cellInput = z.object({ type: z.enum(['code', 'markdown']).optional(), source: z.string().max(200_000) });
const timeoutSeconds = z.number().int().min(5).max(600).optional();

const addBody = z.object({
  cells: z.array(cellInput).min(1).max(100),
  after: z.string().max(100).optional(),
  /** run the new code cells right away (in the user's browser) */
  run: z.boolean().optional(),
  /** create the notebook when there is none of that name (default: true) */
  create: z.boolean().optional(),
  timeoutSeconds,
});
const changeBody = z.object({ source: z.string().max(200_000) });
const runBody = z.object({ cellIds: z.array(z.string().min(1).max(100)).max(500).optional(), timeoutSeconds });
const resultBody = z.object({
  results: z
    .array(
      z.object({
        cellId: z.string().max(100),
        ran: z.boolean(),
        ok: z.boolean(),
        executionCount: z.number().int().nullable(),
        outputs: z.array(z.looseObject({ output_type: z.string() })).max(1000),
      }),
    )
    .max(500),
});

type P = { Params: { id: string; nb: string; cell?: string } };

export function registerNotebookRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  app.get<P>('/api/projects/:id/notebooks', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'viewer');
    return { notebooks: await listProjectNotebooks(ctx, id) };
  });

  /** `:nb` is the notebook's id or its name. */
  app.get<P>('/api/projects/:id/notebooks/:nb', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'viewer');
    return readProjectNotebook(ctx, id, req.params.nb);
  });

  /** Adds cells (a notebook of that name is created when there is none, unless `create` is false); `run` also runs them. */
  app.post<P>('/api/projects/:id/notebooks/:nb/cells', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'editor');
    const body = parseBody(addBody, req.body);
    const added = await addCells(ctx, id, req.params.nb, body.cells, body.after, body.create ?? true);
    if (!body.run) return added;
    const code = added.cellIds.filter((_, i) => (body.cells[i]!.type ?? 'code') === 'code');
    const run = code.length ? await runCells(ctx, user.id, id, added.notebook, code, (body.timeoutSeconds ?? DEFAULT_RUN_TIMEOUT_S) * 1000) : null;
    return { ...added, run };
  });

  app.patch<P>('/api/projects/:id/notebooks/:nb/cells/:cell', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'editor');
    await changeCell(ctx, id, req.params.nb, req.params.cell!, parseBody(changeBody, req.body));
    return { ok: true };
  });

  app.delete<P>('/api/projects/:id/notebooks/:nb/cells/:cell', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'editor');
    await changeCell(ctx, id, req.params.nb, req.params.cell!, { delete: true });
    return { ok: true };
  });

  /** Runs cells (default: all code cells) in the user's browser and returns their outputs. */
  app.post<P>('/api/projects/:id/notebooks/:nb/run', async (req) => {
    const user = requireUser(req);
    const id = parseUuid(req.params.id, 'project_not_found');
    await requireRole(db, id, user.id, 'editor');
    const body = parseBody(runBody, req.body);
    return runCells(ctx, user.id, id, req.params.nb, body.cellIds, (body.timeoutSeconds ?? DEFAULT_RUN_TIMEOUT_S) * 1000);
  });

  /* ------------------------------------------------- the browser's side */

  app.post<{ Params: { rid: string } }>('/api/notebook-runs/:rid/claim', async (req) => {
    const user = requireUser(req);
    const rid = parseUuid(req.params.rid, 'run_not_found');
    const run = ctx.notebookRuns.claim(rid, user.id);
    // access may have changed since the request was made
    await requireRole(db, run.projectId, user.id, 'editor');
    return run;
  });

  app.post<{ Params: { rid: string } }>('/api/notebook-runs/:rid/result', async (req) => {
    const user = requireUser(req);
    const rid = parseUuid(req.params.rid, 'run_not_found');
    const body = parseBody(resultBody, req.body);
    ctx.notebookRuns.complete(rid, user.id, body.results.map((r) => ({ ...r, outputs: r.outputs as unknown as NotebookOutput[] })));
    return { ok: true };
  });
}
