import { expect, test, type Page } from '@playwright/test';
import { canvas, createProject, elementCenter, registerUser } from './helpers';

/** Current canvas zoom, read from the diagram's transform. */
async function canvasZoom(page: Page): Promise<number> {
  const t = await canvas(page).locator(':scope > g[transform]').getAttribute('transform');
  return Number(/scale\(([^)]+)\)/.exec(t ?? '')![1]);
}

/** A real touchpad pinch, as Chrome synthesizes it from the trackpad (ctrl+wheel events). */
async function touchpadPinch(page: Page, x: number, y: number, scaleFactor: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.synthesizePinchGesture', { x, y, scaleFactor, gestureSourceType: 'mouse' });
  await cdp.detach();
}

const pageScale = (page: Page) => page.evaluate(() => window.visualViewport?.scale ?? 1);

test.beforeEach(async ({ page }) => {
  await registerUser(page, 'Pinch');
  await createProject(page, 'Pinch', /Population|人口/);
});

test('a touchpad pinch on the canvas zooms the diagram as far as the fingers moved', async ({ page }) => {
  const box = (await canvas(page).boundingBox())!;
  const z0 = await canvasZoom(page);
  const p = await elementCenter(page, 'Population');
  await touchpadPinch(page, p.x, p.y, 2);
  await expect.poll(async () => (await canvasZoom(page)) / z0).toBeGreaterThan(1.8);
  expect((await canvasZoom(page)) / z0).toBeLessThan(2.2);
  expect(await pageScale(page)).toBe(1);
  // the diagram zooms around the fingers
  const q = await elementCenter(page, 'Population');
  expect(Math.hypot(q.x - p.x, q.y - p.y)).toBeLessThan(4);

  const z1 = await canvasZoom(page);
  await touchpadPinch(page, box.x + box.width / 2, box.y + box.height / 2, 0.5);
  await expect.poll(async () => (await canvasZoom(page)) / z1).toBeLessThan(0.56);
  expect((await canvasZoom(page)) / z1).toBeGreaterThan(0.45);
});

test('pinching on a slider zooms the diagram, not the page', async ({ page }) => {
  const thumb = page.locator('svg.touch-none ~ div').getByRole('slider', { name: 'carrying capacity' });
  const b = (await thumb.boundingBox())!;
  const z0 = await canvasZoom(page);
  await touchpadPinch(page, b.x + b.width / 2, b.y + b.height / 2, 1.5);
  await expect.poll(async () => (await canvasZoom(page)) / z0).toBeGreaterThan(1.3);
  expect(await pageScale(page)).toBe(1);
});

test('pinching outside the canvas does not zoom the page', async ({ page }) => {
  const bar = (await page.locator('header').first().boundingBox())!;
  await touchpadPinch(page, bar.x + bar.width / 2, bar.y + bar.height / 2, 2);
  await page.waitForTimeout(300);
  expect(await pageScale(page)).toBe(1);
});
