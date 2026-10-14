import { expect, test } from '@playwright/test';
import { registerUser } from './helpers';

test('register, log out and log in again', async ({ page }) => {
  const email = await registerUser(page, 'Auth User');
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible();

  await page.getByRole('button').filter({ hasText: 'AU' }).click();
  await page.getByRole('menuitem', { name: 'Log out' }).click();
  await page.waitForURL(/\/login/);

  await page.fill('#email', email);
  await page.fill('#password', 'wrong-password');
  await page.click('button[type=submit]');
  await expect(page.getByText('Wrong email or password.')).toBeVisible();

  await page.fill('#password', 'password123');
  await page.click('button[type=submit]');
  await page.waitForURL('/');
});

test('unauthenticated users are sent to the login page', async ({ page }) => {
  await page.goto('/p/does-not-matter');
  await page.waitForURL(/\/login\?returnTo=/);
});

test('UI can be switched to Japanese', async ({ page }) => {
  await registerUser(page, 'Lang User');
  await page.getByRole('button', { name: 'Language' }).click();
  await page.getByRole('menuitem', { name: '日本語' }).click();
  await expect(page.getByRole('heading', { name: 'プロジェクト' })).toBeVisible();
});
