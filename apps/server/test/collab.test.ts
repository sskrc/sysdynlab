import type { AddressInfo } from 'node:net';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { createEmptyModel, getCollection, putEntity, yDocToModel } from '@webvensim/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { WebVensimApp } from '../src/app';
import { as, createTestApp, registerUser, type TestUser } from './helpers';

let server: WebVensimApp;
let url: string;
let alice: TestUser;
let bob: TestUser;
const providers: HocuspocusProvider[] = [];

beforeAll(async () => {
  server = await createTestApp();
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = server.app.server.address() as AddressInfo;
  url = `ws://127.0.0.1:${port}/collab`;
  alice = await registerUser(server.app, 'Alice');
  bob = await registerUser(server.app, 'Bob');
});

afterAll(async () => {
  for (const p of providers) p.destroy();
  await server?.close();
});

async function waitFor(cond: () => boolean, timeout = 5000, what = 'condition') {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

function connect(user: TestUser, projectId: string, tokenOverride?: string) {
  const doc = new Y.Doc();
  const state = { synced: false, failed: null as string | null, scope: undefined as string | undefined, notices: [] as unknown[] };
  const websocketProvider = new HocuspocusProviderWebsocket({ url, delay: 100, minDelay: 100, maxDelay: 500 });
  const provider = new HocuspocusProvider({
    websocketProvider,
    name: projectId,
    document: doc,
    token: async () => {
      if (tokenOverride) return tokenOverride;
      const res = await as(server.app, user).post('/api/collab/token', { projectId });
      if (res.statusCode !== 200) throw new Error(`token request failed: ${res.statusCode}`);
      return res.json().token as string;
    },
    onSynced: () => {
      state.synced = true;
    },
    onAuthenticated: ({ scope }) => {
      state.scope = scope;
    },
    onAuthenticationFailed: ({ reason }) => {
      state.failed = reason;
    },
    onStateless: ({ payload }) => {
      state.notices.push(JSON.parse(payload));
    },
  });
  provider.attach();
  providers.push(provider);
  const close = () => {
    provider.destroy();
    websocketProvider.destroy();
  };
  return { doc, provider, state, websocketProvider, close };
}

async function newProject(name: string) {
  const model = createEmptyModel();
  model.variables.a = { id: 'a', name: 'Stock A', kind: 'stock', equation: '', initial: '10' };
  const res = await as(server.app, alice).post('/api/projects', { name, model });
  return res.json().project.id as string;
}

describe('collaboration websocket', () => {
  it('tells the connected editors when the project is renamed or its members change', async () => {
    const projectId = await newProject('Before');
    await as(server.app, alice).post(`/api/projects/${projectId}/members`, { email: bob.email, role: 'viewer' });
    const B = connect(bob, projectId);
    await waitFor(() => B.state.synced, 5000, 'sync');

    await as(server.app, alice).patch(`/api/projects/${projectId}`, { name: 'After' });
    await waitFor(() => B.state.notices.length > 0, 5000, 'rename notice');
    expect(B.state.notices[0]).toEqual({ type: 'project-updated', reason: 'meta' });

    const carol = await registerUser(server.app, 'Carol');
    await as(server.app, alice).post(`/api/projects/${projectId}/members`, { email: carol.email, role: 'viewer' });
    await waitFor(() => B.state.notices.length > 1, 5000, 'members notice');
    expect(B.state.notices[1]).toEqual({ type: 'project-updated', reason: 'members' });
    B.close();
  });

  it('syncs edits between clients, enforces read-only viewers and persists', async () => {
    const projectId = await newProject('Live');
    await as(server.app, alice).post(`/api/projects/${projectId}/members`, { email: bob.email, role: 'viewer' });

    const A = connect(alice, projectId);
    const B = connect(bob, projectId);
    await waitFor(() => A.state.synced && B.state.synced, 5000, 'initial sync');
    expect(A.state.scope).toBe('read-write');
    expect(B.state.scope).toBe('readonly');

    // initial content comes from the database
    expect(yDocToModel(A.doc).variables.a?.name).toBe('Stock A');
    expect(yDocToModel(B.doc).variables.a?.name).toBe('Stock A');

    // A edits -> B receives
    A.doc.transact(() => putEntity(A.doc, 'variables', { id: 'b', name: 'Flow B', kind: 'flow', equation: '1' }));
    await waitFor(() => !!getCollection(B.doc, 'variables').get('b'), 5000, 'update to reach viewer');

    // B (viewer) edits locally -> server rejects, A never sees it
    B.doc.transact(() => putEntity(B.doc, 'variables', { id: 'evil', name: 'Evil', kind: 'aux', equation: '0' }));
    await new Promise((r) => setTimeout(r, 300));
    expect(getCollection(A.doc, 'variables').get('evil')).toBeUndefined();
    expect(server.ctx.collab.liveDocument(projectId)?.getMap('variables').get('evil')).toBeUndefined();

    // REST reads the live document
    const live = (await as(server.app, alice).get(`/api/projects/${projectId}/model`)).json();
    expect(live.variables.b?.name).toBe('Flow B');

    // disconnecting everybody persists and unloads the document
    A.close();
    B.close();
    await waitFor(() => !server.ctx.collab.liveDocument(projectId), 5000, 'document unload');
    const stored = await server.ctx.collab.readState(projectId);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, stored!);
    expect(yDocToModel(doc).variables.b?.name).toBe('Flow B');
    expect(yDocToModel(doc).variables.evil).toBeUndefined();
  });

  it('rejects invalid tokens and non-members', async () => {
    const projectId = await newProject('Locked');
    const bad = connect(alice, projectId, 'forged.token');
    await waitFor(() => bad.state.failed !== null, 5000, 'auth failure');
    expect(bad.state.synced).toBe(false);

    // a valid token for another project does not open this one
    const other = await newProject('Other');
    const tok = (await as(server.app, alice).post('/api/collab/token', { projectId: other })).json().token;
    const wrong = connect(alice, projectId, tok);
    await waitFor(() => wrong.state.failed !== null, 5000, 'auth failure for wrong project');
    bad.close();
    wrong.close();
  });

  it('pushes snapshot restores to connected clients', async () => {
    const projectId = await newProject('Restore');
    const api = as(server.app, alice);
    const snap = (await api.post(`/api/projects/${projectId}/snapshots`, { label: 'base' })).json().snapshot;

    const A = connect(alice, projectId);
    await waitFor(() => A.state.synced, 5000, 'sync');
    A.doc.transact(() => putEntity(A.doc, 'variables', { id: 'tmp', name: 'Temp', kind: 'aux', equation: '5' }));
    await waitFor(() => !!server.ctx.collab.liveDocument(projectId)?.getMap('variables').get('tmp'), 5000, 'server update');

    expect((await api.post(`/api/projects/${projectId}/snapshots/${snap.id}/restore`)).json()).toEqual({ ok: true });
    await waitFor(() => !getCollection(A.doc, 'variables').get('tmp'), 5000, 'restore to reach client');
    expect(yDocToModel(A.doc).variables.a?.name).toBe('Stock A');
    A.close();
  });

  it('disconnects members whose access was revoked', async () => {
    const projectId = await newProject('Revoke');
    const api = as(server.app, alice);
    await api.post(`/api/projects/${projectId}/members`, { email: bob.email, role: 'editor' });
    const B = connect(bob, projectId);
    await waitFor(() => B.state.synced, 5000, 'sync');
    expect(B.state.scope).toBe('read-write');

    await api.patch(`/api/projects/${projectId}/members/${bob.id}`, { role: 'viewer' });
    // The client reconnects with a fresh token and comes back read-only.
    await waitFor(() => B.state.scope === 'readonly', 5000, 'downgrade to read-only');

    await api.del(`/api/projects/${projectId}/members/${bob.id}`);
    await waitFor(
      () => (server.ctx.collab.liveDocument(projectId)?.getConnections() ?? []).every((c) => c.context?.user?.id !== bob.id),
      5000,
      'removal',
    );
    B.close();
  });
});
