import { defineConfig, devices } from '@playwright/test';

/** Another port lets two worktrees run the tests at the same time. */
const PORT = Number(process.env.E2E_PORT ?? 8788);

/**
 * End-to-end tests run against a freshly seeded local stack. No Cloudflare account is used.
 * Every page works without JavaScript, so the main projects run with JavaScript turned off.
 * The tests of the scripts run in a separate project with JavaScript turned on.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    // Requests of a service worker do not reach the handlers that tests set on a page.
    serviceWorkers: 'block',
  },
  projects: [
    {
      name: 'no-js-desktop',
      use: { ...devices['Desktop Chrome'], javaScriptEnabled: false },
      testIgnore:
        /(drafts|editor-suggestions|map|offline|passkeys|photo-editor|picker|relative-times|suggest|themes|usability)\.spec\.ts/,
    },
    {
      name: 'no-js-mobile',
      use: { ...devices['Pixel 7'], javaScriptEnabled: false },
      testIgnore:
        /(drafts|editor-suggestions|map|offline|passkeys|photo-editor|picker|relative-times|suggest|themes|usability)\.spec\.ts/,
    },
    // The scripts' progressive enhancements need JavaScript. Only their tests run here.
    {
      name: 'js-desktop',
      use: devices['Desktop Chrome'],
      testMatch:
        /(drafts|editor-suggestions|kinds|map|passkeys|photo-editor|picker|relative-times|suggest)\.spec\.ts/,
    },
    {
      name: 'offline',
      use: { ...devices['Desktop Chrome'], serviceWorkers: 'allow' },
      testMatch: /offline\.spec\.ts/,
    },
    // Every built-in theme, on a desktop and a phone, in light and dark.
    { name: 'themes-setup', testMatch: /themes\.setup\.ts/ },
    {
      name: 'themes',
      use: devices['Desktop Chrome'],
      testMatch: /themes\.spec\.ts/,
      dependencies: ['themes-setup'],
    },
    // Accessibility, the keyboard, small screens and large text, on every kind of page.
    {
      name: 'usability',
      use: devices['Desktop Chrome'],
      testMatch: /usability\.spec\.ts/,
      dependencies: ['themes-setup'],
    },
  ],
  webServer: {
    // A separate state directory, so e2e runs never touch the data `pnpm dev` uses.
    command: `pnpm reset && wrangler dev --port ${PORT} --persist-to .wrangler/e2e-state --var LOCAL_DEV:true`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: { WRANGLER_SEND_METRICS: 'false', PERSIST_DIR: '.wrangler/e2e-state' },
  },
});
