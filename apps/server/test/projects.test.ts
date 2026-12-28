import { createEmptyModel } from '@sysdynlab/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SysDynLabApp } from '../src/app';
import { verifyToken } from '../src/lib/crypto';
import { as, createTestApp, registerUser, type TestUser } from './helpers';

let server: SysDynLabApp;
let alice: TestUser;
let bob: TestUser;
let carol: TestUser;

beforeAll(async () => {
  server = await createTestApp();
  alice = await registerUser(server.app, 'Alice');
  bob = await registerUser(server.app, 'Bob');
  carol = await registerUser(server.app, 'Carol');
});
afterAll(async () => {
  await server?.close();
});

function sampleModel() {
  const m = createEmptyModel('Main');
  m.variables.pop = { id: 'pop', name: 'Population', kind: 'stock', equation: 'births', initial: '100' };
  m.variables.births = { id: 'births', name: 'births', kind: 'flow', equation: 'Population * 0.1' };
  return m;
}

async function createProject(user: TestUser, name = 'Model', model?: unknown) {
  const res = await as(server.app, user).post('/api/projects', { name, ...(model ? { model } : {}) });
  expect(res.statusCode).toBe(200);
  return res.json().project as { id: string; name: string; role: string };
}

describe('projects', () => {
  it('requires authentication', async () => {
    const res = await as(server.app, null).get('/api/projects');
    expect(res.statusCode).toBe(401);
  });

  it('creates, lists, reads, updates and deletes', async () => {
    const api = as(server.app, alice);
    const p = await createProject(alice, 'Bathtub');
    expect(p).toMatchObject({ name: 'Bathtub', role: 'owner', description: '', memberCount: 1 });
    expect((p as unknown as { owner: { id: string } }).owner.id).toBe(alice.id);

    const list = await api.get('/api/projects');
    expect(list.json().projects.map((x: { id: string }) => x.id)).toContain(p.id);

    const model = await api.get(`/api/projects/${p.id}/model`);
    expect(model.statusCode).toBe(200);
    expect(Object.keys(model.json().views)).toHaveLength(1);
    expect(model.json().settings.timeStep).toBe(1);

    const patched = await api.patch(`/api/projects/${p.id}`, { name: 'Bathtub 2', description: 'desc' });
    expect(patched.json().project).toMatchObject({ name: 'Bathtub 2', description: 'desc' });

    const bad = await api.patch(`/api/projects/${p.id}`, { name: '' });
    expect(bad.statusCode).toBe(400);

    const del = await api.del(`/api/projects/${p.id}`);
    expect(del.json()).toEqual({ ok: true });
    expect((await api.get(`/api/projects/${p.id}`)).statusCode).toBe(404);
  });

  it('stores a provided model', async () => {
    const p = await createProject(alice, 'With model', sampleModel());
    const model = (await as(server.app, alice).get(`/api/projects/${p.id}/model`)).json();
    expect(model.variables.pop).toMatchObject({ name: 'Population', kind: 'stock', initial: '100' });
  });

  it('rejects malformed models', async () => {
    const res = await as(server.app, alice).post('/api/projects', { name: 'x', model: { variables: 'nope' } });
    expect(res.statusCode).toBe(400);
  });

  it('hides projects from non-members and enforces roles', async () => {
    const p = await createProject(alice, 'Private');
    const bobApi = as(server.app, bob);
    expect((await bobApi.get(`/api/projects/${p.id}`)).statusCode).toBe(404);
    expect((await bobApi.get(`/api/projects/${p.id}/model`)).statusCode).toBe(404);
    expect((await bobApi.patch(`/api/projects/${p.id}`, { name: 'hacked' })).statusCode).toBe(404);
    expect((await bobApi.get(`/api/projects/not-a-uuid`)).statusCode).toBe(404);

    // add bob as viewer
    const add = await as(server.app, alice).post(`/api/projects/${p.id}/members`, { email: bob.email, role: 'viewer' });
    expect(add.statusCode).toBe(200);
    expect(add.json().member).toMatchObject({ userId: bob.id, role: 'viewer', name: 'Bob' });

    expect((await bobApi.get(`/api/projects/${p.id}`)).json().project.role).toBe('viewer');
    expect((await bobApi.get(`/api/projects/${p.id}/model`)).statusCode).toBe(200);
    const patch = await bobApi.patch(`/api/projects/${p.id}`, { name: 'hacked' });
    expect(patch.statusCode).toBe(403);
    expect(patch.json().error.code).toBe('forbidden');
    expect((await bobApi.del(`/api/projects/${p.id}`)).statusCode).toBe(403);
    expect((await bobApi.post(`/api/projects/${p.id}/snapshots`, { label: 'x' })).statusCode).toBe(403);
    expect((await bobApi.post(`/api/projects/${p.id}/members`, { email: carol.email, role: 'viewer' })).statusCode).toBe(
      403,
    );

    // viewers can duplicate into their own project
    const dup = await bobApi.post(`/api/projects/${p.id}/duplicate`, {});
    expect(dup.statusCode).toBe(200);
    expect(dup.json().project).toMatchObject({ name: 'Private (copy)', role: 'owner' });

    // promote to editor
    const promote = await as(server.app, alice).patch(`/api/projects/${p.id}/members/${bob.id}`, { role: 'editor' });
    expect(promote.json().member.role).toBe('editor');
    expect((await bobApi.patch(`/api/projects/${p.id}`, { name: 'Edited by Bob' })).statusCode).toBe(200);
    // editors cannot delete
    expect((await bobApi.del(`/api/projects/${p.id}`)).statusCode).toBe(403);
  });
});

describe('members & invites', () => {
  it('manages members', async () => {
    const p = await createProject(alice, 'Team');
    const api = as(server.app, alice);
    expect((await api.post(`/api/projects/${p.id}/members`, { email: 'nobody@example.com', role: 'editor' })).json().error.code).toBe(
      'user_not_found',
    );
    await api.post(`/api/projects/${p.id}/members`, { email: bob.email.toUpperCase(), role: 'editor' });
    const again = await api.post(`/api/projects/${p.id}/members`, { email: bob.email, role: 'viewer' });
    expect(again.statusCode).toBe(409);

    const members = (await api.get(`/api/projects/${p.id}/members`)).json().members;
    expect(members.map((m: { role: string }) => m.role)).toEqual(['owner', 'editor']);
    expect((await api.get(`/api/projects/${p.id}`)).json().project.memberCount).toBe(2);

    expect((await api.patch(`/api/projects/${p.id}/members/${alice.id}`, { role: 'viewer' })).statusCode).toBe(400);
    expect((await api.del(`/api/projects/${p.id}/members/${alice.id}`)).json().error.code).toBe('owner_cannot_leave');

    // bob leaves
    expect((await as(server.app, bob).del(`/api/projects/${p.id}/members/${bob.id}`)).json()).toEqual({ ok: true });
    expect((await as(server.app, bob).get(`/api/projects/${p.id}`)).statusCode).toBe(404);
  });

  it('transfers ownership', async () => {
    const p = await createProject(alice, 'Transfer');
    const api = as(server.app, alice);
    await api.post(`/api/projects/${p.id}/members`, { email: carol.email, role: 'viewer' });
    const t = await api.patch(`/api/projects/${p.id}/members/${carol.id}`, { role: 'owner' });
    expect(t.json().member.role).toBe('owner');
    const proj = (await as(server.app, carol).get(`/api/projects/${p.id}`)).json().project;
    expect(proj.role).toBe('owner');
    expect(proj.owner.id).toBe(carol.id);
    expect((await api.get(`/api/projects/${p.id}`)).json().project.role).toBe('editor');
    expect((await api.del(`/api/projects/${p.id}`)).statusCode).toBe(403);
  });

  it('creates and accepts invite links', async () => {
    const p = await createProject(alice, 'Invite');
    const api = as(server.app, alice);
    const inv = await api.post(`/api/projects/${p.id}/invites`, { role: 'editor' });
    expect(inv.statusCode).toBe(200);
    const { token, role, expiresAt } = inv.json().invite;
    expect(role).toBe('editor');
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect((await api.get(`/api/projects/${p.id}/invites`)).json().invites).toHaveLength(1);
    expect((await as(server.app, bob).get(`/api/projects/${p.id}/invites`)).statusCode).toBe(404);

    const preview = await as(server.app, carol).get(`/api/invites/${token}`);
    expect(preview.json().invite).toMatchObject({ projectId: p.id, projectName: 'Invite', role: 'editor', invitedBy: 'Alice' });

    const acc = await as(server.app, carol).post(`/api/invites/${token}/accept`);
    expect(acc.statusCode).toBe(200);
    expect(acc.json().project).toMatchObject({ id: p.id, role: 'editor' });

    // accepting again never downgrades, and owners stay owners
    expect((await as(server.app, alice).post(`/api/invites/${token}/accept`)).json().project.role).toBe('owner');

    expect((await api.del(`/api/projects/${p.id}/invites/${token}`)).json()).toEqual({ ok: true });
    const gone = await as(server.app, bob).post(`/api/invites/${token}/accept`);
    expect(gone.statusCode).toBe(404);
    expect(gone.json().error.code).toBe('invite_invalid');
    expect((await as(server.app, null).post(`/api/invites/${token}/accept`)).statusCode).toBe(401);
  });
});

describe('snapshots', () => {
  it('creates, lists, reads, restores and deletes', async () => {
    const p = await createProject(alice, 'Snap', sampleModel());
    const api = as(server.app, alice);
    const s = await api.post(`/api/projects/${p.id}/snapshots`, { label: 'v1' });
    expect(s.statusCode).toBe(200);
    const snap = s.json().snapshot;
    expect(snap).toMatchObject({ label: 'v1', createdBy: { id: alice.id, name: 'Alice' } });

    const m = (await api.get(`/api/projects/${p.id}/snapshots/${snap.id}/model`)).json();
    expect(m.variables.pop.name).toBe('Population');

    // change the live model through the collab layer, then restore
    const { ctx } = server;
    const { patchEntity } = await import('@sysdynlab/model');
    await ctx.collab.mutate(p.id, (doc) => {
      patchEntity(doc, 'variables', 'pop', { initial: '999' });
    });
    expect((await api.get(`/api/projects/${p.id}/model`)).json().variables.pop.initial).toBe('999');

    const r = await api.post(`/api/projects/${p.id}/snapshots/${snap.id}/restore`);
    expect(r.json()).toEqual({ ok: true });
    expect((await api.get(`/api/projects/${p.id}/model`)).json().variables.pop.initial).toBe('100');

    const list = (await api.get(`/api/projects/${p.id}/snapshots`)).json().snapshots;
    expect(list).toHaveLength(2);
    expect(list[0].label).toBe('Before restore: v1');
    // the backup contains the pre-restore state
    const backup = (await api.get(`/api/projects/${p.id}/snapshots/${list[0].id}/model`)).json();
    expect(backup.variables.pop.initial).toBe('999');

    expect((await api.del(`/api/projects/${p.id}/snapshots/${snap.id}`)).json()).toEqual({ ok: true });
    expect((await api.del(`/api/projects/${p.id}/snapshots/${snap.id}`)).statusCode).toBe(404);
  });
});

describe('export & collab token', () => {
  it('exports JSON with a download filename', async () => {
    const p = await createProject(alice, '人口モデル', sampleModel());
    const res = await as(server.app, alice).get(`/api/projects/${p.id}/export?format=json`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toContain("filename*=UTF-8''%E4%BA%BA%E5%8F%A3");
    expect(JSON.parse(res.body).variables.pop.name).toBe('Population');
    expect((await as(server.app, alice).get(`/api/projects/${p.id}/export?format=xls`)).statusCode).toBe(400);
  });

  it('exports MDL or reports not implemented', async () => {
    const p = await createProject(alice, 'mdl', sampleModel());
    const res = await as(server.app, alice).get(`/api/projects/${p.id}/export?format=mdl`);
    expect([200, 501]).toContain(res.statusCode);
    if (res.statusCode === 200) expect(res.body.length).toBeGreaterThan(0);
  });

  it('simulates or reports not implemented', async () => {
    const p = await createProject(alice, 'sim', sampleModel());
    const res = await as(server.app, alice).post(`/api/projects/${p.id}/simulate`, { settings: { finalTime: 10 } });
    expect([200, 422, 501]).toContain(res.statusCode);
    if (res.statusCode === 200) {
      const body = res.json();
      expect(body.time.length).toBeGreaterThan(1);
      expect(typeof body.series).toBe('object');
    }
  });

  it('issues collab tokens to members only', async () => {
    const p = await createProject(alice, 'collab');
    const res = await as(server.app, alice).post('/api/collab/token', { projectId: p.id });
    expect(res.statusCode).toBe(200);
    const { token, role } = res.json();
    expect(role).toBe('owner');
    const payload = verifyToken<{ p: string; u: string; r: string; exp: number }>(
      server.ctx.config.sessionSecret,
      'collab',
      token,
    );
    expect(payload).toMatchObject({ p: p.id, u: alice.id, r: 'owner' });
    expect((await as(server.app, bob).post('/api/collab/token', { projectId: p.id })).statusCode).toBe(404);
  });
});
