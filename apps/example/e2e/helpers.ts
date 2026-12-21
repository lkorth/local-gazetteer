import type { Page, TestInfo } from '@playwright/test';
import { expect } from '@playwright/test';

/** A slug no other test or project uses, so tests can run in parallel on one database. */
export function uniqueSlug(testInfo: TestInfo, name: string): string {
  const project = testInfo.project.name.replace(/[^a-z0-9]+/g, '-');
  return `e2e-${name}-${project}-${Date.now().toString(36)}`;
}

/**
 * Signs in through the development mailbox. `next` must be unique to the test: it picks
 * this test's link out of the shared mailbox.
 */
export async function signIn(page: Page, email: string, next: string, displayName?: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Send me a sign-in link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();

  await page.goto('/login/dev-mailbox');
  const link = page
    .locator('.mailbox li', { hasText: email })
    .locator(`a[href*="next=${encodeURIComponent(next)}"]`)
    .first();
  await page.goto((await link.getAttribute('href')) ?? '');
  if (displayName) {
    await page.getByLabel('Display name').fill(displayName);
    await page.getByRole('button', { name: 'Create account' }).click();
  } else {
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
  await expect(page).toHaveURL(next);
}
