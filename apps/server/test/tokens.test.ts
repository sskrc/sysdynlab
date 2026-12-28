import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SysDynLabApp } from '../src/app';
import { as, createTestApp, registerUser, type TestUser } from './helpers';

describe('personal API tokens', () => {
  let server: SysDynLabApp;
  let alice: TestUser;

  beforeAll(async () => {
    server = await createTestApp();
    alice = await registerUser(server.app, 'Alice');
  });
  afterAll(async () => {
    await server.close();
  });

  const bearer = (token: string, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
    server.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

  it('creates a token that authenticates API requests', async () => {
    const res = await as(server.app, alice).post('/api/users/me/tokens', { name: 'script' });
    expect(res.statusCode).toBe(200);
    const { token, info } = res.json();
    expect(token).toMatch(/^sdlt_/);
    expect(info.prefix).toBe(token.slice(0, 'sdlt_'.length + 6));

    const me = await bearer(token, 'GET', '/api/auth/me');
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe(alice.email);

    const created = await bearer(token, 'POST', '/api/projects', { name: 'From a script' });
    expect(created.statusCode).toBe(200);
    const list = await bearer(token, 'GET', '/api/projects');
    expect(list.json().projects.map((p: { name: string }) => p.name)).toContain('From a script');

    // the list shows the token without its secret, with last use recorded
    const tokens = (await as(server.app, alice).get('/api/users/me/tokens')).json().tokens;
    expect(tokens).toHaveLength(1);
    expect(JSON.stringify(tokens)).not.toContain(token);
    expect(tokens[0].lastUsedAt).not.toBeNull();
  });

  it('a token cannot create or list tokens', async () => {
    const { token } = (await as(server.app, alice).post('/api/users/me/tokens', { name: 'limited' })).json();
    expect((await bearer(token, 'POST', '/api/users/me/tokens', { name: 'nested' })).statusCode).toBe(403);
    expect((await bearer(token, 'GET', '/api/users/me/tokens')).statusCode).toBe(403);
  });

  it('revoked and invalid tokens are rejected', async () => {
    const { token, info } = (await as(server.app, alice).post('/api/users/me/tokens', { name: 'temp' })).json();
    expect((await as(server.app, alice).del(`/api/users/me/tokens/${info.id}`)).statusCode).toBe(200);
    const res = await bearer(token, 'GET', '/api/projects');
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('invalid_token');
    expect((await bearer('sdlt_nope', 'GET', '/api/projects')).statusCode).toBe(401);
  });

  it('users cannot delete tokens of other users', async () => {
    const bob = await registerUser(server.app, 'Bob');
    const { info } = (await as(server.app, alice).post('/api/users/me/tokens', { name: 'mine' })).json();
    expect((await as(server.app, bob).del(`/api/users/me/tokens/${info.id}`)).statusCode).toBe(404);
  });
});
