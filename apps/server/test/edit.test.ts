import type { AddressInfo } from 'node:net';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { yDocToModel, type Model } from '@webvensim/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { WebVensimApp } from '../src/app';
import { as, createTestApp, registerUser, type TestUser } from './helpers';

let server: WebVensimApp;
let alice: TestUser;
let bob: TestUser;
let token: string;
let readToken: string;

const SIR = [
  { op: 'addVariable', name: 'Susceptible', kind: 'stock', initial: '990', units: 'people' },
  { op: 'addVariable', name: 'Infected', kind: 'stock', initial: '10', units: 'people' },
  { op: 'addVariable', name: 'infection', from: 'Susceptible', to: 'Infected', equation: 'contact rate * Susceptible * Infected / 1000', units: 'people/Month' },
  { op: 'addVariable', name: 'contact rate', equation: '0.5', units: '1/Month' },
];

beforeAll(async () => {
  server = await createTestApp();
  alice = await registerUser(server.app, 'Alice');
  bob = await registerUser(server.app, 'Bob');
  token = (await as(server.app, alice).post('/api/users/me/tokens', { name: 'script' })).json().token;
  readToken = (await as(server.app, alice).post('/api/users/me/tokens', { name: 'reader', readOnly: true })).json().token;
});

afterAll(async () => {
  await server?.close();
});

const bearer = (t: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
  server.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${t}`, ...headers },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });

async function newProject(name = 'Edited') {
  const res = await bearer(token, 'POST', '/api/projects', { name });
  expect(res.statusCode).toBe(200);
  return res.json().project.id as string;
}

describe('editing API', () => {
  it('builds a model with operations and reports its diagnosis', async () => {
    const id = await newProject();
    const res = await bearer(token, 'POST', `/api/projects/${id}/edit`, { ops: SIR });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.changed).toBe(true);
    expect(body.results.map((r: { op: string }) => r.op)).toEqual(SIR.map((o) => o.op));
    expect(body.diagnosis.ok).toBe(true);
    expect(body.diagnosis.errors).toBe(0);

    const model: Model = (await bearer(token, 'GET', `/api/projects/${id}/model`)).json();
    const infected = Object.values(model.variables).find((v) => v.name === 'Infected')!;
    expect(infected.equation).toBe('infection');
    expect(Object.values(model.elements).filter((e) => e.type === 'flow')).toHaveLength(1);

    const sim = await bearer(token, 'POST', `/api/projects/${id}/simulate`, { variables: ['Infected'] });
    expect(sim.statusCode).toBe(200);
    expect(Object.keys(sim.json().series)).toEqual(['Infected']);

    // a safety snapshot of the previous state was taken
    const snaps = (await bearer(token, 'GET', `/api/projects/${id}/snapshots`)).json().snapshots;
    expect(snaps.map((s: { label: string }) => s.label)).toEqual(['Before API edits by Alice']);
  });

  it('summarises models for scripts', async () => {
    const id = await newProject();
    await bearer(token, 'POST', `/api/projects/${id}/edit`, { ops: [...SIR, { op: 'addVariable', name: 'broken', equation: 'nothing * 2' }] });
    const res = await bearer(token, 'GET', `/api/projects/${id}/summary`);
    expect(res.statusCode).toBe(200);
    const s = res.json();
    expect(s.variables.find((v: { name: string }) => v.name === 'infection')).toMatchObject({ kind: 'flow', from: 'Susceptible', to: 'Infected' });
    expect(s.diagnosis.ok).toBe(false);
    expect(s.diagnosis.problems[0]).toMatchObject({ severity: 'error', variable: 'broken' });
  });

  it('rejects invalid operations as a whole', async () => {
    const id = await newProject();
    const res = await bearer(token, 'POST', `/api/projects/${id}/edit`, {
      ops: [{ op: 'addVariable', name: 'fine', equation: '1' }, { op: 'updateVariable', name: 'missing', equation: '2' }],
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { code: 'invalid_op' }, opIndex: 1 });
    const model: Model = (await bearer(token, 'GET', `/api/projects/${id}/model`)).json();
    expect(Object.keys(model.variables)).toHaveLength(0);
    expect((await bearer(token, 'POST', `/api/projects/${id}/edit`, { ops: 'nope' })).statusCode).toBe(400);
  });

  it('dry runs change nothing', async () => {
    const id = await newProject();
    const res = await bearer(token, 'POST', `/api/projects/${id}/edit`, { ops: SIR, dryRun: true });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ changed: true, dryRun: true, diagnosis: { ok: true } });
    const model: Model = (await bearer(token, 'GET', `/api/projects/${id}/model`)).json();
    expect(Object.keys(model.variables)).toHaveLength(0);
  });

  it('checks roles: viewers cannot edit, non-members do not see the project', async () => {
    const id = await newProject();
    expect((await as(server.app, bob).post(`/api/projects/${id}/edit`, { ops: SIR })).statusCode).toBe(404);
    await as(server.app, alice).post(`/api/projects/${id}/members`, { email: bob.email, role: 'viewer' });
    expect((await as(server.app, bob).post(`/api/projects/${id}/edit`, { ops: SIR })).statusCode).toBe(403);
    expect((await as(server.app, bob).post(`/api/projects/${id}/edit`, { ops: SIR, dryRun: true })).statusCode).toBe(200);
  });

  it('read-only tokens can read, simulate and dry-run, but not change anything', async () => {
    const id = await newProject();
    await bearer(token, 'POST', `/api/projects/${id}/edit`, { ops: SIR });
    expect((await bearer(readToken, 'GET', `/api/projects/${id}/summary`)).statusCode).toBe(200);
    expect((await bearer(readToken, 'POST', `/api/projects/${id}/simulate`, {})).statusCode).toBe(200);
    expect((await bearer(readToken, 'POST', `/api/projects/${id}/edit`, { ops: SIR.slice(3), dryRun: true })).statusCode).toBe(400); // duplicate name
    const denied = [
      await bearer(readToken, 'POST', `/api/projects/${id}/edit`, { ops: [{ op: 'setInfo', description: 'x' }] }),
      await bearer(readToken, 'POST', '/api/projects', { name: 'nope' }),
      await bearer(readToken, 'PUT', `/api/projects/${id}/model`, { variables: {} }),
      await bearer(readToken, 'POST', '/api/collab/token', { projectId: id }),
      await bearer(readToken, 'DELETE', `/api/projects/${id}`),
    ];
    for (const r of denied) {
      expect(r.statusCode).toBe(403);
      expect(r.json().error.code).toBe('read_only_token');
    }
    const tokens = (await as(server.app, alice).get('/api/users/me/tokens')).json().tokens;
    expect(tokens.find((t: { name: string }) => t.name === 'reader').readOnly).toBe(true);
  });

  it('replaces the model from JSON or Vensim .mdl text', async () => {
    const id = await newProject();
    const mdl = `{UTF-8}
Population= INTEG (births, 100)
	~	people
	~		|
births= Population * birth rate
	~	people/Year
	~		|
birth rate= 0.02
	~	1/Year
	~		|
INITIAL TIME = 0
	~	Year
	~		|
FINAL TIME = 50
	~	Year
	~		|
TIME STEP = 1
	~	Year
	~		|
SAVEPER = TIME STEP
	~	Year
	~		|
`;
    const res = await server.app.inject({
      method: 'PUT',
      url: `/api/projects/${id}/model`,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
      payload: mdl,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().diagnosis.ok).toBe(true);
    const model: Model = (await bearer(token, 'GET', `/api/projects/${id}/model`)).json();
    expect(Object.values(model.variables).map((v) => v.name).sort()).toEqual(['Population', 'birth rate', 'births']);
    expect(model.settings.finalTime).toBe(50);

    const json = await bearer(token, 'PUT', `/api/projects/${id}/model`, { ...model, variables: {} });
    expect(json.statusCode).toBe(200);
    expect(Object.keys((await bearer(token, 'GET', `/api/projects/${id}/model`)).json().variables)).toHaveLength(0);

    const created = await bearer(token, 'POST', '/api/projects', { name: 'From mdl', mdl });
    expect(created.statusCode).toBe(200);
  });

  it('collaborators see API edits live, with a notice', async () => {
    await server.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = server.app.server.address() as AddressInfo;
    const id = await newProject('Live');
    const doc = new Y.Doc();
    const notices: { type: string; via?: string }[] = [];
    let synced = false;
    const ws = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}/collab`, delay: 100, minDelay: 100, maxDelay: 500 });
    const provider = new HocuspocusProvider({
      websocketProvider: ws,
      name: id,
      document: doc,
      token: async () => (await as(server.app, alice).post('/api/collab/token', { projectId: id })).json().token,
      onSynced: () => (synced = true),
      onStateless: ({ payload }) => notices.push(JSON.parse(payload)),
    });
    provider.attach();
    try {
      const until = async (cond: () => boolean) => {
        for (let i = 0; i < 250 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
        expect(cond()).toBe(true);
      };
      await until(() => synced);
      const res = await bearer(token, 'POST', `/api/projects/${id}/edit`, { ops: SIR });
      expect(res.statusCode).toBe(200);
      await until(() => Object.keys(yDocToModel(doc).variables).length === 4);
      await until(() => notices.some((n) => n.type === 'model-edited'));
      expect(notices.find((n) => n.type === 'model-edited')).toMatchObject({ via: 'api', by: { name: 'Alice' }, count: 4 });
    } finally {
      provider.destroy();
      ws.destroy();
    }
  });
});
