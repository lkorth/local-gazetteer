import { expect, test } from '@playwright/test';
import { signIn, uniqueSlug } from './helpers.js';

// The editor's script runs only in this file's project, which turns JavaScript on.

test('the editor keeps a draft in the browser and offers it back', async ({
  page,
  context,
}, testInfo) => {
  page.on('dialog', (dialog) => dialog.accept());
  const slug = uniqueSlug(testInfo, 'draft');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);

  await page.getByLabel('Text', { exact: true }).fill('Words I do not want to lose.');
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), `gazetteer:draft:${slug}`))
    .toContain('Words I do not want to lose.');

  await context.setOffline(true);
  await expect(page.locator('.editor-draft')).toContainText('You are offline');
  await context.setOffline(false);

  await page.reload();
  await expect(page.locator('.editor-draft')).toContainText('You have unsaved changes');
  await page.getByRole('button', { name: 'Restore my changes' }).click();
  await expect(page.getByLabel('Text', { exact: true })).toHaveValue(
    'Words I do not want to lose.',
  );

  await page.goto('/account');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/');
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((k) => k.startsWith('gazetteer:draft:')),
    ),
  ).toEqual([]);
});

test('reset discards the changes after a confirmation', async ({ page }, testInfo) => {
  page.on('dialog', (dialog) => dialog.accept());
  const slug = uniqueSlug(testInfo, 'reset');
  await signIn(page, 'liars@anytown.example', `/edit/${slug}`);
  const text = page.getByLabel('Text', { exact: true });
  await text.fill('Throw this away.');
  await page.getByRole('button', { name: 'Reset changes' }).click();
  await expect(text).toHaveValue('');
  await expect(page.locator('.editor-draft')).toBeHidden();
});

for (const [who, email] of [
  ['a trusted editor', 'alum88@anytown.example'],
  ['a new account', 'newbie@anytown.example'],
] as const) {
  test(`after ${who} submits an edit with a summary, the editor offers no old draft`, async ({
    page,
  }, testInfo) => {
    const slug = uniqueSlug(testInfo, 'submitted');
    await signIn(page, email, `/edit/${slug}`);
    await page.getByLabel('Kind of page').selectOption('topic');
    await page.getByLabel('Text', { exact: true }).fill('A finished thought.  \n\n');
    await page.getByLabel('Describe your change').fill('First version');
    await page.getByRole('button', { name: 'Publish' }).click();
    // A trusted edit redirects to the page. A pending edit gets a message at the same URL.
    await expect(page.getByLabel('Text', { exact: true })).toBeHidden();

    await page.goto(`/edit/${slug}`);
    await expect(page.getByLabel('Text', { exact: true })).toBeVisible();
    await expect(page.locator('.editor-draft')).toBeHidden();
  });
}
