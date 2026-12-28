import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SysDynLabApp } from '../src/app';
import { as, createTestApp, proofHeaders, PUBLIC_URL, registerUser, sessionCookie } from './helpers';

let server: SysDynLabApp;
beforeAll(async () => {
  server = await createTestApp();
});
afterAll(async () => {
  await server?.close();
});

describe('auth', () => {
  it('reports config', async () => {
    const res = await server.app.inject({ method: 'GET', url: '/api/auth/config' });
    expect(res.json()).toEqual({ local: true, registration: true, oidc: [], ai: null });
  });

  it('registers, reads me, logs out and logs back in', async () => {
    const app = server.app;
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: '  Bob@Example.COM ', password: 'supersecret', name: 'Bob' },
    });
    expect(reg.statusCode).toBe(200);
    const cookie = reg.cookies.find((c) => c.name === 'sdl_session')!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe('Lax');
    // the page reads the session proof from a cookie it can see
    const proof = reg.cookies.find((c) => c.name === 'sdl_csrf')!;
    expect(proof.httpOnly).toBeFalsy();
    expect(proofHeaders(cookie.value)['x-sdl-csrf']).toBe(proof.value);
    const user = reg.json().user;
    expect(user).toMatchObject({ email: 'bob@example.com', name: 'Bob', hasPassword: true, providers: [] });
    expect(user.color).toMatch(/^#[0-9a-f]{6}$/);

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', cookies: { sdl_session: cookie.value } });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.id).toBe(user.id);

    const dup = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'bob@example.com', password: 'supersecret', name: 'Bob 2' },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe('email_taken');

    const out = await app.inject({ method: 'POST', url: '/api/auth/logout', cookies: { sdl_session: cookie.value }, headers: proofHeaders(cookie.value) });
    expect(out.json()).toEqual({ ok: true });
    const me2 = await app.inject({ method: 'GET', url: '/api/auth/me', cookies: { sdl_session: cookie.value } });
    expect(me2.statusCode).toBe(401);
    expect(me2.json().error.code).toBe('unauthorized');

    const bad = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'bob@example.com', password: 'wrong-password' },
    });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().error.code).toBe('invalid_credentials');

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'BOB@example.com', password: 'supersecret' },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json().user.id).toBe(user.id);
    sessionCookie(login);
  });

  it('ignores the session cookie without the page’s proof (e.g. requests from notebook code)', async () => {
    const app = server.app;
    const u = await registerUser(app, 'Proof');
    const proof = proofHeaders(u.cookie)['x-sdl-csrf'];
    const cookies = { sdl_session: u.cookie, sdl_csrf: proof };
    // what a Web Worker can do: the browser attaches the cookies, but it cannot read them
    const plain = await app.inject({ method: 'GET', url: '/api/projects', cookies });
    expect(plain.statusCode).toBe(401);
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', cookies });
    expect(me.statusCode).toBe(401);
    const create = await app.inject({ method: 'POST', url: '/api/projects', cookies, payload: { name: 'x' } });
    expect(create.statusCode).toBe(401);
    const wrong = await app.inject({ method: 'GET', url: '/api/projects', cookies, headers: { 'x-sdl-csrf': `${proof}x` } });
    expect(wrong.statusCode).toBe(401);
    expect((await as(app, u).get('/api/projects')).statusCode).toBe(200);
    // also the event stream needs it in the header: never in the URL (logs keep URLs)
    const events = await app.inject({ method: 'GET', url: `/api/events?csrf=${encodeURIComponent(proof)}`, cookies });
    expect(events.statusCode).toBe(401);
  });

  it('gives sessions from before the proof existed their proof cookie', async () => {
    const app = server.app;
    const u = await registerUser(app, 'Legacy');
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', cookies: { sdl_session: u.cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.cookies.find((c) => c.name === 'sdl_csrf')?.value).toBe(proofHeaders(u.cookie)['x-sdl-csrf']);
    // only that first request works without it
    expect((await app.inject({ method: 'GET', url: '/api/projects', cookies: { sdl_session: u.cookie } })).statusCode).toBe(401);
  });

  it('validates input', async () => {
    const res = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'not-an-email', password: 'short', name: '' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('validation_error');
  });

  it('updates profile and password', async () => {
    const u = await registerUser(server.app, 'Carol');
    const api = as(server.app, u);
    const p = await api.patch('/api/users/me', { name: 'Carol C', locale: 'ja', color: '#123456' });
    expect(p.statusCode).toBe(200);
    expect(p.json().user).toMatchObject({ name: 'Carol C', locale: 'ja', color: '#123456' });

    const wrong = await api.post('/api/users/me/password', { currentPassword: 'nope', newPassword: 'new password 1' });
    expect(wrong.statusCode).toBe(400);
    const ok = await api.post('/api/users/me/password', {
      currentPassword: 'correct horse battery',
      newPassword: 'new password 1',
    });
    expect(ok.json()).toEqual({ ok: true });
    const login = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: u.email, password: 'new password 1' },
    });
    expect(login.statusCode).toBe(200);
  });

  it('signs out the other sessions (only) when the password changes', async () => {
    const u = await registerUser(server.app, 'Dave');
    const login = await server.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: u.email, password: 'correct horse battery' } });
    const other = { ...u, cookie: sessionCookie(login) };
    const bystander = await registerUser(server.app, 'Erin');
    const ok = await as(server.app, u).post('/api/users/me/password', { currentPassword: 'correct horse battery', newPassword: 'new password 2' });
    expect(ok.statusCode).toBe(200);
    expect((await as(server.app, u).get('/api/auth/me')).statusCode).toBe(200);
    expect((await as(server.app, other).get('/api/auth/me')).statusCode).toBe(401);
    expect((await as(server.app, bystander).get('/api/auth/me')).statusCode).toBe(200);
  });

  it('rejects cross-origin state-changing requests', async () => {
    const res = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: 'https://evil.example' },
      payload: { email: 'x@example.com', password: 'whatever1' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('csrf_rejected');
    const ok = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: PUBLIC_URL },
      payload: { email: 'x@example.com', password: 'whatever1' },
    });
    expect(ok.statusCode).toBe(401);
  });

  it('rate limits login attempts', async () => {
    let last = 0;
    for (let i = 0; i < 12; i++) {
      const res = await server.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: 'ratelimit@example.com', password: 'whatever1' },
      });
      last = res.statusCode;
    }
    expect(last).toBe(429);
  });

  it('returns JSON 404 for unknown api routes', async () => {
    const res = await server.app.inject({ method: 'GET', url: '/api/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('not_found');
  });

  it('rejects unknown OIDC providers', async () => {
    const res = await server.app.inject({ method: 'GET', url: '/api/auth/oidc/unknown/login' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('oidc_provider_not_found');
  });
});

describe('auth configuration', () => {
  it('can disable registration', async () => {
    const s = await createTestApp({ AUTH_REGISTRATION: 'false' });
    try {
      expect((await s.app.inject({ method: 'GET', url: '/api/auth/config' })).json().registration).toBe(false);
      const res = await s.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { email: 'a@example.com', password: 'supersecret', name: 'A' },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('registration_disabled');
    } finally {
      await s.close();
    }
  });
});

describe('config', () => {
  it('reads OIDC providers from OIDC_<ID>_* variables', async () => {
    const { loadConfig } = await import('../src/config');
    const cfg = loadConfig(
      {
        OIDC_AUTHENTIK_ISSUER: 'http://localhost:9000/application/o/sysdynlab/',
        OIDC_AUTHENTIK_CLIENT_ID: 'sysdynlab',
        OIDC_AUTHENTIK_CLIENT_SECRET: 's3cret',
        OIDC_AUTHENTIK_INTERNAL_URL: 'http://authentik-server:9000',
        OIDC_AUTHENTIK_TRUST_EMAIL: 'true',
        OIDC_GOOGLE_ISSUER: '',
        OIDC_PROVIDERS: '[{"id":"google","name":"Google","issuer":"https://accounts.google.com","clientId":"x"}]',
      },
      () => {},
    );
    expect(cfg.oidcProviders).toEqual([
      { id: 'google', name: 'Google', issuer: 'https://accounts.google.com', clientId: 'x' },
      {
        id: 'authentik',
        name: 'Authentik',
        issuer: 'http://localhost:9000/application/o/sysdynlab/',
        clientId: 'sysdynlab',
        clientSecret: 's3cret',
        internalUrl: 'http://authentik-server:9000',
        trustEmail: true,
      },
    ]);
  });

  it('requires a session secret in production', async () => {
    const { loadConfig } = await import('../src/config');
    expect(() => loadConfig({ NODE_ENV: 'production' }, () => {})).toThrow(/SESSION_SECRET/);
    // the published example value is not a secret
    const example = /^SESSION_SECRET=(.+)$/m.exec(readFileSync(new URL('../../../deploy/.env.example', import.meta.url), 'utf8'))![1];
    expect(() => loadConfig({ NODE_ENV: 'production', SESSION_SECRET: example }, () => {})).toThrow(/example value/);
  });
});
