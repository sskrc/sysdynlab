import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SysDynLabApp } from '../src/app';
import { as, createTestApp, registerUser, type TestUser } from './helpers';

let server: SysDynLabApp;
let base: string;
let alice: TestUser;
let token: string;
let readToken: string;

beforeAll(async () => {
  server = await createTestApp();
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(server.app.server.address() as AddressInfo).port}`;
  alice = await registerUser(server.app, 'Alice');
  token = (await as(server.app, alice).post('/api/users/me/tokens', { name: 'claude' })).json().token;
  readToken = (await as(server.app, alice).post('/api/users/me/tokens', { name: 'reader', readOnly: true })).json().token;
});

afterAll(async () => {
  await server?.close();
});

let seq = 0;
async function rpc(t: string | null, method: string, params?: unknown, notification = false) {
  return server.app.inject({
    method: 'POST',
    url: '/api/mcp',
    headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), accept: 'application/json, text/event-stream' },
    payload: { jsonrpc: '2.0', method, ...(notification ? {} : { id: ++seq }), ...(params !== undefined ? { params } : {}) },
  });
}

async function connect(t: string) {
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/api/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${t}` } },
  });
  await client.connect(transport);
  return client;
}

type ToolResult = { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: Record<string, unknown> };

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const res = (await client.callTool({ name, arguments: args })) as ToolResult;
  if (res.isError) throw new Error(`${name} failed: ${res.content[0]?.text}`);
  return (res.structuredContent ?? res.content[0]!.text) as Record<string, unknown> & string;
}

describe('MCP endpoint (JSON-RPC)', () => {
  it('needs a token', async () => {
    const res = await rpc(null, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toContain('Bearer');
  });

  it('negotiates the protocol version and lists tools', async () => {
    const init = await rpc(token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } });
    expect(init.statusCode).toBe(200);
    expect(init.json().result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'sysdynlab' }, capabilities: { tools: {} } });
    expect(init.json().result.instructions).toContain('edit_model');
    const future = await rpc(token, 'initialize', { protocolVersion: '2099-01-01', capabilities: {}, clientInfo: { name: 'x', version: '1' } });
    expect(future.json().result.protocolVersion).toBe('2025-11-25');

    expect((await rpc(token, 'notifications/initialized', undefined, true)).statusCode).toBe(202);
    const tools = (await rpc(token, 'tools/list')).json().result.tools as { name: string; inputSchema: { type: string } }[];
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['list_projects', 'get_model', 'edit_model', 'simulate', 'add_notebook_cells']));
    for (const t of tools) expect(t.inputSchema.type).toBe('object');
    expect(JSON.stringify(tools.find((t) => t.name === 'edit_model'))).toContain('addVariable');
  });

  it('read-only tokens only get the reading tools', async () => {
    const tools = (await rpc(readToken, 'tools/list')).json().result.tools as { name: string }[];
    const names = tools.map((t) => t.name);
    expect(names).toContain('get_model');
    expect(names).not.toContain('edit_model');
    expect(names).not.toContain('create_project');
    const res = (await rpc(readToken, 'tools/call', { name: 'create_project', arguments: { name: 'x' } })).json();
    expect(res.error.code).toBe(-32602);
  });

  it('answers unknown methods, bad messages and GET', async () => {
    expect((await rpc(token, 'resources/list')).json().error.code).toBe(-32601);
    const bad = await server.app.inject({ method: 'POST', url: '/api/mcp', headers: { authorization: `Bearer ${token}` }, payload: { hello: 1 } });
    expect(bad.json().error.code).toBe(-32600);
    const get = await server.app.inject({ method: 'GET', url: '/api/mcp', headers: { authorization: `Bearer ${token}` } });
    expect(get.statusCode).toBe(405);
    const batch = await server.app.inject({
      method: 'POST',
      url: '/api/mcp',
      headers: { authorization: `Bearer ${token}` },
      payload: [{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }],
    });
    expect(batch.json()).toEqual([{ jsonrpc: '2.0', id: 1, result: {} }]);
  });

  it('reports tool errors to the model as results', async () => {
    const res = (await rpc(token, 'tools/call', { name: 'get_model', arguments: { project: 'no such project' } })).json();
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toContain('no project named');
    const invalid = (await rpc(token, 'tools/call', { name: 'get_model', arguments: {} })).json();
    expect(invalid.result.isError).toBe(true);
    expect(invalid.result.content[0].text).toContain('project');
  });
});

describe('MCP with the official SDK client', () => {
  it('builds, simulates and documents a model', async () => {
    const client = await connect(token);
    try {
      expect(client.getServerVersion()?.name).toBe('sysdynlab');
      const created = await call(client, 'create_project', { name: 'Bathtub' });
      const project = (created.project as { id: string; url: string }).id;
      expect((created.project as { url: string }).url).toBe(`http://localhost:5173/p/${project}`);

      const bad = (await client.callTool({ name: 'edit_model', arguments: { project, ops: [{ op: 'updateVariable', name: 'Water', equation: '1' }] } })) as ToolResult;
      expect(bad.isError).toBe(true);
      expect(bad.content[0]!.text).toContain('ops[0] (updateVariable): Unknown variable "Water"');

      const edit = await call(client, 'edit_model', {
        project: 'bathtub', // by name, case-insensitive
        ops: [
          { op: 'setSettings', finalTime: 20, timeUnits: 'Minute' },
          { op: 'addVariable', name: 'Water', kind: 'stock', initial: '50', units: 'liter' },
          { op: 'addVariable', name: 'inflow', to: 'Water', equation: '5', units: 'liter/Minute' },
          { op: 'addVariable', name: 'outflow', from: 'Water', equation: 'Water / drain time', units: 'liter/Minute' },
          { op: 'addVariable', name: 'drain time', equation: '4', units: 'Minute' },
        ],
      });
      expect(edit).toMatchObject({ changed: true, diagnosis: { ok: true, errors: 0 } });

      const sim = await call(client, 'simulate', { project, points: 5 });
      expect((sim.time as number[]).length).toBe(5);
      const water = (sim.summary as Record<string, { initial: number; final: number }>).Water!;
      expect(water.initial).toBe(50);
      expect(water.final).toBeCloseTo(20, 0); // equilibrium inflow * drain time

      const model = await call(client, 'get_model', { project: `http://localhost:5173/p/${project}` });
      expect((model.variables as { name: string }[]).map((v) => v.name)).toEqual(['Water', 'inflow', 'outflow', 'drain time']);
      expect((model.diagnosis as { ok: boolean }).ok).toBe(true);

      const loops = await call(client, 'analyze_loops', { project });
      expect(loops.loops).toEqual([{ polarity: '-', length: 2, variables: expect.arrayContaining(['Water', 'outflow']) }]);

      const mdl = await call(client, 'export_mdl', { project });
      expect(mdl).toContain('Water');

      const fns = await call(client, 'list_functions', { category: 'delay' });
      expect((fns.functions as { name: string }[]).map((f) => f.name)).toContain('DELAY FIXED');

      const missing = (await client.callTool({ name: 'add_notebook_cells', arguments: { project, notebook: 'Analysis', cells: [{ source: '1' }] } })) as ToolResult;
      expect(missing.isError).toBe(true);
      expect(missing.content[0]!.text).toContain('Set create to true');
      const nb = await call(client, 'add_notebook_cells', {
        project,
        notebook: 'Analysis',
        create: true,
        cells: [{ type: 'markdown', source: '# Bathtub' }, { source: 'import sysdynlab as sdl\nsdl.simulate()' }],
      });
      expect(nb.created).toBe(true);
      const more = await call(client, 'add_notebook_cells', { project, notebook: 'analysis', cells: [{ source: 'print(1)' }], after: (nb.cellIds as string[])[0] });
      expect(more.created).toBe(false);
      await call(client, 'update_notebook_cell', { project, notebook: 'Analysis', cellId: (more.cellIds as string[])[0], source: 'print(2)' });
      const read = await call(client, 'read_notebook', { project, notebook: 'Analysis' });
      expect((read.cells as { source: string }[]).map((c) => c.source)).toEqual(['# Bathtub', 'print(2)', 'import sysdynlab as sdl\nsdl.simulate()']);
      const list = await call(client, 'list_notebooks', { project });
      expect(list.notebooks).toEqual([{ id: nb.notebook, name: 'Analysis', cells: 3 }]);

      const snaps = await call(client, 'list_snapshots', { project });
      expect((snaps.snapshots as { label: string }[])[0]!.label).toBe('Before AI assistant edits by Alice');
      await call(client, 'restore_snapshot', { project, snapshotId: (snaps.snapshots as { id: string }[])[0]!.id });
      const after = await call(client, 'get_model', { project });
      expect(after.variables).toEqual([]);

      const projects = await call(client, 'list_projects', {});
      expect((projects.projects as { name: string }[]).map((p) => p.name)).toContain('Bathtub');
    } finally {
      await client.close();
    }
  });
});
