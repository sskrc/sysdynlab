import { createHash, createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SysDynLabApp } from '../src/app';
import { as, createTestApp, PUBLIC_URL, registerUser } from './helpers';

/**
 * Minimal OpenID Provider for testing the authorization-code + PKCE flow.
 * The issuer is announced as http://localhost:<port> but SysDynLab reaches it
 * through internalUrl http://127.0.0.1:<port>, exercising the Host rewriting.
 */
function startMockIdp() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, { nonce: string; challenge: string; claims: Record<string, unknown> }>();
  const hosts: string[] = [];
  let issuer = '';
  /** claims to return for the next authorization */
  let nextClaims: Record<string, unknown> = {};

  const b64 = (v: object | Buffer) => (Buffer.isBuffer(v) ? v : Buffer.from(JSON.stringify(v))).toString('base64url');
  const signJwt = (payload: object) => {
    const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'k1' });
    const body = b64(payload);
    const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(privateKey);
    return `${head}.${body}.${sig.toString('base64url')}`;
  };

  const server = http.createServer((req, res) => {
    hosts.push(req.headers.host ?? '');
    const url = new URL(req.url ?? '/', issuer);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        userinfo_endpoint: `${issuer}/userinfo`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
      });
    }
    if (url.pathname === '/jwks') return json(200, { keys: [jwk] });
    if (url.pathname === '/token' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const form = new URLSearchParams(raw);
        const entry = codes.get(form.get('code') ?? '');
        const verifier = form.get('code_verifier') ?? '';
        if (!entry || form.get('client_secret') !== 'secret') return json(400, { error: 'invalid_grant' });
        if (createHash('sha256').update(verifier).digest('base64url') !== entry.challenge) {
          return json(400, { error: 'invalid_grant', error_description: 'pkce' });
        }
        codes.delete(form.get('code')!);
        const now = Math.floor(Date.now() / 1000);
        const idToken = signJwt({ iss: issuer, aud: 'sysdynlab', iat: now, exp: now + 300, nonce: entry.nonce, ...entry.claims });
        json(200, { access_token: 'at-' + randomUUID(), token_type: 'Bearer', expires_in: 300, id_token: idToken });
      });
      return;
    }
    json(404, { error: 'not_found' });
  });

  return new Promise<{
    port: number;
    hosts: string[];
    close: () => void;
    authorize: (authUrl: string, claims: Record<string, unknown>) => { code: string; state: string };
    setClaims: (c: Record<string, unknown>) => void;
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      issuer = `http://localhost:${port}`;
      resolve({
        port,
        hosts,
        close: () => server.close(),
        setClaims: (c) => (nextClaims = c),
        /** Simulates the user approving the login at the IdP. */
        authorize(authUrl, claims) {
          const u = new URL(authUrl);
          const code = randomUUID();
          codes.set(code, {
            nonce: u.searchParams.get('nonce')!,
            challenge: u.searchParams.get('code_challenge')!,
            claims: { ...nextClaims, ...claims },
          });
          return { code, state: u.searchParams.get('state')! };
        },
      });
    });
  });
}

let idp: Awaited<ReturnType<typeof startMockIdp>>;
let server: SysDynLabApp;

beforeAll(async () => {
  idp = await startMockIdp();
  server = await createTestApp({
    OIDC_PROVIDERS: JSON.stringify([
      {
        id: 'mock',
        name: 'Mock IdP',
        issuer: `http://localhost:${idp.port}`,
        internalUrl: `http://127.0.0.1:${idp.port}`,
        clientId: 'sysdynlab',
        clientSecret: 'secret',
      },
    ]),
  });
});

afterAll(async () => {
  await server?.close();
  idp?.close();
});

async function oidcLogin(claims: Record<string, unknown>, returnTo = '/projects/abc', existingCookie?: string) {
  const app = server.app;
  const start = await app.inject({
    method: 'GET',
    url: `/api/auth/oidc/mock/login?returnTo=${encodeURIComponent(returnTo)}`,
    cookies: existingCookie ? { sdl_session: existingCookie } : {},
  });
  expect(start.statusCode).toBe(302);
  const location = start.headers.location as string;
  expect(location.startsWith(`http://localhost:${idp.port}/authorize?`)).toBe(true);
  const authUrl = new URL(location);
  expect(authUrl.searchParams.get('redirect_uri')).toBe(`${PUBLIC_URL}/api/auth/oidc/mock/callback`);
  expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
  const stateCookie = start.cookies.find((c) => c.name === 'sdl_oidc')!;
  expect(stateCookie.httpOnly).toBe(true);

  const { code, state } = idp.authorize(location, claims);
  const cb = await app.inject({
    method: 'GET',
    url: `/api/auth/oidc/mock/callback?code=${code}&state=${state}`,
    cookies: { sdl_oidc: stateCookie.value, ...(existingCookie ? { sdl_session: existingCookie } : {}) },
  });
  return cb;
}

describe('OIDC login', () => {
  it('lists the provider', async () => {
    const cfg = (await server.app.inject({ method: 'GET', url: '/api/auth/config' })).json();
    expect(cfg.oidc).toEqual([{ id: 'mock', name: 'Mock IdP' }]);
  });

  it('creates a user on first login and logs in again', async () => {
    const claims = { sub: 'user-1', email: 'Oidc.User@Example.com', email_verified: true, name: 'OIDC User' };
    const cb = await oidcLogin(claims);
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe(`${PUBLIC_URL}/projects/abc`);
    const session = cb.cookies.find((c) => c.name === 'sdl_session')!;
    const me = (await server.app.inject({ method: 'GET', url: '/api/auth/me', cookies: { sdl_session: session.value } })).json();
    expect(me.user).toMatchObject({ email: 'oidc.user@example.com', name: 'OIDC User', providers: ['mock'], hasPassword: false });

    // requests to the IdP went to 127.0.0.1 with the public Host header
    expect(idp.hosts.every((h) => h === `localhost:${idp.port}`)).toBe(true);

    const again = await oidcLogin(claims, '/');
    const session2 = again.cookies.find((c) => c.name === 'sdl_session')!;
    const me2 = (await server.app.inject({ method: 'GET', url: '/api/auth/me', cookies: { sdl_session: session2.value } })).json();
    expect(me2.user.id).toBe(me.user.id);
    expect(again.headers.location).toBe(`${PUBLIC_URL}/`);
  });

  it('uses the https profile picture as avatar and updates it on later logins', async () => {
    const meAfter = async (claims: Record<string, unknown>) => {
      const cb = await oidcLogin(claims, '/');
      const session = cb.cookies.find((c) => c.name === 'sdl_session')!;
      return (await server.app.inject({ method: 'GET', url: '/api/auth/me', cookies: { sdl_session: session.value } })).json().user;
    };
    const base = { sub: 'pic-1', email: 'pic@example.com', email_verified: true, name: 'Pic' };
    expect((await meAfter({ ...base, picture: 'https://img.example.com/a.png' })).avatarUrl).toBe('https://img.example.com/a.png');
    expect((await meAfter({ ...base, picture: 'https://img.example.com/b.png' })).avatarUrl).toBe('https://img.example.com/b.png');
    // kept when the provider sends none or a non-https URL
    expect((await meAfter(base)).avatarUrl).toBe('https://img.example.com/b.png');
    expect((await meAfter({ ...base, picture: 'http://img.example.com/c.png' })).avatarUrl).toBe('https://img.example.com/b.png');
  });

  it('links to an existing account with the same verified email', async () => {
    const local = await registerUser(server.app, 'Linked');
    const cb = await oidcLogin({ sub: 'user-2', email: local.email, email_verified: true, name: 'Whatever' });
    const session = cb.cookies.find((c) => c.name === 'sdl_session')!;
    const me = (await as(server.app, { ...local, cookie: session.value }).get('/api/auth/me')).json();
    expect(me.user.id).toBe(local.id);
    expect(me.user.providers).toEqual(['mock']);
    expect(me.user.hasPassword).toBe(true);
  });

  it('refuses to link unverified emails', async () => {
    const local = await registerUser(server.app, 'Victim');
    const cb = await oidcLogin({ sub: 'attacker', email: local.email, email_verified: false });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe(`${PUBLIC_URL}/login?error=oidc_email_conflict`);
    expect(cb.cookies.find((c) => c.name === 'sdl_session')).toBeUndefined();
  });

  it('links a new identity to the logged-in user', async () => {
    const local = await registerUser(server.app, 'Linker');
    const cb = await oidcLogin({ sub: 'user-3', email: 'different@example.com', email_verified: true }, '/settings', local.cookie);
    expect(cb.headers.location).toBe(`${PUBLIC_URL}/settings`);
    const me = (await as(server.app, local).get('/api/auth/me')).json();
    expect(me.user.providers).toEqual(['mock']);
  });

  it('rejects a callback without valid state', async () => {
    const res = await server.app.inject({ method: 'GET', url: '/api/auth/oidc/mock/callback?code=x&state=y' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(`${PUBLIC_URL}/login?error=oidc_state`);
  });

  it('never redirects to other origins', async () => {
    const cb = await oidcLogin({ sub: 'user-4', email: 'r@example.com', email_verified: true }, '//evil.example/x');
    expect(cb.headers.location).toBe(`${PUBLIC_URL}/`);
  });
});
