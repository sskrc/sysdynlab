import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WebVensimApp } from '../src/app';
import { crc32 } from '../src/lib/zip';
import { as, createTestApp, registerUser, type TestUser } from './helpers';

const run = promisify(execFile);

function hasPython(): boolean {
  try {
    execFileSync('python3', ['--version']);
    return true;
  } catch {
    return false;
  }
}

let server: WebVensimApp;
let base: string;
let alice: TestUser;
let token: string;
let dir: string;

beforeAll(async () => {
  server = await createTestApp();
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(server.app.server.address() as AddressInfo).port}`;
  alice = await registerUser(server.app, 'Alice');
  token = (await as(server.app, alice).post('/api/users/me/tokens', { name: 'skill' })).json().token;
  dir = mkdtempSync(join(tmpdir(), 'wv-skill-'));
});

afterAll(async () => {
  await server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('integration downloads', () => {
  it('crc32 matches the reference value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('serves the skill as a zip archive without authentication', async () => {
    const res = await server.app.inject({ method: 'GET', url: '/api/integrations/skill.zip' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.rawPayload.subarray(0, 4).toString('hex')).toBe('504b0304');
    writeFileSync(join(dir, 'skill.zip'), res.rawPayload);
    const py = await server.app.inject({ method: 'GET', url: '/api/integrations/webvensim.py' });
    expect(py.statusCode).toBe(200);
    expect(py.body).toContain('DEFAULT_URL = "http://localhost:5173"');
  });

  it.skipIf(!hasPython())('unpacks into a valid skill whose script drives the API', async () => {
    // extracting with Python's zipfile also verifies the checksums
    await run('python3', ['-m', 'zipfile', '-e', join(dir, 'skill.zip'), dir]);
    const skill = readFileSync(join(dir, 'webvensim/SKILL.md'), 'utf8');
    expect(skill).toMatch(/^---\nname: webvensim\ndescription: .+\n---\n/);
    expect(readFileSync(join(dir, 'webvensim/reference/operations.md'), 'utf8')).toContain('## addVariable');
    expect(readFileSync(join(dir, 'webvensim/reference/functions.md'), 'utf8')).toContain('IF THEN ELSE');

    const script = join(dir, 'webvensim/scripts/webvensim.py');
    const env = { ...process.env, WEBVENSIM_URL: base, WEBVENSIM_TOKEN: token };
    const cli = async (...args: string[]) => (await run('python3', [script, ...args], { env })).stdout;

    const [id] = (await cli('create', 'From Python')).trim().split('\n');
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    const ops = join(dir, 'ops.json');
    writeFileSync(
      ops,
      JSON.stringify([
        { op: 'addVariable', name: 'Savings', kind: 'stock', initial: '100', units: 'EUR' },
        { op: 'addVariable', name: 'interest', to: 'Savings', equation: 'Savings * rate', units: 'EUR/Year' },
        { op: 'addVariable', name: 'rate', equation: '0.05', units: '1/Year' },
        { op: 'setSettings', finalTime: 10, timeUnits: 'Year' },
      ]),
    );
    const edit = JSON.parse(await cli('edit', 'From Python', ops));
    expect(edit).toMatchObject({ changed: true, diagnosis: { ok: true } });

    const csv = (await cli('simulate', id!, '--vars', 'Savings', '--set', 'rate=0.1', '--csv')).trim().split('\n');
    expect(csv[0]).toBe('time,Savings');
    expect(csv).toHaveLength(12);
    expect(Number(csv.at(-1)!.split(',')[1])).toBeCloseTo(100 * 1.1 ** 10, 3);

    const summary = JSON.parse(await cli('summary', `${base}/p/${id}`));
    expect(summary.variables.map((v: { name: string }) => v.name)).toEqual(['Savings', 'interest', 'rate']);

    // errors name the failing operation and exit with status 1
    const bad = await run('python3', [script, 'edit', id!, '[{"op": "deleteVariable", "name": "Savngs"}]'], { env }).catch((e) => e);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('Did you mean "Savings"');

    // as a library
    const lib = await run(
      'python3',
      ['-c', `import sys; sys.path.insert(0, ${JSON.stringify(join(dir, 'webvensim/scripts'))})\nfrom webvensim import Client\nwv = Client()\nprint(wv.simulate("${id}", variables=["Savings"])["series"]["Savings"][0])`],
      { env },
    );
    expect(Number(lib.stdout.trim())).toBe(100);
  });
});
