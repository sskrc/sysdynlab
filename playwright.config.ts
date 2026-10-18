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
    {
      command: 'pnpm --filter @webvensim/server exec tsx src/main.ts',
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
      },
    },
    {
      command: `pnpm --filter @webvensim/web exec vite --port ${WEB_PORT} --strictPort`,
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { WV_API_URL: `http://127.0.0.1:${API_PORT}` },
    },
  ],
});
