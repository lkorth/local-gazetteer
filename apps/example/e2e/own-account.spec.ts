import { expect, test } from '@playwright/test';
import { signIn, uniqueSlug } from './helpers.js';

// These tests run with JavaScript turned off. Each one makes its own accounts, because all tests
// share one database.

test('someone new follows an edit from their account page until it is published', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'mine');
  const title = `Mill ${slug}`;
  await signIn(page, `${slug}@anytown.example`, `/account?for=${slug}`, 'E2E Miller');
  await expect(page.getByText(/more approved edits, your edits go live right away/)).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: 'Moderation' })).toHaveCount(0);
  expect((await page.goto('/admin'))?.status()).toBe(403);

  await page.goto(`/edit/${slug}`);
  await page.getByLabel('Title').fill(title);
  await page.getByLabel('Kind of page').selectOption('topic');
  await page.getByLabel('Text', { exact: true }).fill('It grinds.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await page.goto('/account');
  await page.getByRole('link', { name: 'One edit is waiting for review' }).click();
  await expect(page.locator('.history-item')).toContainText('Waiting for review');
  await page.getByRole('link', { name: title }).click();
  await expect(page.locator('ins', { hasText: 'It grinds.' })).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'History' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`History of “${title}”`);
  await expect(page.getByRole('main').getByRole('link', { name: title })).toHaveCount(0);

  // A trusted editor has only the review queue, so that is where the link leads.
  const context = await browser.newContext({ javaScriptEnabled: false });
  const reviewer = await context.newPage();
  await signIn(reviewer, 'millrat@anytown.example', `/account?for=${slug}`);
  await reviewer.getByRole('link', { name: 'Moderation' }).click();
  await expect(reviewer).toHaveURL('/admin/review');
  await reviewer
    .locator('.review-item', { hasText: title })
    .getByRole('button', { name: 'Approve' })
    .click();
  await expect(reviewer.locator('.review-item', { hasText: title })).toHaveCount(0);
  await context.close();

  await page.goto('/account');
  await expect(page.locator('.history-item')).toContainText('Published');
  await expect(page.getByRole('link', { name: /waits? for review/ })).toHaveCount(0);
});

test('a new display name shows with the old edits, for readers and for admins', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'name');
  const [before, after] = [`Old ${slug.slice(-20)}`, `New ${slug.slice(-20)}`];
  await signIn(page, `${slug}@anytown.example`, `/edit/${slug}`, before);
  await page.getByLabel('Title').fill(slug);
  await page.getByLabel('Kind of page').selectOption('topic');
  await page.getByLabel('Text', { exact: true }).fill('By someone with two names.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('heading', { name: /waiting for review/ })).toBeVisible();

  const context = await browser.newContext({ javaScriptEnabled: false });
  const admin = await context.newPage();
  await signIn(admin, 'extension@anytown.example', `/admin/review?for=${slug}`);
  await admin
    .locator('.review-item', { hasText: slug })
    .getByRole('button', { name: 'Approve' })
    .click();
  await admin.goto('/recent');
  await expect(admin.getByText(before)).toBeVisible();

  await page.goto('/account');
  await page.getByRole('link', { name: 'Change your display name' }).click();
  const field = page.getByLabel('Display name');
  await expect(field).toHaveValue(before);
  // The server counts without the spaces around the name, and the browser with them.
  await field.fill('  x  ');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('A display name must be 2 to 40 characters.')).toBeVisible();
  await expect(field).toHaveValue('  x  ');
  await field.fill(after);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL('/account');
  await expect(page.getByRole('main')).toContainText(after);

  await admin.goto('/recent');
  await expect(admin.getByText(after)).toBeVisible();
  await expect(admin.getByText(before)).toHaveCount(0);

  await admin.goto('/admin/accounts');
  await admin.getByLabel('Find an account').fill(`${slug}@anytown.example`);
  await admin.getByRole('button', { name: 'Find' }).click();
  await admin.getByRole('link', { name: after }).click();
  await expect(admin.locator('.recent-list')).toContainText(`from “${before}” to “${after}”`);
  await context.close();
});
