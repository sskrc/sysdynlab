import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { SysDynLabApp } from '../src/app';
import { as, createTestApp, registerUser, type TestUser } from './helpers';

const run = promisify(execFile);
/** a 1x1 PNG */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let server: SysDynLabApp;
let base: string;
let alice: TestUser;
let bob: TestUser;
let token: string;
let readToken: string;
const cleanups: (() => void)[] = [];

beforeAll(async () => {
  server = await createTestApp();
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(server.app.server.address() as AddressInfo).port}`;
  alice = await registerUser(server.app, 'Alice');
  bob = await registerUser(server.app, 'Bob');
  token = (await as(server.app, alice).post('/api/users/me/tokens', { name: 'agent' })).json().token;
  readToken = (await as(server.app, alice).post('/api/users/me/tokens', { name: 'reader', readOnly: true })).json().token;
});

afterAll(async () => {
  for (const c of cleanups) c();
  await server?.close();
});

const bearer = (t: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
  server.app.inject({ method, url, headers: { authorization: `Bearer ${t}` }, ...(payload !== undefined ? { payload: payload as object } : {}) });

async function until(cond: () => boolean, what: string) {
  for (let i = 0; i < 250 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`timed out waiting for ${what}`);
}

type Behaviour = 'answer' | 'claim-only' | 'ignore';

/**
 * A browser with the project open, as the editor behaves: on a `notebook-run` notice it claims the
 * request with its session and posts outputs back (instead of running Python).
 */
async function openBrowser(user: TestUser, projectId: string, behaviour: Behaviour = 'answer') {
  const state = { synced: false, claims: 0, conflicts: 0, ran: [] as string[][] };
  const ws = new HocuspocusProviderWebsocket({ url: `${base.replace('http', 'ws')}/collab`, delay: 100, minDelay: 100, maxDelay: 500 });
  const provider = new HocuspocusProvider({
    websocketProvider: ws,
    name: projectId,
    document: new Y.Doc(),
    token: async () => (await as(server.app, user).post('/api/collab/token', { projectId })).json().token,
    onSynced: () => (state.synced = true),
    onStateless: async ({ payload }) => {
      const notice = JSON.parse(payload) as { type: string; requestId?: string };
      if (notice.type !== 'notebook-run' || behaviour === 'ignore') return;
      const claim = await as(server.app, user).post(`/api/notebook-runs/${notice.requestId}/claim`);
      if (claim.statusCode !== 200) {
        state.conflicts++;
        return;
      }
      state.claims++;
      const { cellIds } = claim.json() as { cellIds: string[] };
      state.ran.push(cellIds);
      if (behaviour === 'claim-only') return;
      const results = cellIds.map((cellId, i) => ({
        cellId,
        ran: true,
        ok: true,
        executionCount: i + 1,
        outputs: [
          { output_type: 'stream', name: 'stdout', text: `hello from ${cellId}\n` },
          { output_type: 'display_data', data: { 'image/png': PNG, 'text/plain': '<Figure size 640x480>', 'text/html': '<b>x</b>' } },
        ],
      }));
      await as(server.app, user).post(`/api/notebook-runs/${notice.requestId}/result`, { results });
    },
  });
  provider.attach();
  const close = () => {
    provider.destroy();
    ws.destroy();
  };
  cleanups.push(close);
  await until(() => state.synced, 'sync');
  return { state, close };
}

async function newProject(name: string) {
  const res = await bearer(token, 'POST', '/api/projects', { name });
  return res.json().project.id as string;
}

describe('notebooks over the API', () => {
  it('adds, reads, changes and deletes cells', async () => {
    const id = await newProject('Cells');
    const added = await bearer(token, 'POST', `/api/projects/${id}/notebooks/Analysis/cells`, {
      cells: [{ type: 'markdown', source: '# Title' }, { source: 'print(1)' }],
    });
    expect(added.statusCode).toBe(200);
    const { notebook, cellIds, created } = added.json();
    expect(created).toBe(true);
    const more = await bearer(token, 'POST', `/api/projects/${id}/notebooks/analysis/cells`, { cells: [{ source: 'x = 2' }], after: cellIds[0] });
    expect(more.json().created).toBe(false);
    expect((await bearer(token, 'PATCH', `/api/projects/${id}/notebooks/${notebook}/cells/${cellIds[1]}`, { source: 'print(3)' })).statusCode).toBe(200);
    const read = (await bearer(token, 'GET', `/api/projects/${id}/notebooks/Analysis`)).json();
    expect(read.cells.map((c: { source: string }) => c.source)).toEqual(['# Title', 'x = 2', 'print(3)']);
    expect((await bearer(token, 'DELETE', `/api/projects/${id}/notebooks/Analysis/cells/${more.json().cellIds[0]}`)).statusCode).toBe(200);
    expect((await bearer(token, 'GET', `/api/projects/${id}/notebooks`)).json().notebooks).toEqual([{ id: notebook, name: 'Analysis', cells: 2 }]);
    expect((await bearer(token, 'GET', `/api/projects/${id}/notebooks/Nope`)).statusCode).toBe(404);
    // read-only tokens may read, not write
    expect((await bearer(readToken, 'GET', `/api/projects/${id}/notebooks/Analysis`)).statusCode).toBe(200);
    expect((await bearer(readToken, 'POST', `/api/projects/${id}/notebooks/Analysis/cells`, { cells: [{ source: '1' }] })).statusCode).toBe(403);
    expect((await bearer(readToken, 'POST', `/api/projects/${id}/notebooks/Analysis/run`, {})).statusCode).toBe(403);
  });

  it('needs a browser of the same user to run cells', async () => {
    const id = await newProject('No browser');
    await bearer(token, 'POST', `/api/projects/${id}/notebooks/NB/cells`, { cells: [{ source: 'print(1)' }] });
    const res = await bearer(token, 'POST', `/api/projects/${id}/notebooks/NB/run`, {});
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({ code: 'no_browser' });
    expect(res.json().error.message).toContain(`/p/${id}`);
    // Bob's open editor does not run Alice's request
    await as(server.app, alice).post(`/api/projects/${id}/members`, { email: bob.email, role: 'editor' });
    const b = await openBrowser(bob, id);
    expect((await bearer(token, 'POST', `/api/projects/${id}/notebooks/NB/run`, {})).statusCode).toBe(409);
    expect(b.state.claims).toBe(0);
    b.close();
  });

  it('runs cells in the user’s open editor and returns the outputs', async () => {
    const id = await newProject('Run');
    const added = (
      await bearer(token, 'POST', `/api/projects/${id}/notebooks/NB/cells`, {
        cells: [{ type: 'markdown', source: '# Plot' }, { source: 'print(1)' }, { source: 'plot()' }],
      })
    ).json();
    // two windows: only one runs the request
    const w1 = await openBrowser(alice, id);
    const w2 = await openBrowser(alice, id);
    const res = await bearer(token, 'POST', `/api/projects/${id}/notebooks/NB/run`, {});
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.status).toBe('done');
    expect(body.cells.map((c: { id: string }) => c.id)).toEqual(added.cellIds.slice(1)); // the code cells, in order
    expect(body.cells[0]).toMatchObject({ ran: true, ok: true, executionCount: 1, output: `hello from ${added.cellIds[1]}\n<Figure size 640x480>\n[image]` });
    expect(body.cells[0].images).toEqual([{ mimeType: 'image/png', data: PNG }]);
    await until(() => w1.state.claims + w1.state.conflicts + w2.state.claims + w2.state.conflicts === 2, 'both windows');
    expect(w1.state.claims + w2.state.claims).toBe(1);

    // add and run in one go
    const both = await bearer(token, 'POST', `/api/projects/${id}/notebooks/NB/cells`, { cells: [{ source: 'print(4)' }], run: true });
    expect(both.json().run).toMatchObject({ status: 'done', cells: [{ id: both.json().cellIds[0], ok: true }] });
    w1.close();
    w2.close();
  });

  it('a request cannot be claimed by somebody else, and an unanswered run times out', async () => {
    const id = await newProject('Timeout');
    await bearer(token, 'POST', `/api/projects/${id}/notebooks/NB/cells`, { cells: [{ source: 'while True: pass' }] });
    const w = await openBrowser(alice, id, 'claim-only');
    const pending = bearer(token, 'POST', `/api/projects/${id}/notebooks/NB/run`, { timeoutSeconds: 5 });
    await until(() => w.state.claims === 1, 'claim');
    const res = await pending;
    expect(res.json()).toMatchObject({ status: 'timeout', cells: [] });
    // claiming an unknown or foreign request yields nothing
    expect((await as(server.app, bob).post(`/api/notebook-runs/00000000-0000-4000-8000-000000000000/claim`)).statusCode).toBe(404);
    w.close();
  });

  it('MCP: an assistant runs cells and sees text and plots', async () => {
    const id = await newProject('MCP run');
    const w = await openBrowser(alice, id);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/api/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    try {
      const res = (await client.callTool({
        name: 'add_notebook_cells',
        arguments: { project: id, notebook: 'Assistant', create: true, cells: [{ source: 'import matplotlib.pyplot as plt' }], run: true },
      })) as { isError?: boolean; content: { type: string; text?: string; data?: string; mimeType?: string }[]; structuredContent: Record<string, unknown> };
      expect(res.isError).toBeFalsy();
      expect(res.structuredContent).toMatchObject({ status: 'done', created: true, cells: [{ ok: true, images: 1 }] });
      expect(res.content[1]).toEqual({ type: 'image', data: PNG, mimeType: 'image/png' });
      const again = (await client.callTool({ name: 'run_notebook_cells', arguments: { project: id, notebook: 'Assistant' } })) as { content: { type: string }[] };
      expect(again.content.map((c) => c.type)).toEqual(['text', 'image']);
      w.close();
      const closed = (await client.callTool({ name: 'run_notebook_cells', arguments: { project: id, notebook: 'Assistant' } })) as { isError?: boolean; content: { text: string }[] };
      expect(closed.isError).toBe(true);
      expect(closed.content[0]!.text).toContain('open the project in SysDynLab');
    } finally {
      await client.close();
    }
  });

  it.skipIf(!(() => { try { execFileSync('python3', ['--version']); return true; } catch { return false; } })())('the skill’s script adds and runs cells and saves the plots', async () => {
    const id = await newProject('Script run');
    const w = await openBrowser(alice, id);
    const dir = mkdtempSync(join(tmpdir(), 'sdl-nb-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const script = join(dir, 'sysdynlab.py');
    writeFileSync(script, (await server.app.inject({ method: 'GET', url: '/api/integrations/sysdynlab.py' })).body);
    const env = { ...process.env, SYSDYNLAB_URL: base, SYSDYNLAB_TOKEN: token };
    writeFileSync(join(dir, 'cell.py'), 'print("hi")\n');
    const out = (await run('python3', [script, 'add-cell', id, 'Script', '--new', '--file', join(dir, 'cell.py'), '--run', '--images', join(dir, 'img')], { env })).stdout;
    expect(out).toMatch(/cell \S+ added to notebook \S+ \(new notebook\)/);
    expect(out).toContain('[ok] In [1]');
    const image = /image: (.+\.png)/.exec(out)![1]!;
    expect(readFileSync(image).subarray(1, 4).toString()).toBe('PNG');
    const listing = (await run('python3', [script, 'notebook', id, 'Script'], { env })).stdout;
    expect(listing).toContain('print("hi")');
    w.close();
    const failed = await run('python3', [script, 'run', id, 'Script'], { env }).catch((e) => e);
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain('open the project in SysDynLab');
  });
});
