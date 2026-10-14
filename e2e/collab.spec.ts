import { expect, test } from '@playwright/test';
import { canvas, createProject, newUserPage } from './helpers';

test('two users edit the same model in real time; viewers are read-only', async ({ browser }) => {
  const alice = await newUserPage(browser, 'Alice');
  const bob = await newUserPage(browser, 'Bob', 'ja-JP');
  const carol = await newUserPage(browser, 'Carol');

  await createProject(alice.page, 'Shared', /Teacup|ティーカップ/);
  await alice.page.getByRole('button', { name: /^Share$/ }).click();
  await alice.page.locator('input[type=email]').fill(bob.email);
  await alice.page.getByRole('button', { name: /^Invite$/ }).click();
  await expect(alice.page.getByText(bob.email)).toBeVisible();
  // carol joins as viewer through an invitation link
  await alice.page.getByText('Anyone with the link joins as').locator('..').getByRole('combobox').click();
  await alice.page.getByRole('option', { name: 'Viewer' }).click();
  await alice.page.getByRole('button', { name: /Create & copy link/ }).click();
  const link = await alice.page.locator('code').first().textContent();
  await alice.page.keyboard.press('Escape');

  const url = alice.page.url();
  await bob.page.goto(url);
  await expect(canvas(bob.page)).toBeVisible();

  // Bob adds a variable, Alice sees it
  const box = (await canvas(bob.page).boundingBox())!;
  await bob.page.keyboard.press('a');
  await bob.page.mouse.click(box.x + 150, box.y + 120);
  await bob.page.keyboard.type('共同編集テスト');
  await bob.page.keyboard.press('Enter');
  await expect(alice.page.locator('[data-name="共同編集テスト"]')).toBeVisible();

  // presence: Alice sees Bob's avatar
  await expect(alice.page.locator('header').getByTitle('Bob')).toBeVisible();

  // Carol accepts the viewer invitation and cannot edit
  await carol.page.goto(link!.replace(/^https?:\/\/[^/]+/, ''));
  await carol.page.getByRole('button', { name: 'Accept invitation' }).click();
  await carol.page.waitForURL(/\/p\//);
  await expect(carol.page.getByText('View only')).toBeVisible();
  await expect(carol.page.getByRole('button', { name: 'Stock (level)' })).toHaveCount(0);

  await alice.ctx.close();
  await bob.ctx.close();
  await carol.ctx.close();
});
