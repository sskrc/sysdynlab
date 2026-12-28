import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SysDynLabApp } from '../src/app';
import { createTestApp } from './helpers';

describe('serving the built web app (WEB_DIST)', () => {
  let server: SysDynLabApp;
  let dist: string;
  const script = 'console.log("sysdynlab");'.repeat(100);

  beforeAll(async () => {
    dist = mkdtempSync(join(tmpdir(), 'sdl-dist-'));
    mkdirSync(join(dist, 'assets'));
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>SysDynLab</title>');
    writeFileSync(join(dist, 'assets', 'index-abc.js'), script);
    writeFileSync(join(dist, 'assets', 'index-abc.js.br'), brotliCompressSync(script));
    server = await createTestApp({ WEB_DIST: dist });
  });
  afterAll(async () => {
    await server.close();
    rmSync(dist, { recursive: true, force: true });
  });

  it('sends the precompressed file to browsers that accept it', async () => {
    const res = await server.app.inject({ method: 'GET', url: '/assets/index-abc.js', headers: { 'accept-encoding': 'gzip, deflate, br' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBe('br');
    expect(res.headers['cache-control']).toContain('immutable');
    expect(res.headers.vary).toBe('accept-encoding');
    expect(brotliDecompressSync(res.rawPayload).toString()).toBe(script);
  });

  it('falls back to the plain file', async () => {
    const res = await server.app.inject({ method: 'GET', url: '/assets/index-abc.js', headers: { 'accept-encoding': 'identity' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body).toBe(script);
  });

  it('serves index.html, never cached, for the root and client-side routes', async () => {
    for (const url of ['/', '/p/some-project']) {
      const res = await server.app.inject({ method: 'GET', url, headers: { 'accept-encoding': 'br' } });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('<title>SysDynLab</title>');
      expect(res.headers['cache-control']).toBe('no-cache');
    }
  });

  it('isolates the page so that the Python notebook can be interrupted', async () => {
    for (const url of ['/', '/p/some-project', '/assets/index-abc.js']) {
      const res = await server.app.inject({ method: 'GET', url });
      expect(res.headers['cross-origin-opener-policy']).toBe('same-origin');
      expect(res.headers['cross-origin-embedder-policy']).toBe('credentialless');
    }
  });
});
