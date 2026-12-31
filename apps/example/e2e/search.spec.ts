import { expect, test } from '@playwright/test';
import { signIn, uniqueSlug } from './helpers.js';

// These tests run with JavaScript turned off: search is a plain form and a server page.

test('a reader searches from the header and opens a result', async ({ page }) => {
  await page.goto('/');
  const header = page.locator('.site-search');
  await header.getByLabel('Search').fill("Lucky's Diner");
  await header.getByRole('button', { name: 'Search' }).click();
  await expect(page).toHaveURL(/\/search\?q=Lucky%27s\+Diner/);
  await expect(page.getByLabel('Words to find')).toHaveValue("Lucky's Diner");

  const first = page.locator('.search-results li').first();
  await expect(first.getByRole('link')).toHaveText("Lucky's Diner");
  await first.getByRole('link').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText("Lucky's Diner");
});

test('the search page has one search box, and shows a result without scrolling @phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 664 });
  const first = page.locator('.search-results li').first().getByRole('link');
  for (const filter of ['', '&type=place&area=old-town']) {
    await page.goto(`/search?q=mill${filter}`);
    await expect(page.getByRole('searchbox')).toHaveCount(1);
    await expect(first).toBeInViewport({ ratio: 1 });
  }
});

test('the filters open with the keyboard, and stay open while one is in use', async ({ page }) => {
  await page.goto('/search?q=mill');
  const kind = page.getByLabel('Kind of page');
  await expect(kind).toBeHidden();
  await page.getByText('Filters', { exact: true }).press('Enter');
  await expect(kind).toBeVisible();
  await expect(kind.getByRole('option', { name: 'Description' })).toHaveCount(0);
  await kind.selectOption('place');
  await page.locator('.search-form').getByRole('button', { name: 'Search' }).press('Enter');
  await expect(page).toHaveURL('/search?q=mill&type=place&area=');
  await expect(kind).toBeVisible();
});

test('a result says that a place is gone or an event has ended', async ({ page }) => {
  await page.goto('/search?q=bijou');
  const first = page.locator('.search-results li').first();
  await expect(first.getByRole('link')).toHaveText('The Bijou');
  await expect(first).toContainText('Place · Former · Old Town');
  await page.goto('/search?q=bathtub+race');
  await expect(first).toContainText('Event series · Ended · Riverside');
});

test('a place is found by its address, and the result shows the street', async ({ page }) => {
  await page.goto('/search?q=112+hill+st');
  const results = page.locator('.search-results li');
  await expect(results).toHaveCount(1);
  await expect(results.getByRole('link')).toHaveText("Lucky's Diner");
  const address = results.locator('p', { hasText: '112 Hill Street' });
  await expect(address).toBeVisible();
  await expect(address.locator('mark')).toHaveText(['112', 'Hill', 'Street']);

  // As people paste it. The page itself names only the street.
  await page.goto('/search?q=112+Hill+Street,+Anytown,+XX+00000');
  await expect(results).toHaveCount(1);
  await expect(results.getByRole('link')).toHaveText("Lucky's Diner");
  await expect(address.locator('mark')).toHaveText(['112', 'Hill', 'Street']);
});

test('a published page is found at once, and nothing matches a word no page has', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'search');
  // A word of letters only, unique to this test, so no cached search page holds it.
  const word = `zq${slug.replace(/[^a-z]/g, '')}`;
  await page.goto(`/search?q=${word}`);
  await expect(page.getByText(`No pages match ${word}.`)).toBeVisible();

  await signIn(page, 'dot@anytown.example', `/edit/${slug}`);
  await page.getByLabel('Kind of page').selectOption('topic');
  await page.getByLabel('Text', { exact: true }).fill(`A note about ${word} for the search test.`);
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);

  await page.goto(`/search?q=${word}&type=topic`);
  await expect(page.locator('.search-results li')).toHaveCount(1);
  await expect(page.locator('.search-results mark')).toHaveText(word);
});

test('a result shows the main photo of its page at the right, small and without a link @phone', async ({
  page,
}) => {
  for (const [width, height] of [
    [360, 640],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const [query, title] of [
      ['water tower', 'Anytown Water Tower'],
      ['feed', 'Hartwell Feed and Seed'],
    ] as const) {
      await page.goto(`/search?q=${query}`);
      const results = page.locator('.search-results > li');
      const withPhoto = results.filter({ hasText: title }).first();
      const photo = withPhoto.locator('img');
      await expect(photo).toHaveAttribute('alt', '');
      await expect(withPhoto.getByRole('link')).toHaveCount(1);
      const loaded = () =>
        photo.evaluate((image) => (image as unknown as { naturalWidth: number }).naturalWidth);
      await photo.scrollIntoViewIfNeeded();
      await expect.poll(loaded).toBeGreaterThan(0);
      const [picture, words, item] = await Promise.all(
        [photo, withPhoto.locator('div'), withPhoto].map(async (it) => (await it.boundingBox())!),
      );
      expect(picture!.x).toBeGreaterThan(words!.x + words!.width);
      expect(picture!.width).toBeLessThan(item!.width / 3);
      expect(picture!.x + picture!.width).toBeCloseTo(item!.x + item!.width, 0);

      // The words of a result without a photo have the whole width.
      const without = results.filter({ hasNot: page.locator('img') }).first();
      const text = (await without.locator('p').first().boundingBox())!;
      expect(text.width).toBeCloseTo(item!.width, 0);
    }
  }
});
