import type { AddressInfo } from 'node:net';
import { getSettingsMap } from '@webvensim/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WebVensimApp } from '../src/app';
import type { UserEvent } from '../src/events/hub';
import { as, createTestApp, proofHeaders, registerUser, type TestUser } from './helpers';

let server: WebVensimApp;
let base: string;
let alice: TestUser;
let bob: TestUser;
const streams: { close(): void }[] = [];

beforeAll(async () => {
  server = await createTestApp();
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(server.app.server.address() as AddressInfo).port}`;
  alice = await registerUser(server.app, 'Alice');
  bob = await registerUser(server.app, 'Bob');
});

afterAll(async () => {
  for (const s of streams) s.close();
  await server?.close();
});

/** Opens the user's event stream and collects the parsed events. */
async function openEvents(user: TestUser) {
  const ac = new AbortController();
  // like EventSource: the proof comes as a query parameter
  const csrf = proofHeaders(user.cookie)['x-wv-csrf'];
  const res = await fetch(`${base}/api/events?csrf=${encodeURIComponent(csrf)}`, { headers: { cookie: `wv_session=${user.cookie}` }, signal: ac.signal });
  const events: UserEvent[] = [];
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  void (async () => {
    let buf = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += decoder.decode(value, { stream: true });
        for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
          const data = buf
            .slice(0, i)
            .split('\n')
            .find((l) => l.startsWith('data: '));
          buf = buf.slice(i + 2);
          if (data) events.push(JSON.parse(data.slice(6)) as UserEvent);
        }
      }
    } catch {
      /* aborted */
    }
  })();
  const stream = { res, events, close: () => ac.abort() };
  streams.push(stream);
  return stream;
}

async function waitForEvent(events: UserEvent[], match: (e: UserEvent) => boolean, what: string) {
  const start = Date.now();
  for (;;) {
    const e = events.find(match);
    if (e) return e;
    if (Date.now() - start > 5000) throw new Error(`timed out waiting for ${what}; got ${JSON.stringify(events)}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function createProject(user: TestUser, name: string): Promise<string> {
  const res = await as(server.app, user).post('/api/projects', { name });
  expect(res.statusCode).toBe(200);
  return res.json().project.id as string;
}

describe('user event stream (SSE)', () => {
  it('requires a signed-in user', async () => {
    const res = await fetch(`${base}/api/events`);
    expect(res.status).toBe(401);
  });

  it('is an event stream', async () => {
    const s = await openEvents(alice);
    expect(s.res.status).toBe(200);
    expect(s.res.headers.get('content-type')).toContain('text/event-stream');
    expect(s.res.headers.get('cache-control')).toContain('no-cache');
  });

  it('tells a user when a project is shared with them, changed, and unshared', async () => {
    const bobs = await openEvents(bob);
    const alices = await openEvents(alice);
    const id = await createProject(alice, 'Shared model');
    // the creator's other tabs learn about the new project too
    await waitForEvent(alices.events, (e) => e.type === 'project-added' && e.projectId === id, 'own project');

    const add = await as(server.app, alice).post(`/api/projects/${id}/members`, { email: bob.email, role: 'editor' });
    expect(add.statusCode).toBe(200);
    const added = await waitForEvent(bobs.events, (e) => e.type === 'project-added' && e.projectId === id, 'shared');
    expect(added).toMatchObject({ projectName: 'Shared model', by: { id: alice.id, name: 'Alice' } });
    // the owner's list shows the new member count
    await waitForEvent(alices.events, (e) => e.type === 'project-updated' && e.projectId === id && e.reason === 'members', 'member count');

    await as(server.app, alice).patch(`/api/projects/${id}`, { name: 'Renamed model' });
    await waitForEvent(bobs.events, (e) => e.type === 'project-updated' && e.projectId === id && e.reason === 'meta', 'rename');

    // edits to the model (here through the server, like restoring a version) update "last changed"
    await server.ctx.collab.mutate(id, (doc) => getSettingsMap(doc).set('finalTime', 42));
    await waitForEvent(bobs.events, (e) => e.type === 'project-updated' && e.projectId === id && e.reason === 'content', 'content');

    await as(server.app, alice).del(`/api/projects/${id}/members/${bob.id}`);
    const removed = await waitForEvent(bobs.events, (e) => e.type === 'project-removed' && e.projectId === id, 'unshared');
    expect(removed).toMatchObject({ projectName: 'Renamed model', by: { id: alice.id }, deleted: false });
  });

  it('tells members when a project is deleted, and nobody else', async () => {
    const carol = await registerUser(server.app, 'Carol');
    const bobs = await openEvents(bob);
    const carols = await openEvents(carol);
    const id = await createProject(alice, 'Doomed');
    await as(server.app, alice).post(`/api/projects/${id}/members`, { email: bob.email, role: 'viewer' });
    await waitForEvent(bobs.events, (e) => e.type === 'project-added' && e.projectId === id, 'shared');

    await as(server.app, alice).del(`/api/projects/${id}`);
    const removed = await waitForEvent(bobs.events, (e) => e.type === 'project-removed' && e.projectId === id, 'deleted');
    expect(removed).toMatchObject({ projectName: 'Doomed', deleted: true });
    expect(carols.events.filter((e) => e.projectId === id)).toEqual([]);
  });

  it('tells a user who accepts an invitation in another tab', async () => {
    const bobs = await openEvents(bob);
    const id = await createProject(alice, 'Invited');
    const invite = (await as(server.app, alice).post(`/api/projects/${id}/invites`, { role: 'viewer' })).json().invite;
    await as(server.app, bob).post(`/api/invites/${invite.token}/accept`);
    const added = await waitForEvent(bobs.events, (e) => e.type === 'project-added' && e.projectId === id, 'accepted');
    expect(added).toMatchObject({ projectName: 'Invited', by: null });
  });
});
