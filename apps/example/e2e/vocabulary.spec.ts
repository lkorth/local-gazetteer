import { expect, test } from '@playwright/test';
import { signIn, uniqueSlug } from './helpers.js';

// These tests run with JavaScript turned off. Each one adds its own place types, because all
// tests share one vocabulary, and entries are never deleted. They run one after another: a form
// that someone sends after another change to the vocabulary comes back to be checked again.
test.describe.configure({ mode: 'default' });

test('an admin adds a place type, renames it, retires it and uses it again', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'kiosk');
  const other = uniqueSlug(testInfo, 'stand');
  await signIn(page, 'extension@anytown.example', `/admin/vocabulary?for=${slug}`);
  for (const name of [slug, other]) {
    await page.goto('/admin/vocabulary');
    await page.getByRole('link', { name: 'Add a place type' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('Group').selectOption('Food and drink');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page).toHaveURL(`/admin/vocabulary#types/${name}`);
  }

  // The second one moves above the first, which the admin added just before it.
  const rows = page.locator(`[id="types/${slug}"], [id="types/${other}"]`);
  await page.getByRole('button', { name: `Move up ${other}` }).click();
  await expect(rows.first()).toHaveId(`types/${other}`);
  await page.getByRole('button', { name: `Move down ${other}` }).click();
  await expect(rows.first()).toHaveId(`types/${slug}`);

  // A place names the type, and its listing appears.
  await page.goto(`/edit/${slug}-place`);
  await page.getByLabel('Kind of page').selectOption('place');
  await page.getByLabel('Place type', { exact: true }).selectOption(slug);
  await page.getByLabel('Text', { exact: true }).fill('Lemonade.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.locator('.page-meta')).toContainText(slug);

  const renamed = `Renamed ${slug}`;
  await page.goto(`/admin/vocabulary/types/${slug}`);
  await page.getByLabel('Name', { exact: true }).fill(renamed);
  await page.getByRole('button', { name: 'Save' }).click();
  await page.goto(`/${slug}-place`);
  await expect(page.locator('.page-meta')).toContainText(renamed);

  await page.goto(`/admin/vocabulary/types/${slug}`);
  await page.getByLabel('Replacement').selectOption(other);
  await page.getByRole('button', { name: `Stop using ${renamed}` }).click();
  await expect(page.locator(`[id="types/${slug}"]`)).toContainText(`replaced by ${other}`);
  await page.goto(`/types/${slug}`);
  await expect(page).toHaveURL(`/types/${other}`);
  await expect(page.locator('.entry-pages')).toContainText('Place');

  await page.goto(`/admin/vocabulary/types/${slug}`);
  await page.getByRole('button', { name: 'Save and use again' }).click();
  await page.goto(`/types/${slug}`);
  await expect(page).toHaveURL(`/types/${slug}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`${renamed}s`);
});

test('a moderator cannot reach the pages of admins', async ({ page }, testInfo) => {
  const next = `/admin?for=${uniqueSlug(testInfo, 'admin')}`;
  await signIn(page, 'dot@anytown.example', next);
  const menu = page.getByRole('navigation', { name: 'Moderation' });
  await expect(menu.getByRole('link')).toHaveText([
    /^Overview$/,
    /^Review/,
    /^Answers to add/,
    /^Broken links/,
    /^Photos$/,
    /^Questions$/,
    /^Protected pages$/,
    /^Tags/,
  ]);
  const response = await page.goto('/admin/vocabulary');
  expect(response?.status()).toBe(403);
});

test('a moderator approves a new tag, and readers then see it', async ({ page }, testInfo) => {
  const tag = uniqueSlug(testInfo, 'lore');
  const name = tag.replace(/-/g, ' ');
  await signIn(page, 'dot@anytown.example', `/edit/${tag}-page`);
  await page.getByLabel('Tags').fill(tag);
  await page.getByLabel('Text', { exact: true }).fill('A story.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(new RegExp(`/${tag}-page`));
  await expect(page.locator('.tag-list')).toHaveCount(0);

  await page.goto(`/edit/${tag}-page`);
  await expect(page.locator('.tag-notes')).toContainText('once a moderator approves it');

  await page.goto('/admin/vocabulary/tags');
  await page.getByRole('link', { name: `Use another tag instead of ${name}` }).click();
  await expect(page).toHaveURL(`/admin/vocabulary/tags/${tag}#use-another-tag`);
  await expect(page.getByLabel('Replacement')).toBeInViewport();
  await page.goto('/admin/vocabulary/tags');
  await page.getByRole('button', { name: `Approve ${name}` }).click();
  await expect(page).toHaveURL('/admin/vocabulary/tags');
  await page.goto(`/${tag}-page`);
  await page.locator('.tag-list').getByRole('link', { name }).click();
  await expect(page).toHaveURL(`/tags/${tag}`);
  await page.getByRole('link', { name: 'Tags', exact: true }).click();
  await expect(page).toHaveURL('/tags');
  await expect(page.locator('main').getByRole('link', { name })).toBeVisible();
});
