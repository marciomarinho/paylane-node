import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright drives the *whole running stack*, not a mocked frontend.
 *
 * Two kinds of test live here, and both need the real thing:
 *  - `api/` walks the money path across all three services and asserts the ledger balances. There is
 *    no browser in it; Playwright's request fixture and reporting are simply the right tool for
 *    black-box service tests, and keeping them beside the UI tests means one command proves the whole
 *    system rather than two that each prove half.
 *  - `ui/` asserts the dashboard reflects what those services actually did, including the live SSE
 *    feed — the part no unit test can reach.
 *
 * The stack is expected to be up (`docker compose up -d --build`). Override the URLs to point at any
 * environment.
 */
export const URLS = {
  dashboard: process.env['DASHBOARD_URL'] ?? 'http://localhost:3000',
  payment: process.env['PAYMENT_URL'] ?? 'http://localhost:8081',
  ledger: process.env['LEDGER_URL'] ?? 'http://localhost:8082',
  settlement: process.env['SETTLE_URL'] ?? 'http://localhost:8083',
} as const;

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.e2e\.ts$/,
  // Money-path tests share one ledger, so their assertions on global balances must not interleave.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 30_000 },
  reporter: process.env['CI']
    ? [['list'], ['html', { open: 'never' }], ['junit', { outputFile: 'results/junit.xml' }]]
    : [['list'], ['html', { open: 'never' }]],
  outputDir: 'results/artifacts',
  use: {
    baseURL: URLS.dashboard,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'api',
      testMatch: /api\/.*\.e2e\.ts$/,
    },
    {
      name: 'ui',
      testMatch: /ui\/.*\.e2e\.ts$/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1480, height: 1000 } },
      // The UI asserts on state the API tests create, so it runs after them.
      dependencies: ['api'],
    },
  ],
});
