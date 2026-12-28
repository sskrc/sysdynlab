import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests. They start their own server (in-memory database) and Vite
 * dev server on separate ports, so they do not touch development data.
 *
 *   pnpm e2e            # run headless (uses the locally installed Google Chrome)
 *   pnpm e2e --headed   # watch the browser
 */
const API_PORT = 4100;
const WEB_PORT = 5174;
/**
 * A stand-in AI-Router (e2e/fakeAiRouter.ts), so the optional AI features are on.
 * `E2E_NO_AI=1 pnpm e2e` runs everything without them (as a server without an AI-Router).
 */
const AI_PORT = 4180;
const AI = !process.env.E2E_NO_AI;

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    channel: process.env.PW_CHANNEL ?? 'chrome',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: [
    ...(AI
      ? [
          {
            command: 'pnpm --filter @sysdynlab/server exec tsx ../../e2e/fakeAiRouter.ts',
            url: `http://127.0.0.1:${AI_PORT}/healthz`,
            reuseExistingServer: false,
            timeout: 60_000,
            env: { PORT: String(AI_PORT), AI_TOKEN: 'air_e2e' },
          },
        ]
      : []),
    {
      command: 'pnpm --filter @sysdynlab/server exec tsx src/main.ts',
      url: `http://localhost:${API_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        PORT: String(API_PORT),
        HOST: '127.0.0.1',
        PUBLIC_URL: `http://localhost:${WEB_PORT}`,
        PGLITE_DIR: 'memory://',
        LOG_LEVEL: 'warn',
        // every test signs up its own users from 127.0.0.1
        AUTH_REGISTRATION_LIMIT: '1000',
        ...(AI ? { AI_ROUTER_URL: `http://127.0.0.1:${AI_PORT}`, AI_ROUTER_TOKEN: 'air_e2e' } : {}),
      },
    },
    {
      command: `pnpm --filter @sysdynlab/web exec vite --port ${WEB_PORT} --strictPort`,
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { SDL_API_URL: `http://127.0.0.1:${API_PORT}` },
    },
  ],
});
