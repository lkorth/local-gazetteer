import { test as setup } from '@playwright/test';
import { signIn } from './helpers.js';
import { SESSION_FILE } from './theme-pages.js';

setup('sign in as an admin, who can open every page', async ({ page }) => {
  await signIn(page, 'extension@anytown.example', '/account?for=themes');
  await page.context().storageState({ path: SESSION_FILE });
});
