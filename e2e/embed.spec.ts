import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { expect, test, type Frame, type Page } from '@playwright/test';

/**
 * The embedded editor (embed.html, docs/EMBEDDING.md) as another application uses it: the
 * built files under a path of their own, the policies the guide recommends (no eval on the
 * page, eval only in the simulation worker, no network), and a page that frames it and talks
 * `sdl-embed/1`. No SysDynLab server runs.
 */

const ROOT = join(import.meta.dirname, '..');
const DIST = join(ROOT, 'apps/web/dist-embed');
const POPULATION = readFileSync(join(ROOT, 'packages/mdl/samples/population.mdl'));

const PAGE_POLICY =
  "default-src 'self'; script-src 'self'; worker-src 'self'; connect-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'";
const WORKER_POLICY = "script-src 'self' 'unsafe-eval'; connect-src 'none'; object-src 'none'; base-uri 'self'";

const HOST_HTML = `<!doctype html><meta charset="utf-8"><title>host</title><link rel="icon" href="data:,">
<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style>
<iframe id="sdl" src="/libs/sysdynlab/embed.html?theme=light&lang=en"></iframe>
<script src="/host.js"></script>`;
// what the editor says, for the test to wait on
const HOST_JS = `window.sdl = [];
addEventListener('message', (e) => { if (e.source === document.getElementById('sdl').contentWindow) window.sdl.push(e.data); });
window.send = (msg, transfer) => document.getElementById('sdl').contentWindow.postMessage(msg, location.origin, transfer || []);`;

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

let server: Server;
let origin = '';

test.beforeAll(async () => {
  // the files as built (in the release workflow: the ones that go out)
  if (!existsSync(join(DIST, 'embed.html'))) execSync('pnpm --filter @sysdynlab/web build:embed', { cwd: ROOT, stdio: 'inherit' });
  server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/host.html') return void res.writeHead(200, { 'content-type': 'text/html' }).end(HOST_HTML);
    if (path === '/host.js') return void res.writeHead(200, { 'content-type': 'text/javascript' }).end(HOST_JS);
    if (!path.startsWith('/libs/sysdynlab/')) return void res.writeHead(404).end();
    const file = normalize(join(DIST, path.slice('/libs/sysdynlab/'.length)));
    if (!file.startsWith(DIST) || !existsSync(file)) return void res.writeHead(404).end();
    const policy = /\/assets\/sim-worker-[^/]+\.js$/.test(path) ? WORKER_POLICY : PAGE_POLICY;
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'content-security-policy': policy });
    res.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

test.afterAll(() => {
  server?.close();
});

type Msg = { type: string; [k: string]: unknown };

async function next(page: Page, type: string, after = 0): Promise<Msg> {
  const handle = await page.waitForFunction(
    ([t, n]) => (window as unknown as { sdl: Msg[] }).sdl.slice(n as number).find((m) => m.type === t) ?? null,
    [type, after] as const,
  );
  return (await handle.jsonValue()) as Msg;
}

const count = (page: Page) => page.evaluate(() => (window as unknown as { sdl: Msg[] }).sdl.length);

async function send(page: Page, msg: Record<string, unknown>, bytes?: Buffer) {
  await page.evaluate(
    ([m, b]) => {
      const data = b ? new Uint8Array(b as number[]).buffer : undefined;
      (window as unknown as { send: (m: unknown, t?: Transferable[]) => void }).send(data ? { ...(m as object), data } : m, data ? [data] : []);
    },
    [msg, bytes ? [...bytes] : null] as const,
  );
}

async function savedText(page: Page, requestId: string): Promise<string> {
  const n = await count(page);
  await send(page, { type: 'sdl:save', requestId });
  await next(page, 'sdl:save-data', n);
  return page.evaluate(
    (id) => new TextDecoder().decode((window as unknown as { sdl: Msg[] }).sdl.find((m) => m.type === 'sdl:save-data' && m.requestId === id)!.data as ArrayBuffer),
    requestId,
  );
}

function editorFrame(page: Page): Frame {
  return page.frame({ url: /embed\.html/ })!;
}

test('the embedded editor opens, simulates, saves and takes changes made elsewhere', async ({ page }) => {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('response', (r) => {
    if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`);
  });

  await page.goto(`${origin}/host.html`);
  expect(await next(page, 'sdl:ready')).toMatchObject({ protocol: 'sdl-embed/1' });

  await send(page, { type: 'sdl:load', name: 'population.mdl' }, POPULATION);
  await next(page, 'sdl:loaded');
  const frame = editorFrame(page);
  await expect(frame.locator('[data-name="Population"]').first()).toBeVisible();
  // the model compiled and ran in the worker, under the worker's own policy
  await expect(frame.getByText('Model OK')).toBeVisible();
  // nothing of the SysDynLab app around it
  await expect(frame.getByRole('button', { name: 'Share' })).toHaveCount(0);
  await expect(frame.getByText('population.mdl')).toBeVisible();

  // an edit makes the document differ from the file
  let n = await count(page);
  const p = (await frame.locator('[data-name="birth rate normal"]').first().boundingBox())!;
  await page.mouse.click(p.x + p.width / 2, p.y + p.height / 2);
  const cm = frame.locator('.cm-content').first();
  await cm.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('0.05');
  await page.keyboard.press('Control+Enter');
  expect(await next(page, 'sdl:changed', n)).toMatchObject({ dirty: true });

  // saving gives the .mdl text; the page's "saved" makes the document clean again
  const text = await savedText(page, 'r1');
  expect(text.startsWith('{UTF-8}')).toBe(true);
  expect(text).toMatch(/birth rate normal\s*=\s*0\.05/);
  n = await count(page);
  await send(page, { type: 'sdl:saved', requestId: 'r1' });
  expect(await next(page, 'sdl:changed', n)).toMatchObject({ dirty: false });

  // the file changed elsewhere: applied to the open document, which stays clean
  n = await count(page);
  await send(page, { type: 'sdl:external-change' }, Buffer.from(text.replace(/(birth rate normal\s*=\s*)0\.05/, '$10.08')));
  expect(await next(page, 'sdl:external-applied', n)).toMatchObject({ changed: true });
  await expect(frame.getByText('The file was changed elsewhere')).toBeVisible();
  expect(await savedText(page, 'r2')).toMatch(/birth rate normal\s*=\s*0\.08/);
  // the bytes it saved itself change nothing
  n = await count(page);
  await send(page, { type: 'sdl:external-change' }, Buffer.from(text.replace(/(birth rate normal\s*=\s*)0\.05/, '$10.08')));
  expect(await next(page, 'sdl:external-applied', n)).toMatchObject({ changed: false });

  // Ctrl+S is the page's to handle
  n = await count(page);
  await frame.locator('[data-name="Population"]').first().click();
  await page.keyboard.press('Control+s');
  await next(page, 'sdl:save-shortcut', n);

  // read-only, dark and Japanese
  n = await count(page);
  await send(page, { type: 'sdl:load', name: 'sir.mdl', readOnly: true, theme: 'dark', lang: 'ja' }, readFileSync(join(ROOT, 'packages/mdl/samples/sir-ja.mdl')));
  await next(page, 'sdl:loaded', n);
  await expect(frame.getByText('閲覧のみ')).toBeVisible();
  expect(await frame.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true);

  expect(problems).toEqual([]);
});

test('in a frame as narrow as a phone, the embedded editor takes the phone layout', async ({ page }) => {
  // the frame is the editor's screen: the page gives it the size of its box and does not scale it
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto(`${origin}/host.html`);
  await next(page, 'sdl:ready');
  await send(page, { type: 'sdl:load', name: 'population.mdl' }, POPULATION);
  await next(page, 'sdl:loaded');
  const frame = editorFrame(page);
  await expect(frame.locator('[data-name="Population"]').first()).toBeVisible();

  // the tools in a row below the diagram, nothing wider than the frame
  const tools = (await frame.getByRole('toolbar', { name: 'Tools' }).boundingBox())!;
  expect(tools.width).toBeGreaterThan(tools.height);
  expect(await frame.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // what the top bar has no room for is in its menu (the first "More"; the view tabs have one too), without what needs the server
  await frame.getByRole('button', { name: 'More' }).first().click();
  await expect(frame.getByRole('menuitem', { name: 'Simulation settings' })).toBeVisible();
  await expect(frame.getByRole('menuitem', { name: 'Share' })).toHaveCount(0);
});
