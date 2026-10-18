import { expect, test, type Page } from '@playwright/test';
import { canvas, createProject, registerUser } from './helpers';

const SHOTS = process.env.WV_SCREENSHOTS;

/** Creates an API token on the settings page and returns it. */
async function createToken(page: Page, name: string, readOnly = false): Promise<string> {
  await page.goto('/settings');
  await page.getByPlaceholder(/Token name/).fill(name);
  if (readOnly) await page.getByRole('switch', { name: 'Read-only' }).click();
  await page.getByRole('button', { name: 'Create token' }).click();
  const code = page.locator('code', { hasText: /^wvt_[\w-]{43}$/ });
  await expect(code).toBeVisible();
  return (await code.textContent())!.trim();
}

const projectId = (page: Page) => new URL(page.url()).pathname.split('/').pop()!;

test('settings: read-only tokens and the AI integration snippets', async ({ page }) => {
  await registerUser(page, 'Settings');
  await createToken(page, 'viewer', true);
  await expect(page.getByText('viewer').locator('..').getByText('read-only')).toBeVisible();
  const token = await createToken(page, 'claude');
  const section = page.locator('section', { hasText: 'AI assistants & scripts' });
  await expect(section).toContainText('/api/mcp');
  await expect(section.locator('pre').first()).toContainText(`claude mcp add --transport http webvensim`);
  await expect(section.locator('pre').first()).toContainText(token);
  await section.getByRole('tab', { name: 'Claude Desktop' }).click();
  await expect(section.locator('pre').first()).toContainText('mcp-remote');
  await section.getByRole('tab', { name: 'Skill' }).click();
  await expect(section.getByRole('link', { name: /Download skill/ })).toHaveAttribute('href', '/api/integrations/skill.zip');
  const zip = await page.request.get('/api/integrations/skill.zip');
  expect(zip.status()).toBe(200);
  expect((await zip.body()).subarray(0, 2).toString()).toBe('PK');
  if (SHOTS) {
    await section.getByRole('tab', { name: 'Claude Code' }).click();
    await page.screenshot({ path: `${SHOTS}/settings-ai.png`, fullPage: true });
  }
});

test('edits through the REST API and MCP appear live in the editor, with a notice', async ({ page }) => {
  await registerUser(page, 'Live');
  const token = await createToken(page, 'agent');
  await page.goto('/');
  await createProject(page, 'Built by AI');
  const id = projectId(page);
  const auth = { authorization: `Bearer ${token}` };

  const res = await page.request.post(`/api/projects/${id}/edit`, {
    headers: auth,
    data: {
      ops: [
        { op: 'setSettings', finalTime: 100, timeUnits: 'Day' },
        { op: 'addVariable', name: 'Susceptible', kind: 'stock', initial: '990', units: 'people' },
        { op: 'addVariable', name: 'Infected', kind: 'stock', initial: '10', units: 'people' },
        { op: 'addVariable', name: 'Recovered', kind: 'stock', initial: '0', units: 'people' },
        { op: 'addVariable', name: 'infection', from: 'Susceptible', to: 'Infected', equation: 'contact rate * Susceptible * Infected / total population', units: 'people/Day' },
        { op: 'addVariable', name: 'recovery', from: 'Infected', to: 'Recovered', equation: 'Infected / illness duration', units: 'people/Day' },
        { op: 'addVariable', name: 'contact rate', equation: '0.3', units: '1/Day', range: { min: 0, max: 1, step: 0.01 } },
        { op: 'addVariable', name: 'illness duration', equation: '7', units: 'Day' },
        { op: 'addVariable', name: 'total population', equation: 'Susceptible + Infected + Recovered', units: 'people' },
      ],
    },
  });
  expect(res.status(), await res.text()).toBe(200);
  for (const name of ['Susceptible', 'Infected', 'Recovered', 'infection', 'recovery', 'contact rate', 'illness duration', 'total population']) {
    await expect(page.locator(`[data-name="${name}"]`)).toBeVisible();
  }
  await expect(page.getByText('Live changed the model through the API (9 operations)')).toBeVisible();
  // arrows were drawn for the equations
  await expect(page.locator('[data-hit="connector"]')).toHaveCount(9);
  // the empty view followed the new content: everything is in sight
  const view = (await canvas(page).boundingBox())!;
  for (const name of ['Susceptible', 'Recovered', 'total population']) {
    const b = (await page.locator(`[data-name="${name}"]`).boundingBox())!;
    expect(b.x >= view.x && b.x + b.width <= view.x + view.width && b.y >= view.y && b.y + b.height <= view.y + view.height, name).toBe(true);
  }
  if (SHOTS) {
    await page.getByRole('button', { name: 'Close the tour' }).click();
    await page.screenshot({ path: `${SHOTS}/api-sir.png` });
  }

  // an AI assistant over MCP
  const mcp = await page.request.post('/api/mcp', {
    headers: { ...auth, accept: 'application/json, text/event-stream' },
    data: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'edit_model',
        arguments: {
          project: 'Built by AI',
          ops: [
            { op: 'addVariable', name: 'vaccination', from: 'Susceptible', to: 'Recovered', equation: 'Susceptible * vaccination rate', units: 'people/Day' },
            { op: 'addVariable', name: 'vaccination rate', equation: '0.01', units: '1/Day' },
          ],
        },
      },
    },
  });
  const body = await mcp.json();
  expect(body.result.isError, JSON.stringify(body)).toBeFalsy();
  expect(body.result.structuredContent.diagnosis.ok).toBe(true);
  await expect(page.locator('[data-name="vaccination"]')).toBeVisible();
  await expect(page.getByText('An AI assistant of Live changed the model (2 operations)')).toBeVisible();
  if (SHOTS) {
    await page.getByRole('button', { name: 'Show all' }).first().click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/mcp-sir.png` });
  }

  // the state before the edits was saved
  const snaps = await page.request.get(`/api/projects/${id}/snapshots`, { headers: auth });
  expect((await snaps.json()).snapshots.map((s: { label: string }) => s.label)).toContain('Before API edits by Live');
});

test.describe(() => {
  // the first start downloads Python (Pyodide) from the CDN
  test.describe.configure({ timeout: 360_000 });

  test('an AI assistant adds and runs notebook cells in the open editor', async ({ page }) => {
    await registerUser(page, 'Runner');
    const token = await createToken(page, 'agent');
    await page.goto('/');
    await createProject(page, 'Run by AI', /Population|人口/);
    const id = projectId(page);
    const pending = page.request.post('/api/mcp', {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream' },
      timeout: 300_000,
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'add_notebook_cells',
          arguments: {
            project: id,
            notebook: 'AI analysis',
            cells: [
              { type: 'markdown', source: '# Written by an assistant' },
              { source: 'df = wv.simulate()\nprint("rows:", len(df) > 10)\ndf.iloc[:, :2].plot(figsize=(5, 3));' },
            ],
            run: true,
            timeoutSeconds: 240,
          },
        },
      },
    });
    // the editor says what is going on
    const toast = page.getByText('An AI assistant is running 1 cell of the notebook "AI analysis"');
    await expect(toast).toBeVisible({ timeout: 30_000 });
    const body = await (await pending).json();
    expect(body.result.isError, JSON.stringify(body).slice(0, 2000)).toBeFalsy();
    const result = body.result.structuredContent;
    expect(result, result.cells?.[0]?.output).toMatchObject({ status: 'done', created: true, cells: [{ ran: true, ok: true, images: 1 }] });
    expect(result.cells[0].output).toContain('rows: True');
    expect(body.result.content.map((c: { type: string }) => c.type)).toEqual(['text', 'image']);

    // the notebook and its outputs are in the editor (and shared)
    await page.getByTestId('python-button').click();
    const nb = page.getByTestId('notebook');
    await expect(nb.getByTestId('nb-cell').nth(1).getByTestId('cell-outputs')).toContainText('rows: True');
    await expect(nb.getByTestId('nb-cell').nth(1).getByTestId('cell-outputs').locator('img')).toBeVisible();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/ai-notebook.png` });
  });

  test('Python in a notebook edits the model; Ctrl+Z undoes it', async ({ page }) => {
    await registerUser(page, 'Py');
    await createProject(page, 'Python built');
    await page.getByTestId('python-button').click();
    const nb = page.getByTestId('notebook');
    await expect(page.getByTestId('kernel-status')).toHaveAttribute('data-status', 'idle', { timeout: 240_000 });
    const cells = nb.getByTestId('nb-cell');
    await nb.getByTestId('insert-code').last().click();
    const index = (await cells.count()) - 1;
    await page.keyboard.type('wv.add_stock("Tank", 100, units="liter")\nwv.add_flow("drain", "Tank / 5", source="Tank", units="liter/Month")');
    // (Shift+Enter on the last cell adds an empty one below)
    await page.keyboard.press('Shift+Enter');
    await expect(cells.nth(index).getByTestId('cell-outputs')).toContainText('Applied 1 operation - model OK', { timeout: 120_000 });

    await page.getByTestId('python-button').click();
    await expect(page.locator('[data-name="Tank"]')).toBeVisible();
    await expect(page.locator('[data-name="drain"]')).toBeVisible();
    // one undo step per call (the focus is on the Python button: editor shortcuts work)
    await page.keyboard.press('Control+z');
    await expect(page.locator('[data-name="drain"]')).toHaveCount(0);
    await expect(page.locator('[data-name="Tank"]')).toBeVisible();
    await page.keyboard.press('Control+z');
    await expect(page.locator('[data-name="Tank"]')).toHaveCount(0);
  });
});
