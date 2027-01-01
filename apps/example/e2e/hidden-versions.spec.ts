import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { signIn, uniqueSlug } from './helpers.js';

const DETAILS = 'The gardener lives above the bakery.';

/** Publishes a new text of the page, with a description of the change. */
async function publish(page: Page, slug: string, text: string, summary: string) {
  await page.goto(`/edit/${slug}`);
  await page.getByLabel('Title', { exact: true }).fill(slug);
  await page.getByLabel('Kind of page').selectOption('topic');
  await page.getByLabel('Text', { exact: true }).fill(text);
  await page.getByLabel('Describe your change').fill(summary);
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
}

test('a moderator hides old versions, and an admin shows one again @phone', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'hidden');
  const history = `/edit/${slug}/history`;
  await signIn(page, 'dot@anytown.example', `/edit/${slug}`);
  await publish(page, slug, `Lilies.\n\n${DETAILS}`, 'Started');
  await publish(page, slug, 'Roses.', 'Started again');
  await publish(page, slug, `Roses.\n\n${DETAILS}`, 'Added the gardener');
  await publish(page, slug, `Roses and tulips.\n\n${DETAILS}`, 'Added tulips');
  await publish(page, slug, 'Roses and tulips.', 'Took out private details');

  await page.goto(history);
  await page
    .locator('.history-list li', { hasText: 'Added the gardener' })
    .getByRole('link')
    .click();
  await page.getByRole('link', { name: 'Hide this version' }).click();
  const boxes = page.getByRole('group', { name: 'Versions to hide' }).getByRole('checkbox');
  // The two versions in a row, and the first one, which has the same line.
  await expect(boxes).toHaveCount(3);
  await expect(page.getByRole('main')).toContainText(`Has this line too: “${DETAILS}”`);
  for (const box of await boxes.all()) await expect(box).toBeChecked();
  const width = await page.evaluate('document.documentElement.scrollWidth - innerWidth');
  expect(width).toBeLessThanOrEqual(0);

  // Nothing checked is a problem, and the reason stays.
  for (const box of await boxes.all()) await box.uncheck();
  await page.getByLabel('Reason').fill('Private details');
  await page.getByRole('button', { name: 'Hide the checked versions' }).click();
  await expect(page.getByRole('link', { name: 'Choose at least one version' })).toBeVisible();
  await expect(page.getByLabel('Reason')).toHaveValue('Private details');
  for (const box of await boxes.all()) await box.check();
  await page.getByRole('button', { name: 'Hide the checked versions' }).click();
  await expect(page.getByRole('heading', { name: '3 versions are hidden' })).toBeVisible();
  await expect(page.getByRole('main')).toContainText('can still have a copy');

  const context = await browser.newContext({ javaScriptEnabled: false });
  const reader = await context.newPage();
  await reader.goto(history);
  const hidden = reader.locator('.history-list li', { hasText: 'A moderator hid this version.' });
  await expect(hidden).toHaveCount(3);
  const versions = await reader.locator('.history-list a').all();
  for (const href of await Promise.all(versions.map((a) => a.getAttribute('href')))) {
    await reader.goto(href ?? '');
    await expect(reader.getByRole('main')).not.toContainText('gardener');
  }
  await reader.goto('/recent');
  const changes = reader.locator('.recent-list li', { hasText: slug });
  await expect(changes).toHaveCount(5);
  await expect(changes.filter({ hasText: 'Added the gardener' })).toHaveCount(0);

  // Only an admin can read it and show it again.
  await signIn(reader, 'extension@anytown.example', `${history}?as=admin`);
  await hidden.nth(1).getByRole('link').click();
  await reader.getByRole('link', { name: 'Read this hidden version or show it again' }).click();
  await expect(reader.getByRole('main')).not.toContainText('gardener');
  await reader.getByRole('button', { name: 'Read the hidden text' }).click();
  await expect(reader.getByLabel('Text of this version')).toHaveValue(new RegExp(DETAILS));
  await expect(reader.locator('.recent-list')).toContainText('read the hidden text.');
  await reader.getByLabel('Reason').fill('The gardener agreed');
  await reader.getByRole('button', { name: 'Show this version' }).click();
  await expect(reader.locator('.recent-list')).toContainText('The gardener agreed');
  await reader.goto(history);
  await expect(hidden).toHaveCount(2);
  await expect(reader.locator('.history-list')).toContainText('Added the gardener');
  await context.close();
});
