import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config.js';

/**
 * Takes the pictures of `pnpm themes:sheet`, on the same local stack as the end-to-end tests.
 * With SITE_URL, it uses a site that already runs. `pnpm dev` shows changes to stylesheets and
 * templates, so this needs no new seed.
 */
const { SITE_URL } = process.env;

export default defineConfig({
  ...base,
  outputDir: './theme-sheets',
  use: { ...base.use, ...devices['Desktop Chrome'], ...(SITE_URL ? { baseURL: SITE_URL } : {}) },
  projects: [
    { name: 'themes-setup', testMatch: /themes\.setup\.ts/ },
    { name: 'sheets', testMatch: /themes\.sheet\.ts/, dependencies: ['themes-setup'] },
  ],
  webServer: SITE_URL ? undefined : base.webServer,
});
