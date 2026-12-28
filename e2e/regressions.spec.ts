import { expect, test, type Page } from '@playwright/test';
import { createProject, elementCenter, registerUser } from './helpers';

const clouds = (page: Page) => page.locator('[data-hit="element"] path[d^="M8.5 19.5"]');

async function click(page: Page, name: string, modifiers: ('Shift' | 'Control')[] = []) {
  const p = await elementCenter(page, name);
  for (const m of modifiers) await page.keyboard.down(m);
  await page.mouse.click(p.x, p.y);
  for (const m of modifiers) await page.keyboard.up(m);
}

test.beforeEach(async ({ page }) => {
  await registerUser(page, 'Regression');
  await createProject(page, 'Regressions', /Population|人口/);
});

test('deleting two flows of one stock removes both terms from its equation', async ({ page }) => {
  await click(page, 'births');
  await click(page, 'deaths', ['Shift']);
  await page.keyboard.press('Delete');
  await click(page, 'Population');
  const rate = page.locator('.cm-content').first();
  await expect(rate.locator('.cm-placeholder')).toBeVisible(); // empty equation
  await expect(rate).not.toContainText('births');
  await expect(rate).not.toContainText('deaths');
});

test('duplicating a flow without its stocks creates a visible flow between clouds', async ({ page }) => {
  const before = await clouds(page).count();
  await click(page, 'births');
  await page.keyboard.press('Control+d');
  await expect(page.locator('[data-name="births 2"]')).toBeVisible();
  await expect(clouds(page)).toHaveCount(before + 2);
});

test('a cloud cannot be deleted on its own', async ({ page }) => {
  const before = await clouds(page).count();
  const box = (await clouds(page).first().boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.press('Delete');
  await expect(clouds(page)).toHaveCount(before);
});

test('arrows can be drawn by clicking the source and then the target', async ({ page }) => {
  const before = await page.locator('[data-hit="connector"]').count();
  await page.keyboard.press('c');
  const a = await elementCenter(page, 'average lifetime');
  const b = await elementCenter(page, 'crowding');
  await page.mouse.click(a.x, a.y);
  await page.mouse.move(b.x, b.y, { steps: 10 });
  await page.mouse.click(b.x, b.y);
  await expect(page.locator('[data-hit="connector"]')).toHaveCount(before + 1);
});

test('Live Tuning is on by default with sliders right next to constants', async ({ page }) => {
  const thumb = page.locator('svg.touch-none ~ div').getByRole('slider', { name: 'carrying capacity' });
  await expect(thumb).toBeVisible();
  // the slider sits just below the variable
  const v = (await page.locator('[data-name="carrying capacity"]').boundingBox())!;
  const s = (await thumb.boundingBox())!;
  expect(s.y).toBeGreaterThan(v.y);
  expect(s.y - (v.y + v.height)).toBeLessThan(30);
  await thumb.focus();
  await page.keyboard.press('End');
  await expect(page.locator('svg.touch-none ~ div').getByTitle('Reset')).toBeVisible();
});

test('the thumb of a diagram slider stays under the pointer while dragging', async ({ page }) => {
  const thumb = page.locator('svg.touch-none ~ div').getByRole('slider', { name: 'carrying capacity' });
  const track = thumb.locator('xpath=ancestor::*[@data-orientation="horizontal"][1]');
  await expect(thumb).toBeVisible();
  const box = (await track.boundingBox())!;
  const t = (await thumb.boundingBox())!;
  const y = t.y + t.height / 2;
  await page.mouse.move(t.x + t.width / 2, y);
  await page.mouse.down();
  // the value label changes its length and the reset icon appears, but the track keeps its size
  for (const f of [0.5, 0.6, 0.7, 0.75, 0.65, 0.55, 0.45, 0.35, 0.25, 0.4]) {
    const x = box.x + box.width * f;
    await page.mouse.move(x, y);
    const now = (await thumb.boundingBox())!;
    expect(Math.abs(now.x + now.width / 2 - x)).toBeLessThan(5);
    expect((await track.boundingBox())!.width).toBe(box.width);
  }
  await page.mouse.up();
});

test('graphs and tables can be placed on the diagram', async ({ page }) => {
  await click(page, 'Population');
  await page.keyboard.press('p');
  const box = (await page.locator('svg.touch-none').first().boundingBox())!;
  await page.mouse.click(box.x + box.width - 250, box.y + 160);
  const graph = page.locator('[data-hit="element"]').filter({ has: page.locator('path[stroke-dasharray], path[stroke-linejoin="round"]') }).last();
  await expect(page.getByText('Graph on the diagram')).toBeVisible();
  await expect(graph).toBeVisible();
  // switch to a table: time column plus one value column
  await page.getByRole('radio', { name: 'Table' }).click();
  await expect(page.locator('svg.touch-none text', { hasText: /^Time$/ })).toBeVisible();
});

test('in a low window the tools and the panels leave the diagram its room', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 520 });
  const tools = page.getByRole('toolbar', { name: 'Tools' });
  const results = (await page.getByRole('tab', { name: 'Graph' }).boundingBox())!;
  // the column does not fit: the tools become a row at the top, all visible, above the results panel
  await expect
    .poll(async () => {
      const box = (await tools.boundingBox())!;
      return box.width / box.height;
    })
    .toBeGreaterThan(3);
  const tb = (await tools.boundingBox())!;
  expect(tb.y + tb.height).toBeLessThan(results.y);
  await expect(tools.getByRole('button', { name: 'Graph / table' })).toBeInViewport({ ratio: 1 });
  // the hint of a tool goes below the row
  await tools.getByRole('button', { name: 'Arrow (causal link)' }).click();
  const hint = (await page.getByText('Drag from a variable to another').boundingBox())!;
  expect(hint.y).toBeGreaterThan(tb.y + tb.height);
  // the results panel takes at most half of the editor
  expect((await page.locator('svg.touch-none').first().boundingBox())!.height).toBeGreaterThan(150);

  // high enough again: the column
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect
    .poll(async () => {
      const box = (await tools.boundingBox())!; // height and width of the same moment
      return box.height / box.width;
    })
    .toBeGreaterThan(3);
});
