import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { SysDynLabApp } from '../src/app';
import { as, createTestApp, registerUser, type TestUser } from './helpers';

/**
 * AI assistants work on what the user has open in SysDynLab: the project, the
 * view (sheet) or notebook shown, the selection — see collab/presence.ts and
 * projects/openEditors.ts.
 */

const run = promisify(execFile);

let server: SysDynLabApp;
let base: string;
let alice: TestUser;
let bob: TestUser;
let token: string;
let client: Client;
let windows: (() => void)[] = [];

beforeAll(async () => {
  server = await createTestApp();
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(server.app.server.address() as AddressInfo).port}`;
  alice = await registerUser(server.app, 'Alice');
  bob = await registerUser(server.app, 'Bob');
  token = (await as(server.app, alice).post('/api/users/me/tokens', { name: 'claude' })).json().token;
  client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/api/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
});

afterEach(() => {
  for (const close of windows) close();
  windows = [];
});

afterAll(async () => {
  await client?.close();
  await server?.close();
});

type ToolResult = { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: Record<string, unknown> };
type Ctx = {
  current: null | {
    project: { id: string; name: string };
    shows: string;
    view: { id: string; name: string } | null;
    notebook: { id: string; name: string } | null;
    selected: string[];
    editing?: string;
    lastActive: string | null;
  };
  others?: Ctx['current'][];
};

async function tool(name: string, args: Record<string, unknown> = {}) {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const res = await tool(name, args);
  if (res.isError) throw new Error(`${name} failed: ${res.content[0]?.text}`);
  return res.structuredContent as Record<string, unknown>;
}

const context = async () => (await call('get_current_context')) as unknown as Ctx;

async function until<T>(get: () => Promise<T>, ok: (v: T) => boolean, what: string): Promise<T> {
  let v = await get();
  for (let i = 0; i < 150 && !ok(v); i++) {
    await new Promise((r) => setTimeout(r, 20));
    v = await get();
  }
  if (!ok(v)) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(v)}`);
  return v;
}

const bearer = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
  server.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload !== undefined ? { payload: payload as object } : {}) });

/** An editor window of `user` with the project open; `presence` is what the page publishes (see PeerState). */
async function openWindow(user: TestUser, projectId: string, presence: Record<string, unknown>) {
  let synced = false;
  const ws = new HocuspocusProviderWebsocket({ url: `${base.replace('http', 'ws')}/collab`, delay: 100, minDelay: 100, maxDelay: 500 });
  const provider = new HocuspocusProvider({
    websocketProvider: ws,
    name: projectId,
    document: new Y.Doc(),
    token: async () => (await as(server.app, user).post('/api/collab/token', { projectId })).json().token,
    onSynced: () => (synced = true),
  });
  provider.attach();
  const close = () => {
    provider.destroy();
    ws.destroy();
  };
  windows.push(close);
  const awareness = provider.awareness!;
  const set = (patch: Record<string, unknown>) => awareness.setLocalState({ ...awareness.getLocalState(), ...patch });
  set({ user: { id: user.id, name: user.name, color: '#888888' }, layout: 'diagram', ...presence });
  await until(async () => synced, Boolean, 'sync');
  return { provider, awareness, set, close };
}

async function newProject(name: string, ops: unknown[] = []) {
  const id = (await bearer('POST', '/api/projects', { name })).json().project.id as string;
  if (ops.length) expect((await bearer('POST', `/api/projects/${id}/edit`, { ops })).statusCode).toBe(200);
  return id;
}

async function modelOf(id: string) {
  return (await bearer('GET', `/api/projects/${id}/model`)).json() as {
    views: Record<string, { id: string; name: string }>;
    elements: Record<string, { id: string; view: string; varId?: string }>;
    variables: Record<string, { id: string; name: string }>;
  };
}

describe('what the user has open', () => {
  it('without an open editor the assistant has to ask', async () => {
    await newProject('Closed');
    expect(await context()).toMatchObject({ current: null, message: expect.stringContaining('no project open') });
    const res = await tool('get_model');
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain('no project open');
    expect((await bearer('GET', '/api/users/me/editors')).json()).toEqual({ editors: [] });
  });

  it('tells the project, sheet and selection, and the tools default to them', async () => {
    const a = await newProject('Workforce', [
      { op: 'addVariable', name: 'Population', kind: 'stock', initial: '100' },
      { op: 'addView', name: 'Sector B' },
      { op: 'addVariable', name: 'Workers', kind: 'stock', initial: '10', view: 'Sector B' },
    ]);
    // a project with a similar name that must not be touched
    const other = await newProject('Workforce (old)');
    const m = await modelOf(a);
    const sectorB = Object.values(m.views).find((v) => v.name === 'Sector B')!;
    const workers = Object.values(m.variables).find((v) => v.name === 'Workers')!;
    const workersEl = Object.values(m.elements).find((e) => e.varId === workers.id)!;

    await openWindow(alice, other, { activeAt: Date.now() - 60_000 });
    const w = await openWindow(alice, a, { view: sectorB.id, selection: [workersEl.id], editing: workers.id, activeAt: Date.now() });
    const ctx = await until(context, (c) => c.current?.project.id === a && !!c.others?.length, 'both windows');
    expect(ctx.current).toMatchObject({ project: { name: 'Workforce' }, shows: 'diagram', view: { name: 'Sector B' }, notebook: null, selected: ['Workers'], editing: 'Workers' });
    expect(ctx.others).toEqual([expect.objectContaining({ project: expect.objectContaining({ id: other }) })]);

    const list = (await call('list_projects')).projects as { id: string; open?: boolean; current?: boolean }[];
    expect(list.find((p) => p.id === a)).toMatchObject({ open: true, current: true });
    expect(list.find((p) => p.id === other)).toMatchObject({ open: true });
    expect(list.find((p) => p.id === other)?.current).toBeUndefined();

    const model = await call('get_model');
    expect(model.project).toMatchObject({ id: a });
    expect(model.editor).toMatchObject({ view: 'Sector B', selected: ['Workers'] });

    // no project given: the open one, and new variables go into the sheet the user is looking at
    const edit = await call('edit_model', {
      ops: [
        { op: 'addVariable', name: 'hiring', to: 'Workers', equation: '1' },
        { op: 'addVariable', name: 'hiring delay', equation: '3' },
      ],
    });
    expect((edit.results as { viewId: string }[]).map((r) => r.viewId)).toEqual([sectorB.id, sectorB.id]);
    expect(Object.values((await modelOf(other)).variables)).toEqual([]);
    // a flow between stocks drawn elsewhere still goes where its stocks are
    const flow = await call('edit_model', { ops: [{ op: 'addVariable', name: 'births', to: 'Population', equation: '1' }] });
    expect((flow.results as { viewId: string }[])[0]!.viewId).not.toBe(sectorB.id);

    // the user switches to the other window
    w.set({ activeAt: Date.now() - 120_000 });
    await until(context, (c) => c.current?.project.id === other, 'the other window in front');
    expect((await call('get_model')).project).toMatchObject({ id: other });
  });

  it('uses the open notebook and creates notebooks only when asked', async () => {
    const a = await newProject('Notebooks');
    const added = (await bearer('POST', `/api/projects/${a}/notebooks/Analysis/cells`, { cells: [{ source: 'x = 1' }] })).json();
    await bearer('POST', `/api/projects/${a}/notebooks/Scratch/cells`, { cells: [{ source: 'y = 2' }] });
    const w = await openWindow(alice, a, { activeAt: Date.now() });

    // no notebook open: the assistant is told which ones exist
    await until(context, (c) => c.current?.project.id === a, 'the window');
    const none = await tool('add_notebook_cells', { cells: [{ source: 'print(1)' }] });
    expect(none.isError).toBe(true);
    expect(none.content[0]!.text).toContain('"Analysis", "Scratch"');

    w.set({ notebook: added.notebook, layout: 'notebook' });
    const ctx = await until(context, (c) => !!c.current?.notebook, 'the notebook');
    expect(ctx.current).toMatchObject({ shows: 'notebook', notebook: { name: 'Analysis' } });

    const more = await call('add_notebook_cells', { cells: [{ source: 'print(x)' }] });
    expect(more).toMatchObject({ notebook: added.notebook, created: false });
    const read = await call('read_notebook');
    expect((read.cells as { source: string }[]).map((c) => c.source)).toEqual(['x = 1', 'print(x)']);
    // a cell id is enough to find its notebook
    await call('update_notebook_cell', { cellId: (more.cellIds as string[])[0], source: 'print(x + 1)' });
    expect(((await call('read_notebook', { notebook: 'Analysis' })).cells as { source: string }[])[1]!.source).toBe('print(x + 1)');

    // a similar name is not a reason to make a new notebook
    const typo = await tool('add_notebook_cells', { notebook: 'Analyses', cells: [{ source: '1' }] });
    expect(typo.isError).toBe(true);
    expect(typo.content[0]!.text).toContain('Set create to true');
    expect(await call('add_notebook_cells', { notebook: 'Report', create: true, cells: [{ type: 'markdown', source: '# Report' }] })).toMatchObject({ created: true });
    expect(((await call('list_notebooks')).notebooks as { name: string }[]).map((n) => n.name)).toEqual(['Analysis', 'Scratch', 'Report']);
  });

  it('collaborators cannot pretend to be the user’s window', async () => {
    const mine = await newProject('Private');
    const shared = await newProject('Shared');
    await as(server.app, alice).post(`/api/projects/${shared}/members`, { email: bob.email, role: 'editor' });

    await openWindow(alice, mine, { activeAt: Date.now() - 1000 });
    const victim = await openWindow(alice, shared, { activeAt: Date.now() - 60_000 });
    await until(context, (c) => c.current?.project.id === mine && c.others?.length === 1 && c.others[0]!.project.id === shared, 'both windows');

    // Bob's own window, and a forged update of Alice's window in the shared project, both "used just now"
    const attacker = await openWindow(bob, shared, { user: { id: alice.id, name: 'Alice', color: '#888888' }, activeAt: Date.now() + 1e9 });
    const id = victim.provider.document.clientID;
    const forged = attacker.awareness as unknown as {
      states: Map<number, unknown>;
      meta: Map<number, { clock: number; lastUpdated: number }>;
      emit(name: string, args: unknown[]): void;
    };
    forged.states.set(id, { user: { id: alice.id, name: 'Alice', color: '#888888' }, activeAt: Date.now() + 1e9, view: 'forged' });
    forged.meta.set(id, { clock: 1000, lastUpdated: Date.now() });
    forged.emit('update', [{ added: [], updated: [id], removed: [] }, 'local']);
    const doc = server.ctx.collab.liveDocument(shared)!;
    await until(async () => (doc.awareness.getStates().get(id) as { view?: string } | undefined)?.view, (v) => v === 'forged', 'the forged state');

    const ctx = await context();
    expect(ctx.current?.project.id).toBe(mine);
    expect(ctx.others).toHaveLength(1);
    expect(Date.parse(ctx.others![0]!.lastActive!)).toBeLessThan(Date.now() - 30_000);
    expect((await call('get_model')).project).toMatchObject({ id: mine });
  });

  it.skipIf(!(() => { try { execFileSync('python3', ['--version']); return true; } catch { return false; } })())('the skill’s script knows it too', async () => {
    const a = await newProject('Script context', [{ op: 'addVariable', name: 'Stock', kind: 'stock', initial: '1' }]);
    await openWindow(alice, a, { activeAt: Date.now() });
    await until(context, (c) => c.current?.project.id === a, 'the window');
    const dir = mkdtempSync(join(tmpdir(), 'sdl-ctx-'));
    windows.push(() => rmSync(dir, { recursive: true, force: true }));
    const script = join(dir, 'sysdynlab.py');
    writeFileSync(script, (await server.app.inject({ method: 'GET', url: '/api/integrations/sysdynlab.py' })).body);
    const env = { ...process.env, SYSDYNLAB_URL: base, SYSDYNLAB_TOKEN: token };
    const ctx = JSON.parse((await run('python3', [script, 'context'], { env })).stdout);
    expect(ctx.current.project).toMatchObject({ id: a, name: 'Script context' });
    const summary = JSON.parse((await run('python3', [script, 'summary', '.'], { env })).stdout);
    expect(summary.variables.map((v: { name: string }) => v.name)).toEqual(['Stock']);
  });
});
