import { devices, expect, test, type CDPSession, type Page } from '@playwright/test';
import { canvas, createProject, elementCenter, registerUser } from './helpers';

// a phone: small screen, touch, mobile browser (Chrome on Android)
const { defaultBrowserType: _browser, ...phone } = devices['Pixel 7'];
test.use({ ...phone, locale: 'en-US' });

type Pt = { x: number; y: number };

/** Several fingers at once (Playwright's touchscreen has only one). */
class Fingers {
  private constructor(private cdp: CDPSession) {}
  static async of(page: Page) {
    return new Fingers(await page.context().newCDPSession(page));
  }
  private send(type: 'touchStart' | 'touchMove' | 'touchEnd', points: Pt[]) {
    return this.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ x: p.x, y: p.y, id })) });
  }
  down(...points: Pt[]) {
    return this.send('touchStart', points);
  }
  async move(from: Pt[], to: Pt[], steps = 8) {
    for (let i = 1; i <= steps; i++) {
      await this.send('touchMove', from.map((a, k) => ({ x: a.x + ((to[k].x - a.x) * i) / steps, y: a.y + ((to[k].y - a.y) * i) / steps })));
    }
  }
  up() {
    return this.send('touchEnd', []);
  }
}

async function canvasZoom(page: Page): Promise<number> {
  const t = await canvas(page).locator(':scope > g[transform]').getAttribute('transform');
  return Number(/scale\(([^)]+)\)/.exec(t ?? '')![1]);
}

/** A point of the canvas with nothing on it (above the diagram, left of the zoom buttons). */
async function emptySpot(page: Page): Promise<Pt> {
  const box = (await canvas(page).boundingBox())!;
  return { x: box.x + 40, y: box.y + 90 };
}

const fitsWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test.beforeEach(async ({ page }) => {
  await registerUser(page, 'Phone');
  // the tour is tested on large screens
  await page.evaluate(() => localStorage.setItem('sdl-onboarding-done', '1'));
});

test('a phone shows the diagram on the whole screen, the tools along the bottom and the panels as sheets', async ({ page }) => {
  expect(await fitsWidth(page)).toBe(true);
  await createProject(page, 'Phone', /Population|人口/);
  expect(await fitsWidth(page)).toBe(true);

  const tools = page.getByRole('toolbar', { name: 'Tools' });
  const tb = (await tools.boundingBox())!;
  const cb = (await canvas(page).boundingBox())!;
  expect(tb.width).toBeGreaterThan(tb.height);
  expect(cb.y + cb.height - (tb.y + tb.height)).toBeLessThan(20);
  // nothing next to the diagram
  expect(cb.width).toBeGreaterThan(page.viewportSize()!.width - 2);
  await expect(page.getByTestId('sheet')).toHaveCount(0);

  // one sheet at a time
  await page.getByRole('button', { name: 'Results', exact: true }).tap();
  await expect(page.getByTestId('sheet').getByRole('tab', { name: 'Graph' })).toBeVisible();
  await page.getByRole('button', { name: 'Details', exact: true }).tap();
  await expect(page.getByTestId('sheet')).toHaveCount(1);
  await expect(page.getByTestId('sheet').getByRole('tab', { name: 'Inspect' })).toBeVisible();
  await page.getByRole('button', { name: 'Close the panel' }).tap();
  await expect(page.getByTestId('sheet')).toHaveCount(0);

  // what does not fit in the top bar is in its menu
  await page.getByRole('banner').getByRole('button', { name: 'More' }).tap();
  await expect(page.getByRole('menuitem', { name: 'Share' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Simulation settings' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Simulation settings' }).tap();
  await expect(page.getByRole('dialog', { name: 'Simulation settings' })).toBeVisible();
});

test('two fingers zoom the diagram around them, one finger on empty space drags it', async ({ page }) => {
  await createProject(page, 'Pinch', /Population|人口/);
  const fingers = await Fingers.of(page);
  const z0 = await canvasZoom(page);
  // the stock's box: its mini graph may appear meanwhile
  const stock = page.locator('[data-name="Population"] > rect').first();
  const center = async () => {
    const r = (await stock.boundingBox())!;
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  const p = await center();
  const a = { x: p.x - 40, y: p.y };
  const b = { x: p.x + 40, y: p.y };
  await fingers.down(a, b);
  await fingers.move([a, b], [{ x: p.x - 80, y: p.y }, { x: p.x + 80, y: p.y }]);
  await fingers.up();
  expect((await canvasZoom(page)) / z0).toBeGreaterThan(1.9);
  expect((await canvasZoom(page)) / z0).toBeLessThan(2.1);
  const q = await center();
  expect(Math.hypot(q.x - p.x, q.y - p.y)).toBeLessThan(4);
  // the diagram zoomed, not the page; and the pinch did not select or move anything
  expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);
  await expect(page.getByTestId('selection-bar')).toHaveCount(0);

  const s = await emptySpot(page);
  await fingers.down(s);
  await fingers.move([s], [{ x: s.x + 60, y: s.y + 100 }]);
  await fingers.up();
  const r = await center();
  expect(Math.abs(r.x - q.x - 60)).toBeLessThan(2);
  expect(Math.abs(r.y - q.y - 100)).toBeLessThan(2);
});

test('a tap selects, the selection bar edits and deletes, holding a finger opens the context menu', async ({ page }) => {
  await createProject(page, 'Tap', /Population|人口/);
  const p = await elementCenter(page, 'Population');
  await page.touchscreen.tap(p.x, p.y);
  const bar = page.getByTestId('selection-bar');
  await bar.getByRole('button', { name: 'Edit' }).tap();
  await expect(page.getByTestId('sheet').getByRole('textbox').first()).toHaveValue('Population');
  // the selected element stays in sight above the sheet
  const sheetTop = (await page.getByTestId('sheet').boundingBox())!.y;
  expect((await elementCenter(page, 'Population')).y).toBeLessThan(sheetTop);
  await page.getByRole('button', { name: 'Close the panel' }).tap();

  // holding a finger: the menu, and lifting it chooses nothing
  const fingers = await Fingers.of(page);
  const c = await elementCenter(page, 'crowding');
  await fingers.down(c);
  await page.waitForTimeout(700);
  await fingers.up();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
  await page.waitForTimeout(300);
  await expect(menu).toBeVisible();
  const mb = (await menu.boundingBox())!;
  expect(mb.x + mb.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(mb.y + mb.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await menu.getByRole('menuitem', { name: 'Show graph' }).tap();
  await expect(page.getByTestId('sheet').getByRole('tab', { name: 'Graph', selected: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close the panel' }).tap();

  // a finger a little next to an element still hits it
  const d = (await page.locator('[data-name="average lifetime"]').boundingBox())!;
  await page.touchscreen.tap(d.x + d.width + 8, d.y + d.height / 2);
  await bar.getByRole('button', { name: 'Delete' }).tap();
  await expect(page.locator('[data-name="average lifetime"]')).toHaveCount(0);
});

test('a tool places on a tap, a double tap renames, and holding still on empty space selects an area', async ({ page }) => {
  await createProject(page, 'Build');
  const fingers = await Fingers.of(page);
  const box = (await canvas(page).boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 3 };
  await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Stock' }).tap();
  await page.touchscreen.tap(at.x, at.y);
  await page.locator('textarea').fill('Inventory');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-name="Inventory"]')).toBeVisible();

  // a tap on empty space deselects; a double tap on the stock renames it
  await page.touchscreen.tap(at.x, at.y + 120);
  await expect(page.getByTestId('selection-bar')).toHaveCount(0);
  const s = await elementCenter(page, 'Inventory');
  await page.touchscreen.tap(s.x, s.y);
  await page.touchscreen.tap(s.x, s.y);
  await expect(page.locator('textarea')).toBeVisible();
  await page.keyboard.press('Escape');

  // hold, then drag: an area
  const from = { x: s.x - 90, y: s.y - 70 };
  await fingers.down(from);
  await page.waitForTimeout(700);
  await fingers.move([from], [{ x: s.x + 90, y: s.y + 70 }]);
  await fingers.up();
  await expect(page.getByTestId('selection-bar').getByRole('button', { name: 'Edit' })).toBeVisible();
  expect(await page.locator('[data-name="Inventory"]').count()).toBe(1);
});

test('a phone on its side opens the diagram alone, and the panels next to it', async ({ page }) => {
  await page.setViewportSize({ width: 863, height: 360 });
  await createProject(page, 'Side', /Population|人口/);
  await expect(page.getByTestId('sheet')).toHaveCount(0);
  // the diagram is fitted into the room it has, not shown tiny
  expect(await canvasZoom(page)).toBeGreaterThan(0.4);
  const before = (await canvas(page).boundingBox())!;

  await page.getByRole('button', { name: 'Details', exact: true }).tap();
  const sheet = (await page.getByTestId('sheet').boundingBox())!;
  const after = (await canvas(page).boundingBox())!;
  expect(sheet.x).toBeGreaterThanOrEqual(after.x + after.width - 1);
  expect(after.height).toBe(before.height);
  expect(after.width).toBeGreaterThan(before.width * 0.4);
  await expect(page.getByTestId('sheet').getByRole('tab', { name: 'Inspect' })).toBeVisible();
});
