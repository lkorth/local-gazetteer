import { defineConfig, devices } from '@playwright/test';

const PORT = 8788;

/**
 * End-to-end tests run against a freshly seeded local stack. No Cloudflare account is used.
 * Readers get no JavaScript, so the main project runs with JavaScript turned off.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: { baseURL: `http://localhost:${PORT}`, trace: 'retain-on-failure' },
  projects: [
    { name: 'no-js-desktop', use: { ...devices['Desktop Chrome'], javaScriptEnabled: false } },
    { name: 'no-js-mobile', use: { ...devices['Pixel 7'], javaScriptEnabled: false } },
  ],
  webServer: {
    // A separate state directory, so e2e runs never touch the data `pnpm dev` uses.
    command: `pnpm reset && wrangler dev --port ${PORT} --persist-to .wrangler/e2e-state`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: { WRANGLER_SEND_METRICS: 'false', PERSIST_DIR: '.wrangler/e2e-state' },
  },
});
