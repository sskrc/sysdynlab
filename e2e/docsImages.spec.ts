import { expect, test, type Page } from '@playwright/test';
import { createProject, elementCenter, newUserPage } from './helpers';

/** Takes the pictures of the README again: DOCS_IMAGES=1 pnpm e2e e2e/docsImages.spec.ts */
test.skip(!process.env.DOCS_IMAGES, 'only to update docs/images');

const SIZE = { width: 1440, height: 860 };
const shot = async (page: Page, name: string) => {
  // toasts and tooltips are gone, the simulation is drawn
  await page.mouse.move(5, 500);
  await page.waitForTimeout(6000);
  await page.screenshot({ path: `docs/images/${name}.png` });
};
async function select(page: Page, name: string) {
  const p = await elementCenter(page, name);
  await page.mouse.click(p.x, p.y);
}
/** The first-time tour is not part of the pictures. */
async function noTour(page: Page) {
  await page.evaluate(() => localStorage.setItem('sdl-onboarding-done', '1'));
  await page.reload();
}

test('English editor and project list', async ({ browser }) => {
  const { ctx, page } = await newUserPage(browser, 'Alex Morgan');
  await page.setViewportSize(SIZE);
  await noTour(page);
  await createProject(page, 'Population with crowding', /Population/);
  await select(page, 'Population');
  await page.getByRole('button', { name: 'Live Tuning' }).first().click();
  await page.getByRole('tab', { name: 'Inspect' }).click();
  await shot(page, 'editor-en');
  await page.goto('/');
  await expect(page.getByText('Population with crowding').first()).toBeVisible();
  await shot(page, 'projects-en');
  await ctx.close();
});

test('Live Tuning in Japanese', async ({ browser }) => {
  const { ctx, page } = await newUserPage(browser, '山田 花子', 'ja-JP');
  await page.setViewportSize(SIZE);
  await noTour(page);
  await createProject(page, '感染症SIRモデル', /SIR/);
  await select(page, '感染者');
  await page.getByRole('tab', { name: 'ライブ調整' }).click();
  await shot(page, 'live-tuning-ja');
  await ctx.close();
});

test('loop analysis in the dark theme', async ({ browser }) => {
  const { ctx, page } = await newUserPage(browser, 'Alex Morgan');
  await page.setViewportSize(SIZE);
  await noTour(page);
  await page.evaluate(() => localStorage.setItem('sdl-theme', 'dark'));
  await page.reload();
  await createProject(page, 'SIR epidemic (Japanese)', /SIR/);
  await page.getByRole('button', { name: 'Live Tuning' }).first().click();
  await page.getByRole('tab', { name: 'Analysis' }).click();
  await page.getByRole('tab', { name: 'Loops' }).or(page.getByRole('button', { name: 'Loops' })).first().click();
  await page.getByText(/2 variables/).first().click();
  await shot(page, 'loops-dark');
  await ctx.close();
});
