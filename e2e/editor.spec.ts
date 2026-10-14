import { expect, test } from '@playwright/test';
import { canvas, createProject, elementCenter, registerUser, setEquation } from './helpers';

test('build a stock-and-flow model with the tools and simulate it', async ({ page }) => {
  await registerUser(page, 'Modeler');
  await createProject(page, 'Growth');
  const box = (await canvas(page).boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  // stock
  await page.keyboard.press('s');
  await page.mouse.click(cx, cy);
  await page.keyboard.type('Population');
  await page.keyboard.press('Enter');

  // inflow from a cloud into the stock
  await page.keyboard.press('f');
  await page.mouse.move(cx - 260, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 120, cy, { steps: 5 });
  await page.mouse.move(cx, cy, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.type('births');
  await page.keyboard.press('Enter');

  // auxiliary
  await page.keyboard.press('a');
  await page.mouse.click(cx - 140, cy + 130);
  await page.keyboard.type('birth rate');
  await page.keyboard.press('Enter');

  // arrow birth rate -> births
  const from = await elementCenter(page, 'birth rate');
  const to = await elementCenter(page, 'births');
  await page.keyboard.press('c');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y - 4, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('[data-hit="connector"]')).toHaveCount(1);

  // the stock equation was filled in automatically from the pipe
  const stock = await elementCenter(page, 'Population');
  await page.mouse.click(stock.x, stock.y);
  await expect(page.locator('.cm-content').first()).toHaveText('births');

  await setEquation(page, 'Population', '100', 1);
  await setEquation(page, 'births', 'Population * birth rate');
  await setEquation(page, 'birth rate', '0.03');

  await expect(page.getByRole('button', { name: /Model OK/ })).toBeVisible();
  await page.mouse.click(stock.x, stock.y);
  // final value of Euler integration: 100 * 1.03^100 ≈ 1922
  await expect(page.getByText(/Final value: 1,92\d/)).toBeVisible();
});

test('undo, redo and deleting a stock turns its pipe end into a cloud', async ({ page }) => {
  await registerUser(page, 'Undoer');
  await createProject(page, 'Undo', /Teacup|ティーカップ/);
  const stock = await elementCenter(page, 'Teacup Temperature');
  const clouds = page.locator('[data-hit="element"] path[d^="M8.5 19.5"]');
  const before = await clouds.count();

  await page.mouse.click(stock.x, stock.y);
  await page.keyboard.press('Delete');
  await expect(page.locator('[data-name="Teacup Temperature"]')).toHaveCount(0);
  await expect(clouds).toHaveCount(before + 1);

  await page.keyboard.press('Control+z');
  await expect(page.locator('[data-name="Teacup Temperature"]')).toHaveCount(1);
  await expect(clouds).toHaveCount(before);

  await page.keyboard.press('Control+Shift+z');
  await expect(page.locator('[data-name="Teacup Temperature"]')).toHaveCount(0);
});

test('renaming a variable updates the equations that use it', async ({ page }) => {
  await registerUser(page, 'Renamer');
  await createProject(page, 'Rename', /Teacup|ティーカップ/);
  const p = await elementCenter(page, 'Room Temperature');
  await page.mouse.dblclick(p.x, p.y);
  await page.keyboard.press('Control+A');
  await page.keyboard.type('Ambient Temperature');
  await page.keyboard.press('Enter');
  const flow = await elementCenter(page, 'Heat Loss to Room');
  await page.mouse.click(flow.x, flow.y);
  await expect(page.locator('.cm-content').first()).toContainText('Ambient Temperature');
  await expect(page.getByRole('button', { name: /Model OK/ })).toBeVisible();
});
