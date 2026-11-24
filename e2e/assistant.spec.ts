import { expect, test, type Page } from '@playwright/test';
import { createProject, elementCenter, registerUser } from './helpers';

/**
 * The optional AI features (assistant and equation predictions). The test server talks to a
 * stand-in AI-Router (e2e/fakeAiRouter.ts) whose answers each test scripts.
 */
const FAKE = 'http://127.0.0.1:4180';

interface Reply {
  text?: string[];
  reasoning?: string;
  toolCalls?: { id: string; name: string; arguments: unknown }[];
  error?: { status: number; code: string };
  wait?: boolean;
  delay?: number;
}

async function script(page: Page, replies: Reply[], completions: string[] = ['']) {
  const res = await page.request.post(`${FAKE}/__script`, { data: { replies, completions } });
  expect(res.ok()).toBe(true);
}

async function sentRequests(page: Page): Promise<{ model?: string; messages: { role: string; content: string | null }[]; tools?: { function: { name: string } }[] }[]> {
  return (await page.request.get(`${FAKE}/__requests`)).json();
}

const AI = !process.env.E2E_NO_AI;

test.describe('without an AI-Router', () => {
  test.skip(AI, 'run with E2E_NO_AI=1');

  test('the editor shows nothing of the AI features and never asks for them', async ({ page }) => {
    const aiRequests: string[] = [];
    page.on('request', (r) => {
      if (new URL(r.url()).pathname.startsWith('/api/ai/')) aiRequests.push(r.url());
    });
    await registerUser(page, 'NoAI');
    await createProject(page, 'No AI', /Population|人口/);
    await expect(page.getByTestId('python-button')).toBeVisible();
    await expect(page.getByTestId('ai-button')).toHaveCount(0);
    await expect(page.getByTestId('ai-tab')).toHaveCount(0);
    const p = await elementCenter(page, 'deaths');
    await page.mouse.click(p.x, p.y);
    await page.locator('.cm-content').first().click();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(1200);
    await expect(page.getByTestId('ai-ghost')).toHaveCount(0);
    expect(aiRequests).toEqual([]);
  });
});

test.describe('with an AI-Router', () => {
  test.skip(!AI, 'the AI features are off (E2E_NO_AI)');

  test.afterEach(async ({ page }) => {
    // the other tests get the defaults back
    await script(page, [{ text: ['OK'] }], ['']);
  });

  test('the assistant changes the open model, and the change can be undone', async ({ page }) => {
    await registerUser(page, 'Assistant');
    await createProject(page, 'Assisted', /Population|人口/);
    await script(page, [
      {
        reasoning: 'The user wants a migration flow.',
        toolCalls: [
          {
            id: 'call_1',
            name: 'edit_model',
            arguments: { ops: [{ op: 'addVariable', name: 'immigration', kind: 'flow', to: 'Population', equation: '5', units: 'people/Year' }] },
          },
        ],
      },
      { text: ['I added the flow **immigration**', ' into Population.'] },
    ]);

    await page.getByTestId('ai-button').click();
    const panel = page.getByTestId('ai-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Model: Gemma 4');
    await panel.getByRole('textbox').fill('Add immigration into the population');
    await panel.getByRole('textbox').press('Enter');

    await expect(panel.getByTestId('ai-user')).toHaveText('Add immigration into the population');
    const tool = panel.getByTestId('ai-tool');
    await expect(tool).toContainText('Changed the model');
    await expect(tool).toContainText('addVariable immigration');
    await expect(panel.getByTestId('ai-answer').last()).toContainText('I added the flow immigration into Population.');
    await expect(panel.locator('strong', { hasText: 'immigration' })).toBeVisible();
    // the flow is in the diagram, drawn into the stock
    await expect(page.locator('[data-name="immigration"]')).toBeVisible();

    const [first, second] = await sentRequests(page);
    expect(first!.messages[0]!.content).toContain('- Population (stock');
    expect(first!.tools!.map((t) => t.function.name)).toContain('edit_model');
    const result = second!.messages.at(-1)!;
    expect(result.role).toBe('tool');
    expect(JSON.parse(result.content!)).toMatchObject({ changed: true, results: [{ op: 'addVariable', name: 'immigration' }], diagnosis: { ok: true } });

    await tool.getByRole('button', { name: 'Undo' }).click();
    await expect(tool).toContainText('Undone');
    await expect(page.locator('[data-name="immigration"]')).toHaveCount(0);
  });

  test('the user picks the model of the assistant, and the pick is remembered', async ({ page }) => {
    await registerUser(page, 'Picker');
    await createProject(page, 'Picked model');
    await script(page, [{ text: ['Hi from small'] }]);

    await page.getByTestId('ai-button').click();
    const panel = page.getByTestId('ai-panel');
    await expect(panel).toContainText('Model: Gemma 4');
    await panel.getByTestId('ai-model-picker').click();
    const menu = page.getByRole('menu');
    // the server's choice, and every model of the AI-Router, for the assistant and the predictions
    await expect(menu.getByRole('menuitemradio', { name: 'Automatic (Gemma 4)' })).toHaveCount(2);
    await expect(menu.getByRole('menuitemradio', { name: 'Small' })).toHaveCount(2);
    await menu.getByRole('menuitemradio', { name: 'Small' }).first().click();
    await expect(panel).toContainText('Model: Small');

    await panel.getByRole('textbox').fill('hello');
    await panel.getByRole('textbox').press('Enter');
    await expect(panel.getByTestId('ai-answer').last()).toContainText('Hi from small');
    expect((await sentRequests(page)).at(-1)!.model).toBe('small');

    await page.reload();
    await page.getByTestId('ai-button').click();
    await expect(page.getByTestId('ai-panel')).toContainText('Model: Small');
  });

  test('the assistant reports a busy AI, and a stop keeps what was written', async ({ page }) => {
    await registerUser(page, 'Busy');
    await createProject(page, 'Busy AI');
    await script(page, [{ error: { status: 429, code: 'too_many_running' } }, { text: Array.from({ length: 300 }, (_, i) => `word${i} `) }]);
    await page.getByTestId('ai-button').click();
    const panel = page.getByTestId('ai-panel');
    // a suggested question sends itself
    await panel.getByRole('button', { name: 'Explain this model' }).click();
    await expect(panel.getByTestId('ai-error')).toHaveText('The AI is busy. Try again in a moment.');

    await panel.getByRole('textbox').fill('Write a lot');
    await panel.getByRole('button', { name: 'Send' }).click();
    await expect(panel.getByTestId('ai-answer').last()).toContainText('word3');
    await panel.getByRole('button', { name: 'Stop' }).click();
    await expect(panel.getByRole('button', { name: 'Send' })).toBeVisible();
    await expect(panel.getByTestId('ai-answer').last()).not.toContainText('word299');
  });

  test('equations are predicted while typing: Tab takes the prediction, Esc hides it', async ({ page }) => {
    await registerUser(page, 'Predict');
    await createProject(page, 'Predicted', /Population|人口/);
    await script(page, [{ text: ['OK'] }], ['deaths = Population / average lifetime']);

    const p = await elementCenter(page, 'deaths');
    await page.mouse.click(p.x, p.y);
    const editor = page.locator('.cm-content').first();
    await editor.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
    const ghost = page.getByTestId('ai-ghost');
    await expect(ghost).toContainText('Population / average lifetime');
    // nothing is in the equation until it is taken
    await page.keyboard.press('Escape');
    await expect(ghost).toHaveCount(0);

    // typing the start of the prediction shows the rest (once the list of names is closed)
    await script(page, [{ text: ['OK'] }], ['Population / average lifetime']);
    await page.keyboard.type('Population /');
    await expect(ghost).toContainText(/^ average lifetime/);
    await page.keyboard.press('Tab');
    await expect(ghost).toHaveCount(0);
    await expect(editor).toHaveText('Population / average lifetime');
    await page.keyboard.press('Control+Enter');

    const [req] = (await (await page.request.get(`${FAKE}/__requests`)).json()) as { messages: { content: string }[] }[];
    expect(req!.messages[1]!.content).toContain('Arrows into it come from: "average lifetime", "Population"');
    expect(req!.messages[1]!.content).toContain('The user has typed: Population /');

    // a prediction with a name the model does not have is not shown
    await script(page, [{ text: ['OK'] }], ['Population * life expectancy']);
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('Population *');
    await expect.poll(async () => (await sentRequests(page)).length).toBeGreaterThan(0);
    await page.waitForTimeout(300);
    await expect(ghost).toHaveCount(0);

    // predictions can be turned off
    await page.getByTestId('ai-button').click();
    await page.getByTestId('ai-panel').getByRole('switch', { name: 'Predict equations' }).click();
    await script(page, [{ text: ['OK'] }], ['Population / average lifetime']);
    await page.mouse.click(p.x, p.y);
    await page.getByTestId('ai-tab').click();
    await page.getByRole('tab', { name: 'Inspect' }).click();
    await page.locator('.cm-content').first().click();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(1000);
    await expect(ghost).toHaveCount(0);
    expect(await sentRequests(page)).toHaveLength(0);
  });
});
