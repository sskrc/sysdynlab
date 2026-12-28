import { expect, test } from '@playwright/test';
import { createProject, elementCenter, newUserPage } from './helpers';

// the first start downloads Python (Pyodide) and PySD from the CDNs
test.describe.configure({ timeout: 360_000 });

test('Python notebook: PySD with the current model, results back in SysDynLab, shared outputs', async ({ browser }) => {
  const alice = await newUserPage(browser, 'Alice');
  const bob = await newUserPage(browser, 'Bob', 'ja-JP');
  const page = alice.page;
  await createProject(page, 'Notebook', /Teacup|ティーカップ/);

  await page.getByRole('button', { name: /^Share$/ }).click();
  await page.locator('input[type=email]').fill(bob.email);
  await page.getByRole('button', { name: /^Invite$/ }).click();
  await expect(page.getByText(bob.email)).toBeVisible();
  await page.keyboard.press('Escape');

  // the Python button creates a notebook with a PySD walkthrough
  await page.getByTestId('python-button').click();
  const nb = page.getByTestId('notebook');
  await expect(nb).toBeVisible();
  await expect(page.getByTestId('notebook-tab')).toHaveCount(1);
  await expect(page.getByTestId('kernel-status')).toHaveAttribute('data-status', 'idle', { timeout: 240_000 });
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);

  await page.getByTestId('run-all').click();
  const cells = nb.getByTestId('nb-cell');
  await expect(cells.nth(1).locator('table')).toContainText('Teacup Temperature', { timeout: 240_000 });
  await expect(cells.nth(2).getByTestId('cell-outputs').locator('img')).toBeVisible({ timeout: 120_000 });
  await expect(cells.nth(4).getByTestId('cell-outputs').locator('img')).toBeVisible({ timeout: 120_000 });
  await expect(nb.getByTestId('output-error')).toHaveCount(0);
  // sdl.add_run put the PySD runs into SysDynLab's graphs
  await expect(page.getByText(/was added to the graphs/).first()).toBeVisible();

  // a new cell changes the shared model
  await nb.getByTestId('insert-code').last().click();
  await page.keyboard.type('sdl.set_constant("Characteristic Time", 12)\nsdl.constants()["Characteristic Time"]');
  await page.keyboard.press('Shift+Enter');
  await expect(cells.nth(5).getByTestId('cell-outputs')).toContainText('12.0', { timeout: 60_000 });

  // errors are shown as tracebacks
  await page.keyboard.type('1/0');
  await page.keyboard.press('Control+Enter');
  await expect(cells.nth(6).getByTestId('output-error')).toContainText('ZeroDivisionError');

  // notebook code (possibly written by a collaborator) cannot use the signed-in user's session
  await nb.getByTestId('insert-code').last().click();
  await page.keyboard.type(
    'import js\nfrom pyodide.http import pyfetch\nr1 = await pyfetch("/api/projects")\nr2 = await pyfetch("/api/auth/me")\nprint(r1.status, r2.status, hasattr(js, "cookieStore"), hasattr(js, "document"))',
  );
  await page.keyboard.press('Control+Enter');
  await expect(cells.nth(7).getByTestId('cell-outputs')).toContainText('401 401 False False', { timeout: 60_000 });
  await nb.getByTestId('nb-cell').nth(7).getByTestId('delete-cell').click();
  await expect(cells).toHaveCount(7);

  // Bob sees the notebook and its outputs without running anything
  await bob.page.goto(page.url());
  await bob.page.getByTestId('notebook-tab').click();
  const bobNb = bob.page.getByTestId('notebook');
  await expect(bobNb.getByTestId('nb-cell').nth(2).getByTestId('cell-outputs').locator('img')).toBeVisible({ timeout: 60_000 });
  await expect(bobNb.getByTestId('nb-cell').nth(5)).toContainText('12.0');
  // ... and the model change
  await bob.page.getByTestId('python-button').click();
  await bob.page.mouse.click(...Object.values(await elementCenter(bob.page, 'Characteristic Time')) as [number, number]);
  await expect(bob.page.locator('.cm-content').first()).toHaveText('12');

  // Alice's typing shows up in Bob's notebook
  await bob.page.getByTestId('notebook-tab').click();
  await cells.nth(6).locator('.cm-content').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' # shared');
  // (with Alice's cursor and name in it)
  await expect(bobNb.getByTestId('nb-cell').nth(6).locator('.cm-content')).toContainText('1/0 # shared');
  await expect(bobNb.getByTestId('nb-cell').nth(6).locator('.cm-ySelectionInfo')).toHaveText('Alice');
});
