import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { png, signIn, uniqueSlug } from './helpers.js';

// These tests run with JavaScript turned off. Each one makes its own accounts and photos, because
// all tests share one database.

const choose = (page: Page, buffer: Buffer) =>
  page
    .getByLabel('The photo', { exact: true })
    .setInputFiles({ name: 'IMG 0001.png', mimeType: 'image/png', buffer });
const send = (page: Page) => page.getByRole('button', { name: 'Send the photo' }).click();

/** The width that the browser found in the file, or 0 if it shows no picture. */
const loadedWidth = (page: Page, description: string) =>
  page
    .getByRole('img', { name: description })
    .evaluate((image) => (image as unknown as { naturalWidth: number }).naturalWidth);

test('a photo of a new account waits, a reviewer approves it, and a moderator hides it', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'photo');
  const description = `A green wall ${slug}`;
  await signIn(page, `${slug}@anytown.example`, `/account?for=${slug}`, 'E2E Painter');
  await page.getByRole('link', { name: 'Add a photo' }).click();
  await page.getByLabel('What does the photo show?').fill(description);
  await page.getByLabel('I took this photo').check();
  await choose(page, png(1000, 600));
  await send(page);
  await expect(page).toHaveURL(/\/account\/photos\/[0-9a-f]{32}$/);
  await expect(page.getByText('This photo waits for review.')).toBeVisible();
  expect(await loadedWidth(page, description)).toBeGreaterThan(0);
  const publicPath = new URL(page.url()).pathname.replace('/account/photos', '/media');

  const visitors = await browser.newContext({ javaScriptEnabled: false });
  const reader = await visitors.newPage();
  expect((await reader.goto(publicPath))?.status()).toBe(404);

  const reviewers = await browser.newContext({ javaScriptEnabled: false });
  const reviewer = await reviewers.newPage();
  await signIn(reviewer, 'dot@anytown.example', `/admin/review?for=${slug}`);
  const item = reviewer.locator('.review-item', { hasText: description });
  await item.getByRole('button', { name: 'Approve' }).click();
  await expect(reviewer).toHaveURL('/admin/review');
  await expect(item).toHaveCount(0);

  await reader.goto(publicPath);
  await expect(reader.getByRole('heading', { level: 1 })).toHaveText('Photo by E2E Painter');
  expect(await loadedWidth(reader, description)).toBeGreaterThan(0);
  await reader.getByRole('img', { name: description }).click();
  await expect(reader).toHaveURL(`${publicPath}-1600.webp`);

  await reviewer.goto(publicPath);
  await reviewer.getByRole('link', { name: 'decide about this photo' }).click();
  await reviewer.getByLabel('Reason').fill('Only a test');
  await reviewer.getByRole('button', { name: 'Hide this photo' }).click();
  await expect(reviewer.getByText('E2E Painter').first()).toBeVisible();
  await expect(reviewer.getByText('This photo is hidden.')).toBeVisible();
  await reader.goto(publicPath);
  await expect(reader.getByRole('heading', { level: 1 })).toHaveText('This photo was removed');
  await page.reload();
  await expect(page.getByText('A moderator took this photo off the site.')).toBeVisible();
  await reviewers.close();
  await visitors.close();
});

test('the form keeps the text when the file is wrong, and asks who made the photo', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'form');
  await signIn(page, 'millrat@anytown.example', `/account/photos/new?for=${slug}`);
  await expect(page.getByLabel('License or permission')).toBeHidden();
  await page.getByLabel('Someone else made it').check();
  await page.getByLabel('What does the photo show?').fill(slug);
  await page.getByLabel('Who?').fill('Marguerite Oddly');
  await page.getByLabel('License or permission').fill('She said yes');

  // The server answers before it has the whole file, and the browser still shows the answer.
  await choose(page, Buffer.concat([png(10, 10), Buffer.alloc(21_000_000)]));
  await send(page);
  await expect(page.getByRole('alert')).toContainText('the photo is larger than 20 MB');
  await choose(page, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
  await send(page);
  await expect(page.getByRole('alert')).toContainText('the file is not a photo');
  await expect(page.getByLabel('What does the photo show?')).toHaveValue(slug);
  await expect(page.getByLabel('Who?')).toHaveValue('Marguerite Oddly');

  await choose(page, png(300, 200));
  await send(page);
  // The photo of a trusted account is public at once.
  await page.getByRole('link', { name: 'its page' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Photo by Marguerite Oddly');
  await expect(page.getByText('She said yes')).toBeVisible();
  expect(await loadedWidth(page, slug)).toBeGreaterThan(0);
});

test('someone deletes their own photo for good', async ({ page, browser }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'delete');
  await signIn(page, 'millrat@anytown.example', `/account/photos/new?for=${slug}`);
  await page.getByLabel('What does the photo show?').fill(slug);
  await page.getByLabel('I took this photo').check();
  await choose(page, png(400, 300));
  await send(page);
  const publicPath = new URL(page.url()).pathname.replace('/account/photos', '/media');
  const reader = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
  await reader.goto(publicPath);
  expect(await loadedWidth(reader, slug)).toBeGreaterThan(0);

  await page.getByRole('link', { name: 'Delete this photo' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Delete this photo?');
  await page.getByRole('link', { name: 'Keep it' }).click();
  await page.getByRole('link', { name: 'Delete this photo' }).click();
  await page.getByRole('button', { name: 'Delete this photo' }).click();
  await expect(page.getByText('You deleted this photo.')).toBeVisible();
  await expect(page.getByText(slug)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Delete this photo' })).toHaveCount(0);

  await reader.goto(publicPath);
  await expect(reader.getByRole('heading', { level: 1 })).toHaveText('This photo was removed');
  expect((await reader.goto(`${publicPath}-320.webp`))?.status()).toBe(404);
  await reader.context().close();
});
