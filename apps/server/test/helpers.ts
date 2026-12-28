import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp, type SysDynLabApp } from '../src/app';
import { loadConfig, type Config } from '../src/config';
import { PROOF_HEADER, sessionProof } from '../src/auth/sessions';

export const PUBLIC_URL = 'http://localhost:5173';

export function testConfig(extra: Record<string, string> = {}): Config {
  return loadConfig(
    {
      NODE_ENV: 'test',
      PGLITE_DIR: 'memory://',
      // Run the suite against a real PostgreSQL with TEST_DATABASE_URL=postgres://...
      ...(process.env.TEST_DATABASE_URL ? { DATABASE_URL: process.env.TEST_DATABASE_URL } : {}),
      SESSION_SECRET: 'test-secret-test-secret-test-secret-0123',
      PUBLIC_URL,
      ...extra,
    },
    () => {},
  );
}

export async function createTestApp(extra: Record<string, string> = {}): Promise<SysDynLabApp> {
  const server = await buildApp(testConfig(extra), { logger: false });
  await server.app.ready();
  return server;
}

export interface TestUser {
  id: string;
  email: string;
  name: string;
  cookie: string;
}

export function sessionCookie(res: LightMyRequestResponse): string {
  const c = res.cookies.find((x) => x.name === 'sdl_session');
  if (!c) throw new Error(`no session cookie in response (${res.statusCode}): ${res.body}`);
  return c.value;
}

let counter = 0;
export async function registerUser(app: FastifyInstance, name = 'User'): Promise<TestUser> {
  counter++;
  const email = `${name.toLowerCase().replace(/\W/g, '')}${counter}-${Date.now()}@example.com`;
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { email, password: 'correct horse battery', name },
  });
  if (res.statusCode !== 200) throw new Error(`register failed: ${res.statusCode} ${res.body}`);
  const body = res.json();
  return { id: body.user.id, email, name, cookie: sessionCookie(res) };
}

/** Headers the web app sends with the session cookie (see PROOF_HEADER). */
export function proofHeaders(cookie: string): Record<string, string> {
  return { [PROOF_HEADER]: sessionProof(testConfig(), cookie) };
}

/** inject() as the given user */
export function as(app: FastifyInstance, user: TestUser | null) {
  const req = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({
      method,
      url,
      ...(payload !== undefined ? { payload: payload as object } : {}),
      cookies: user ? { sdl_session: user.cookie } : {},
      headers: user ? proofHeaders(user.cookie) : {},
    });
  return {
    get: (url: string) => req('GET', url),
    post: (url: string, payload: unknown = {}) => req('POST', url, payload),
    put: (url: string, payload: unknown = {}) => req('PUT', url, payload),
    patch: (url: string, payload: unknown = {}) => req('PATCH', url, payload),
    del: (url: string) => req('DELETE', url),
  };
}
