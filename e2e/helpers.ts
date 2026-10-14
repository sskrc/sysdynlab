import { expect, type Browser, type Page } from '@playwright/test';

let seq = 0;

export async function registerUser(page: Page, name = 'Tester'): Promise<string> {
  const email = `${name.toLowerCase().replace(/\W/g, '')}${Date.now()}${seq++}@example.com`;
  await page.goto('/register');
  await page.fill('#name', name);
  await page.fill('#email', email);
  await page.fill('#password', 'password123');
  await page.click('button[type=submit]');
  await page.waitForURL('/');
  return email;
}

export async function newUserPage(browser: Browser, name: string, locale = 'en-US') {
  const ctx = await browser.newContext({ locale });
  const page = await ctx.newPage();
  const email = await registerUser(page, name);
  return { ctx, page, email };
}

export async function createProject(page: Page, name: string, template?: RegExp): Promise<void> {
  await page.getByRole('button', { name: /New model|新しいモデル/ }).first().click();
  await page.locator('input[data-autofocus]').fill(name);
  if (template) await page.locator('button', { hasText: template }).first().click();
  await page.getByRole('button', { name: /^(Create|作成)$/ }).click();
  await page.waitForURL(/\/p\//);
  await expect(page.locator('svg.touch-none')).toBeVisible();
}

export function canvas(page: Page) {
  return page.locator('svg.touch-none').first();
}

/** Screen center of the diagram element whose text is `text`. */
export async function elementCenter(page: Page, text: string): Promise<{ x: number; y: number }> {
  const el = page.locator(`[data-name="${text}"]`).first();
  await expect(el).toBeVisible();
  const box = (await el.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Selects a variable on the canvas and replaces the text of the n-th equation editor. */
export async function setEquation(page: Page, varText: string, equation: string, editorIndex = 0): Promise<void> {
  const p = await elementCenter(page, varText);
  await page.mouse.click(p.x, p.y);
  const cm = page.locator('.cm-content').nth(editorIndex);
  await cm.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type(equation);
  await page.keyboard.press('Control+Enter');
}
