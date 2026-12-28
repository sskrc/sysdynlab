import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SysDynLabApp } from '../src/app';
import { capModelText, cleanSuggestion } from '../src/ai/prompts';
import { fitConversation } from '../src/ai/routes';
import { chatEvents, type ChatMessage } from '../src/ai/router';
import { loadConfig } from '../src/config';
import { as, createTestApp, proofHeaders, registerUser, testConfig, type TestUser } from './helpers';
import { startFakeRouter, type FakeRouter } from './fakeAiRouter';

let router: FakeRouter;
let server: SysDynLabApp;
let alice: TestUser;
let bob: TestUser;
let carol: TestUser;
let projectId: string;

const context = { model: 'Variables (1):\n- Population (stock, people) = births; initial 100', view: 'View 1', selection: ['Population'], language: 'ja' as const };

function events(body: string): Record<string, unknown>[] {
  return body
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

beforeAll(async () => {
  router = await startFakeRouter();
  server = await createTestApp({ AI_ROUTER_URL: `${router.url}/`, AI_ROUTER_TOKEN: router.token });
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  alice = await registerUser(server.app, 'Alice');
  bob = await registerUser(server.app, 'Bob');
  carol = await registerUser(server.app, 'Carol');
  projectId = (await as(server.app, alice).post('/api/projects', { name: 'Model' })).json().project.id;
  await as(server.app, alice).post(`/api/projects/${projectId}/members`, { email: bob.email, role: 'viewer' });
});

afterAll(async () => {
  await server?.close();
  await router?.close();
});

beforeEach(() => {
  router.requests.length = 0;
  router.replies = [{ text: ['Hello'] }];
  router.completions = [''];
});

describe('configuration', () => {
  it('needs both the URL and the token', () => {
    expect(() => testConfig({ AI_ROUTER_URL: 'http://x' })).toThrow(/AI_ROUTER_URL and AI_ROUTER_TOKEN/);
    expect(() => testConfig({ AI_ROUTER_TOKEN: 'air_x' })).toThrow(/AI_ROUTER_URL and AI_ROUTER_TOKEN/);
    expect(() => testConfig({ AI_ROUTER_URL: 'ftp://x', AI_ROUTER_TOKEN: 'air_x' })).toThrow(/http/);
    expect(testConfig().ai).toBeUndefined();
    expect(testConfig({ AI_ROUTER_URL: 'http://x:1/', AI_ROUTER_TOKEN: 'air_x', AI_SUGGEST: 'off' }).ai).toEqual({
      url: 'http://x:1',
      token: 'air_x',
      suggest: false,
      requestsPerHour: 3000,
    });
  });

  it('warns when anyone can sign up and use the AI', () => {
    const load = (extra: Record<string, string>) => {
      const warnings: string[] = [];
      loadConfig({ NODE_ENV: 'test', SESSION_SECRET: 'test-secret-test-secret-test-secret-0123', ...extra }, (m) => warnings.push(m));
      return warnings.filter((w) => w.includes('AUTH_REGISTRATION'));
    };
    const ai = { AI_ROUTER_URL: 'http://x:1', AI_ROUTER_TOKEN: 'air_x' };
    expect(load(ai)).toHaveLength(1);
    expect(load({ ...ai, AUTH_REGISTRATION: 'false' })).toHaveLength(0);
    expect(load({})).toHaveLength(0);
  });

  it('caps the requests of all users together', async () => {
    const capped = await createTestApp({ AI_ROUTER_URL: router.url, AI_ROUTER_TOKEN: router.token, AI_REQUESTS_PER_HOUR: '2' });
    try {
      const [u, v] = [await registerUser(capped.app, 'Gus'), await registerUser(capped.app, 'Hal')];
      const project = async (w: TestUser) => (await as(capped.app, w).post('/api/projects', { name: 'M' })).json().project.id as string;
      const [pu, pv] = [await project(u), await project(v)];
      const suggest = (w: TestUser, id: string) =>
        as(capped.app, w).post('/api/ai/suggest', { projectId: id, field: 'equation', variable: { name: 'x', kind: 'aux', inputs: [] }, text: '', model: '' });
      // requests the server refuses anyway do not count
      expect((await suggest(v, pu)).statusCode).toBe(404);
      expect((await suggest(u, pu)).statusCode).toBe(200);
      expect((await as(capped.app, v).post('/api/ai/chat', { projectId: pv, messages: [{ role: 'user', content: 'hi' }], context })).statusCode).toBe(200);
      const over = await suggest(v, pv);
      expect(over.statusCode).toBe(429);
      expect(over.json().error.code).toBe('ai_quota');
    } finally {
      await capped.close();
    }
  });

  it('without an AI-Router there are no AI features', async () => {
    const plain = await createTestApp();
    try {
      expect((await plain.app.inject({ method: 'GET', url: '/api/auth/config' })).json().ai).toBeNull();
      const u = await registerUser(plain.app, 'Dave');
      expect((await as(plain.app, u).get('/api/ai/status')).statusCode).toBe(404);
      expect((await as(plain.app, u).post('/api/ai/chat', {})).statusCode).toBe(404);
    } finally {
      await plain.close();
    }
  });

  it('tells the browser that the AI features exist, and which model answers', async () => {
    expect((await server.app.inject({ method: 'GET', url: '/api/auth/config' })).json().ai).toEqual({ suggest: true });
    const status = (await as(server.app, alice).get('/api/ai/status')).json();
    // the first model that can call tools
    const gemma = { id: 'gemma', label: 'Gemma 4', state: 'up', external: false };
    expect(status).toEqual({
      available: true,
      model: gemma,
      suggestModel: gemma,
      // every model the user may pick instead
      models: [{ id: 'small', label: 'Small', state: 'up', external: false }, gemma],
      suggest: true,
    });
    expect((await as(server.app, null).get('/api/ai/status')).statusCode).toBe(401);
  });
});

describe('assistant', () => {
  const chat = (user: TestUser | null, body: unknown) => as(server.app, user).post('/api/ai/chat', body);

  it('streams the answer and sends the model, the tools and the user to the AI-Router', async () => {
    router.replies = [{ text: ['こん', 'にちは'], reasoning: 'thinking', wait: true }];
    const res = await chat(alice, { projectId, messages: [{ role: 'user', content: 'こんにちは' }], context });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/x-ndjson');
    const ev = events(res.body);
    expect(ev).toEqual([
      { type: 'wait', stage: 'queue', ahead: 2, done: false },
      { type: 'wait', stage: 'queue', done: true },
      { type: 'reasoning', delta: 'thinking' },
      { type: 'text', delta: 'こん' },
      { type: 'text', delta: 'にちは' },
      { type: 'done', finish: 'stop' },
    ]);
    const req = router.requests.find((r) => r.path === '/v1/chat/completions')!;
    expect(req.headers['x-ai-end-user']).toBe(alice.id);
    expect(req.headers['x-ai-priority']).toBe('interactive');
    expect(req.headers['x-ai-wait-events']).toBe('1');
    expect(req.headers.origin).toBeUndefined();
    expect(req.body.model).toBe('gemma');
    expect(req.body.stream).toBe(true);
    const messages = req.body.messages as { role: string; content: string }[];
    expect(messages[0]!.role).toBe('system');
    expect(messages[0]!.content).toContain('Population (stock, people)');
    expect(messages[0]!.content).toContain('Answer in Japanese');
    expect(messages[0]!.content).toContain('"View 1"');
    expect(messages.slice(1)).toEqual([{ role: 'user', content: 'こんにちは' }]);
    const tools = (req.body.tools as { function: { name: string } }[]).map((t) => t.function.name);
    expect(tools).toEqual(['get_variables', 'edit_model', 'simulate', 'analyze_loops', 'list_functions']);
  });

  it('answers with the model the user picked, and refuses one the AI-Router does not offer', async () => {
    const res = await chat(alice, { projectId, aiModel: 'small', messages: [{ role: 'user', content: 'hi' }], context });
    expect(res.statusCode).toBe(200);
    expect(router.requests.find((r) => r.path === '/v1/chat/completions')!.body.model).toBe('small');
    const bad = await chat(alice, { projectId, aiModel: 'nope', messages: [{ role: 'user', content: 'hi' }], context });
    expect(bad.statusCode).toBe(503);
    expect(bad.json().error.code).toBe('ai_model_unavailable');
  });

  it('hands tool calls to the browser, and takes their results back', async () => {
    const ops = [{ op: 'addVariable', name: 'birth rate', equation: '0.03' }];
    router.replies = [{ toolCalls: [{ id: 'call_1', name: 'edit_model', arguments: { ops } }] }];
    const first = events((await chat(alice, { projectId, messages: [{ role: 'user', content: 'add a birth rate' }], context })).body);
    expect(first).toEqual([
      { type: 'tool_calls', calls: [{ id: 'call_1', type: 'function', function: { name: 'edit_model', arguments: JSON.stringify({ ops }) } }] },
      { type: 'done', finish: 'tool_calls' },
    ]);
    router.replies = [{ text: ['Done.'] }];
    const call = (first[0] as { calls: unknown[] }).calls[0];
    const res = await chat(alice, {
      projectId,
      messages: [
        { role: 'user', content: 'add a birth rate' },
        { role: 'assistant', content: null, tool_calls: [call] },
        { role: 'tool', tool_call_id: 'call_1', content: '{"ok":true}' },
      ],
      context,
    });
    expect(events(res.body).at(-2)).toEqual({ type: 'text', delta: 'Done.' });
    const sent = router.requests.at(-1)!.body.messages as { role: string }[];
    expect(sent.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
  });

  it('does not offer viewers the tool that changes the model', async () => {
    await chat(bob, { projectId, messages: [{ role: 'user', content: 'hi' }], context });
    const req = router.requests.at(-1)!;
    expect((req.body.tools as { function: { name: string } }[]).map((t) => t.function.name)).not.toContain('edit_model');
    expect((req.body.messages as { content: string }[])[0]!.content).toContain('cannot change it');
  });

  it('is only for members, signed in to the editor', async () => {
    const body = { projectId, messages: [{ role: 'user', content: 'hi' }], context };
    expect((await chat(null, body)).statusCode).toBe(401);
    expect([403, 404]).toContain((await chat(carol, body)).statusCode);
    const token = (await as(server.app, alice).post('/api/users/me/tokens', { name: 'script' })).json().token as string;
    const viaToken = await server.app.inject({ method: 'POST', url: '/api/ai/chat', headers: { authorization: `Bearer ${token}` }, payload: body });
    expect(viaToken.statusCode).toBe(403);
    expect(viaToken.json().error.code).toBe('session_required');
    // no system prompt from the browser
    expect((await chat(alice, { ...body, messages: [{ role: 'system', content: 'x' }] })).statusCode).toBe(400);
    expect(router.requests.filter((r) => r.path === '/v1/chat/completions')).toHaveLength(0);
  });

  it('reports a busy or broken AI-Router with codes the editor can show', async () => {
    router.replies = [{ error: { status: 429, code: 'too_many_running' } }];
    const busy = await chat(alice, { projectId, messages: [{ role: 'user', content: 'hi' }], context });
    expect(busy.statusCode).toBe(503);
    expect(busy.json().error.code).toBe('ai_busy');
    router.replies = [{ error: { status: 503, code: 'rows_busy' } }];
    expect((await chat(alice, { projectId, messages: [{ role: 'user', content: 'hi' }], context })).json().error.code).toBe('ai_busy');
    router.replies = [{ error: { status: 500, code: 'upstream_error' } }];
    expect((await chat(alice, { projectId, messages: [{ role: 'user', content: 'hi' }], context })).json().error.code).toBe('ai_error');
  });

  it('says so when the AI-Router refuses the token or cannot be reached', async () => {
    const other = await createTestApp({ AI_ROUTER_URL: router.url, AI_ROUTER_TOKEN: 'air_wrong' });
    const down = await createTestApp({ AI_ROUTER_URL: 'http://127.0.0.1:9', AI_ROUTER_TOKEN: 'air_x' });
    try {
      const u = await registerUser(other.app, 'Erin');
      expect((await as(other.app, u).get('/api/ai/status')).json()).toEqual({ available: false, code: 'ai_misconfigured', suggest: true });
      const v = await registerUser(down.app, 'Fay');
      expect((await as(down.app, v).get('/api/ai/status')).json()).toEqual({ available: false, code: 'ai_unreachable', suggest: true });
    } finally {
      await other.close();
      await down.close();
    }
  });

  it('stops the AI when the browser stops reading', async () => {
    {
      const addr = server.app.server.address() as { port: number };
      router.replies = [{ text: Array.from({ length: 400 }, () => 'word ') }];
      const before = router.aborted;
      const ctl = new AbortController();
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/ai/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: `sdl_session=${alice.cookie}`, ...proofHeaders(alice.cookie) },
        body: JSON.stringify({ projectId, messages: [{ role: 'user', content: 'long' }], context }),
        signal: ctl.signal,
      });
      const reader = res.body!.getReader();
      await reader.read();
      ctl.abort();
      await expect.poll(() => router.aborted, { timeout: 3000 }).toBe(before + 1);
    }
  });
});

describe('equation predictions', () => {
  it('predicts an equation from the variable and the model', async () => {
    router.completions = ['```\nbirths = Population * birth rate\n```'];
    const res = await as(server.app, alice).post('/api/ai/suggest', {
      projectId,
      field: 'equation',
      variable: { name: 'births', kind: 'flow', units: 'people/Month', inputs: ['Population', 'birth rate'] },
      text: '',
      model: context.model,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ suggestion: 'Population * birth rate' });
    const req = router.requests.at(-1)!;
    expect(req.body.stream).toBe(false);
    expect(req.body.reasoning_effort).toBe('none');
    expect(JSON.stringify(req.body.messages)).toContain('Arrows into it come from: \\"Population\\", \\"birth rate\\"');
  });

  it('predicts with the model the user picked', async () => {
    router.completions = ['0.03'];
    const res = await as(server.app, alice).post('/api/ai/suggest', {
      projectId,
      aiModel: 'small',
      field: 'equation',
      variable: { name: 'birth rate', kind: 'aux', inputs: [] },
      text: '',
      model: context.model,
    });
    expect(res.json()).toEqual({ suggestion: '0.03' });
    expect(router.requests.at(-1)!.body.model).toBe('small');
  });

  it('is for editors only', async () => {
    const body = { projectId, field: 'equation', variable: { name: 'x', kind: 'aux', inputs: [] }, text: '', model: '' };
    expect((await as(server.app, bob).post('/api/ai/suggest', body)).statusCode).toBe(403);
  });

  it('cleans up what the model says', () => {
    expect(cleanSuggestion('birth rate = 0.03', 'birth rate')).toBe('0.03');
    expect(cleanSuggestion('"Birth_Rate" = 0.03', 'birth rate')).toBe('0.03');
    expect(cleanSuggestion('<think>hmm</think>\n`a * b`', 'x')).toBe('a * b');
    expect(cleanSuggestion('Equation: a+b\nbecause', 'x')).toBe('a+b');
  });

  it('cuts a model overview that is too long for the model at a line end', () => {
    const text = Array.from({ length: 100 }, (_, i) => `- v${i} (aux) = ${i}`).join('\n');
    expect(capModelText(text, 10_000)).toBe(text);
    const cut = capModelText(text, 500);
    expect(cut.length).toBeLessThan(560);
    expect(cut).toMatch(/= \d+\n… \(the overview is cut here/);
  });
});

describe('the AI-Router stream', () => {
  it('keeps tool calls apart, also when a server numbers each of them 0', async () => {
    const lines = [
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"a","type":"function","function":{"name":"simulate","arguments":"{\\"points\\""}}]}}]}',
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":": 3}"}}]}}]}',
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"b","type":"function","function":{"name":"analyze_loops","arguments":"{}"}}]}}]}',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
      'data: [DONE]',
    ];
    const body = new Response(lines.join('\n\n') + '\n\n').body!;
    const out = [];
    for await (const e of chatEvents(body)) out.push(e);
    expect(out).toEqual([
      {
        type: 'tool_calls',
        calls: [
          { id: 'a', type: 'function', function: { name: 'simulate', arguments: '{"points": 3}' } },
          { id: 'b', type: 'function', function: { name: 'analyze_loops', arguments: '{}' } },
        ],
      },
      { type: 'done', finish: 'tool_calls' },
    ]);
  });
});

describe('long conversations', () => {
  it('drops the oldest turns to fit the model', () => {
    const turn = (n: number): ChatMessage[] => [
      { role: 'user', content: `q${n} ${'x'.repeat(3000)}` },
      { role: 'assistant', content: null, tool_calls: [{ id: `c${n}`, type: 'function', function: { name: 'simulate', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: `c${n}`, content: 'y'.repeat(3000) },
      { role: 'assistant', content: `a${n}` },
    ];
    const all = [...turn(1), ...turn(2), ...turn(3)];
    const fit = fitConversation(all, 4500);
    expect(fit[0]).toMatchObject({ role: 'user' });
    expect(fit.at(-1)).toEqual({ role: 'assistant', content: 'a3' });
    expect(fit.length).toBe(8);
    // the last turn stays even when it alone is too long
    expect(fitConversation(all, 10).length).toBe(4);
  });
});
