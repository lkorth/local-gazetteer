import { expect, test } from '@playwright/test';
import { signIn, uniqueSlug } from './helpers.js';

// Runs with JavaScript turned off. Other tests read and edit the site at the same time, which an
// update of all pages must never disturb.
test('an admin updates all pages', async ({ page, request }, testInfo) => {
  const next = `/admin?for=${uniqueSlug(testInfo, 'update')}`;
  await signIn(page, 'extension@anytown.example', next);
  await page
    .getByRole('main')
    .getByRole('listitem')
    .getByRole('link', { name: 'Update all pages' })
    .last()
    .click();
  await expect(page).toHaveURL('/admin/update-pages');
  await page.getByRole('button', { name: 'Update all pages' }).click();
  await expect(page).toHaveURL('/admin/update-pages');

  // Wrangler never starts the job that goes on with a large site, so the test does.
  await expect(async () => {
    await request.get('/cdn-cgi/local/scheduled?cron=*+*+*+*+*');
    await page.goto('/admin/update-pages');
    await expect(page.getByRole('heading', { name: 'Last update' })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 90_000 });
  await expect(page.getByText(/^Started by .* Finished .* with \d+ pages\.$/)).toBeVisible();
  expect((await request.get('/')).status()).toBe(200);
});
