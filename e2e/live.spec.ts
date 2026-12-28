import { expect, test, type Page } from '@playwright/test';
import { createProject, newUserPage } from './helpers';

/** Calls the API from the page (same origin, with the page's session cookie and proof, like the app). */
async function apiCall(page: Page, method: string, url: string, body?: unknown) {
  return page.evaluate(
    async ({ method, url, body }) => {
      const proof = decodeURIComponent(/(?:^|;\s*)sdl_csrf=([^;]*)/.exec(document.cookie)?.[1] ?? '');
      const res = await fetch(url, {
        method,
        headers: { 'x-sdl-csrf': proof, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, json: await res.json().catch(() => null) };
    },
    { method, url, body },
  );
}

const projectId = (page: Page) => new URL(page.url()).pathname.split('/').pop()!;
const diagramSlider = (page: Page, name: string) => page.locator('svg.touch-none ~ div').getByRole('slider', { name });

test('a project shared with you appears in your list right away', async ({ browser }) => {
  const alice = await newUserPage(browser, 'Alice');
  const bob = await newUserPage(browser, 'Bob');
  await expect(bob.page.getByRole('heading', { name: 'Projects' })).toBeVisible();

  await createProject(alice.page, 'Live share', /Teacup/);
  await alice.page.getByRole('button', { name: /^Share$/ }).click();
  await alice.page.locator('input[type=email]').fill(bob.email);
  await alice.page.getByRole('button', { name: /^Invite$/ }).click();

  // no reload: the card shows up (highlighted) and Bob is told who shared it
  const card = bob.page.locator('[data-arrived]', { hasText: 'Live share' });
  await expect(card).toBeVisible();
  await expect(bob.page.getByText('Alice shared “Live share” with you')).toBeVisible();

  // renaming shows up too
  const id = projectId(alice.page);
  await apiCall(alice.page, 'PATCH', `/api/projects/${id}`, { name: 'Live share (renamed)' });
  await expect(bob.page.getByRole('heading', { name: 'Live share (renamed)' })).toBeVisible();

  // and so does losing access
  const me = await apiCall(bob.page, 'GET', '/api/auth/me');
  await apiCall(alice.page, 'DELETE', `/api/projects/${id}/members/${me.json.user.id}`);
  await expect(bob.page.getByText('Alice removed you from “Live share (renamed)”')).toBeVisible();
  await expect(bob.page.getByRole('heading', { name: 'Live share (renamed)' })).toHaveCount(0);

  await alice.ctx.close();
  await bob.ctx.close();
});

test('Live Tuning slider values are shared with collaborators', async ({ browser }) => {
  const alice = await newUserPage(browser, 'Alice');
  const bob = await newUserPage(browser, 'Bob');
  const carol = await newUserPage(browser, 'Carol');
  await createProject(alice.page, 'Shared sliders', /Population/);
  const id = projectId(alice.page);
  expect((await apiCall(alice.page, 'POST', `/api/projects/${id}/members`, { email: bob.email, role: 'editor' })).status).toBe(200);
  expect((await apiCall(alice.page, 'POST', `/api/projects/${id}/members`, { email: carol.email, role: 'viewer' })).status).toBe(200);
  await bob.page.goto(`/p/${id}`);
  await carol.page.goto(`/p/${id}`);

  const aliceThumb = diagramSlider(alice.page, 'carrying capacity');
  const bobThumb = diagramSlider(bob.page, 'carrying capacity');
  const carolThumb = diagramSlider(carol.page, 'carrying capacity');
  await expect(bobThumb).toBeVisible();
  await expect(carolThumb).toBeVisible();
  const max = (await aliceThumb.getAttribute('aria-valuemax'))!;
  const min = (await aliceThumb.getAttribute('aria-valuemin'))!;

  // Alice moves a slider: Bob and the viewer Carol follow
  await aliceThumb.focus();
  await alice.page.keyboard.press('End');
  await expect(bobThumb).toHaveAttribute('aria-valuenow', max);
  await expect(carolThumb).toHaveAttribute('aria-valuenow', max);

  // while Alice drags, the others see who is moving the slider
  const box = (await aliceThumb.boundingBox())!;
  await alice.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await alice.page.mouse.down();
  await alice.page.mouse.move(box.x - 20, box.y + box.height / 2, { steps: 4 });
  const bobPill = bobThumb.locator('xpath=ancestor::div[contains(@class,"rounded-full")][1]');
  await expect(bobPill.getByText('Alice', { exact: true })).toBeVisible();
  await alice.page.mouse.up();
  await expect(bobPill.getByText('Alice', { exact: true })).toHaveCount(0);
  const dragged = (await aliceThumb.getAttribute('aria-valuenow'))!;
  await expect(bobThumb).toHaveAttribute('aria-valuenow', dragged);

  // viewers cannot move shared sliders
  await expect(carolThumb).toHaveAttribute('data-disabled', '');

  // Bob turns sharing off: his values become his own
  await bob.page.getByRole('tab', { name: 'Live Tuning' }).click();
  await bob.page.getByText('Share with collaborators').click();
  await expect(bob.page.getByText('Your slider values are your own')).toBeVisible();
  await bobThumb.focus();
  await bob.page.keyboard.press('Home');
  await expect(bobThumb).toHaveAttribute('aria-valuenow', min);
  await expect(aliceThumb).toHaveAttribute('aria-valuenow', dragged);
  await expect(carolThumb).toHaveAttribute('aria-valuenow', dragged);

  await alice.ctx.close();
  await bob.ctx.close();
  await carol.ctx.close();
});

test('a renamed project gets its new name in every open editor', async ({ browser }) => {
  const alice = await newUserPage(browser, 'Alice');
  const bob = await newUserPage(browser, 'Bob');
  const carol = await newUserPage(browser, 'Carol');
  await createProject(alice.page, 'Old name', /Teacup/);
  const id = projectId(alice.page);
  await apiCall(alice.page, 'POST', `/api/projects/${id}/members`, { email: bob.email, role: 'editor' });
  await apiCall(alice.page, 'POST', `/api/projects/${id}/members`, { email: carol.email, role: 'viewer' });
  // Carol's event stream is blocked (e.g. by a proxy): the editor still learns about it
  await carol.page.route('**/api/events', (route) => route.abort());
  await bob.page.goto(`/p/${id}`);
  await carol.page.goto(`/p/${id}`);
  const title = (page: Page, name: string) => page.locator('header').getByRole('button', { name, exact: true });
  await expect(title(bob.page, 'Old name')).toBeVisible();
  await expect(title(carol.page, 'Old name')).toBeVisible();

  await title(alice.page, 'Old name').click();
  await alice.page.keyboard.press('ControlOrMeta+A');
  await alice.page.keyboard.type('New name');
  await alice.page.keyboard.press('Enter');
  await expect(title(alice.page, 'New name')).toBeVisible();
  await expect(title(bob.page, 'New name')).toBeVisible();
  await expect(title(carol.page, 'New name')).toBeVisible();

  await alice.ctx.close();
  await bob.ctx.close();
  await carol.ctx.close();
});
