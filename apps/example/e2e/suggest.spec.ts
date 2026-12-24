import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

// The reader script's search suggestions. This file runs only in the project with JavaScript.

/** Collects every message about a blocked script or style, to fail the test on any. */
function policyViolations(page: Page): string[] {
  const messages: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) messages.push(message.text());
  });
  return messages;
}

test('suggestions open a page with the keyboard', async ({ page }) => {
  const violations = policyViolations(page);
  await page.goto('/');
  const box = page.locator('.site-search').getByRole('combobox', { name: 'Search' });
  // The whole title: an exact title match comes first.
  await box.fill("lucky's diner");
  const list = page.locator('.site-search').getByRole('listbox', { name: 'Suggestions' });
  await expect(list).toBeVisible();
  await expect(box).toHaveAttribute('aria-expanded', 'true');
  const first = list.getByRole('option').first();
  await expect(first.locator('.suggestion-title')).toHaveText("Lucky's Diner");
  await expect(list.getByRole('option').last()).toHaveText("Search for “lucky's diner”");

  await box.press('ArrowDown');
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await expect(box).toHaveAttribute(
    'aria-activedescendant',
    (await first.getAttribute('id')) ?? '',
  );
  await box.press('Enter');
  await expect(page).toHaveURL('/luckys-diner');
  expect(violations).toEqual([]);
});

test('Escape closes the list, and Enter without a choice runs the full search', async ({
  page,
}) => {
  await page.goto('/recent');
  const box = page.locator('.site-search').getByRole('combobox', { name: 'Search' });
  await box.fill('pancakes');
  const list = page.locator('.site-search').getByRole('listbox');
  await expect(list).toBeVisible();
  await box.press('Escape');
  await expect(list).toBeHidden();
  await expect(box).toHaveAttribute('aria-expanded', 'false');
  await box.press('Enter');
  await expect(page).toHaveURL('/search?q=pancakes');
  await expect(page.locator('.search-results li')).not.toHaveCount(0);
});

test('a click on a suggestion opens it, and the last option searches', async ({ page }) => {
  await page.goto('/search');
  const box = page.getByLabel('Words to find');
  await box.fill('library');
  const list = page.locator('.search-form').getByRole('listbox');
  const first = list.getByRole('option').first();
  const title = (await first.locator('.suggestion-title').textContent()) ?? '';
  await first.click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);

  await page.goto('/search');
  await page.getByLabel('Words to find').fill('library');
  await page.locator('.search-form').getByRole('option', { name: 'Search for “library”' }).click();
  await expect(page).toHaveURL(/\/search\?q=library/);
});

test('a late answer never opens the list after Escape or after the box loses focus', async ({
  page,
}) => {
  let answered = 0;
  await page.route('**/search/suggest?*', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    answered++;
    await route.continue().catch(() => undefined);
  });
  await page.goto('/recent');
  const box = page.locator('.site-search').getByRole('combobox', { name: 'Search' });
  const list = page.locator('.site-search').getByRole('listbox');

  await box.fill('pancakes');
  await page.waitForTimeout(200);
  await box.press('Escape');
  await expect.poll(() => answered).toBeGreaterThan(0);
  await page.waitForTimeout(100);
  await expect(list).toBeHidden();

  await box.fill('library');
  await page.waitForTimeout(200);
  await page.locator('main').click({ position: { x: 5, y: 5 } });
  await expect.poll(() => answered).toBeGreaterThan(1);
  await page.waitForTimeout(100);
  await expect(list).toBeHidden();
});

test('Enter searches for new text typed after a suggestion was active', async ({ page }) => {
  await page.goto('/recent');
  const box = page.locator('.site-search').getByRole('combobox', { name: 'Search' });
  await box.fill('pancakes');
  await expect(page.locator('.site-search').getByRole('listbox')).toBeVisible();
  await box.press('ArrowDown');
  await box.press('End');
  await box.pressSequentially(' syrup');
  await box.press('Enter');
  await expect(page).toHaveURL('/search?q=pancakes+syrup');
});

test('on the search page, the list opens right below the box, above the filters', async ({
  page,
}) => {
  // A phone width, where the fields of the form stack.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/search');
  const box = page.getByLabel('Words to find');
  await box.fill('library');
  const list = page.locator('.search-form').getByRole('listbox');
  await expect(list).toBeVisible();
  const boxBottom = ((await box.boundingBox())?.y ?? 0) + ((await box.boundingBox())?.height ?? 0);
  const listTop = (await list.boundingBox())?.y ?? 0;
  expect(listTop - boxBottom).toBeGreaterThanOrEqual(0);
  expect(listTop - boxBottom).toBeLessThan(16);
});

test('the list closes without an error when the server refuses more suggestions', async ({
  page,
}) => {
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  await page.goto('/recent');
  const box = page.locator('.site-search').getByRole('combobox', { name: 'Search' });
  const list = page.locator('.site-search').getByRole('listbox');
  await box.fill('library');
  await expect(list).toBeVisible();

  let refused = 0;
  await page.route('**/search/suggest?*', async (route) => {
    await route.fulfill({ status: 429, json: { results: [] } });
    refused++;
  });
  await box.fill('pancakes');
  await expect.poll(() => refused).toBe(1);
  await expect(list).toBeHidden();
  await expect(box).toHaveAttribute('aria-expanded', 'false');
  expect(errors).toEqual([]);
});
