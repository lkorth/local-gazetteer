import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { png, signIn, uniqueSlug } from './helpers.js';

// These tests run with JavaScript turned off. Each one makes its own accounts and photos, because
// all tests share one database.

const choose = (page: Page, buffer: Buffer) =>
  page
    .getByLabel('The photo', { exact: true })
    .setInputFiles({ name: 'IMG 0001.png', mimeType: 'image/png', buffer });
const send = (page: Page) => page.getByRole('button', { name: 'Upload photo' }).click();

/** The width that the browser found in the file, or 0 if it shows no picture. */
const loadedWidth = async (page: Page, description: string) => {
  const image = page.getByRole('img', { name: description });
  // A lazy picture loads only near the screen, and the page is there before the picture.
  await image.scrollIntoViewIfNeeded();
  await expect.poll(() => image.evaluate((it) => (it as unknown as Img).complete)).toBe(true);
  return image.evaluate((it) => (it as unknown as Img).naturalWidth);
};
type Img = { complete: boolean; naturalWidth: number };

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
  await expect(page.getByText('This photo is waiting for review.')).toBeVisible();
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
  await reviewer.getByRole('link', { name: 'Moderate this photo' }).click();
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
  await page.getByLabel('Someone else took it').check();
  await page.getByLabel('What does the photo show?').fill(slug);
  await page.getByLabel('Photographer’s name').fill('Marguerite Oddly');
  await page.getByLabel('License or permission').fill('She said yes');

  // The server answers before it has the whole file, and the browser still shows the answer.
  await choose(page, Buffer.concat([png(10, 10), Buffer.alloc(21_000_000)]));
  await send(page);
  await expect(page.getByRole('alert')).toContainText('The photo is larger than 20 MB');
  await choose(page, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
  await send(page);
  await expect(page.getByRole('alert')).toContainText('This site can’t use that file');
  await expect(page.getByLabel('What does the photo show?')).toHaveValue(slug);
  await expect(page.getByLabel('Photographer’s name')).toHaveValue('Marguerite Oddly');

  await choose(page, png(300, 200));
  await send(page);
  // The photo of a trusted account is public at once.
  await page.getByRole('link', { name: 'its public page' }).click();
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
  await page.getByRole('link', { name: 'Keep this photo' }).click();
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

test('a photo gets into a page without a script, and leaves it when its uploader deletes it', async ({
  page,
  context,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'in-text');
  await signIn(page, 'millrat@anytown.example', `/edit/${slug}`);
  const text = page.getByLabel('Text', { exact: true });
  await text.fill('Before the photo.');
  const opened = context.waitForEvent('page');
  await page.getByRole('link', { name: 'Add a photo (opens in a new tab)' }).click();
  const form = await opened;
  await form.getByLabel('What does the photo show?').fill(`A wall [${slug}]`);
  await form.getByLabel('I took this photo').check();
  await choose(form, png(600, 1500));
  await send(form);
  const line = await form.getByLabel('paste this line into the page’s text').inputValue();
  const id = /\/media\/([0-9a-f]{32})/.exec(line)?.[1] ?? '';

  await expect(text).toHaveValue('Before the photo.');
  await text.fill(`Before the photo.\n\n${line}\n\n${line.replace(id, '0'.repeat(32))}`);
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByRole('heading', { name: 'Preview' })).toBeVisible();
  expect(await loadedWidth(page, `A wall [${slug}]`)).toBeGreaterThan(0);
  await expect(page.locator('.notice', { hasText: 'no photo to show' })).toContainText(
    '/media/000',
  );
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);

  // The photo keeps its room before it loads, and fits a small screen.
  await page.setViewportSize({ width: 320, height: 640 });
  const image = page.getByRole('img', { name: slug });
  const sizeOf = async () => {
    const box = (await image.boundingBox())!;
    return [Math.round(box.width), Math.round(box.height)];
  };
  await image.scrollIntoViewIfNeeded();
  const loaded = await sizeOf();
  expect(loaded[0]).toBeLessThanOrEqual(320);
  expect(loaded[1]).toBeLessThanOrEqual(640);
  await page.route(/\.(?:webp|jpg)$/, (route) => route.abort());
  await page.reload();
  expect(await sizeOf()).toEqual(loaded);

  await form.getByRole('link', { name: 'Delete this photo' }).click();
  await expect(form.getByRole('link', { name: /e2e in text/i })).toBeVisible();
  await form.getByRole('button', { name: 'Delete this photo' }).click();
  await expect(form.getByText('You deleted this photo.')).toBeVisible();
  await page.reload();
  await expect(page.locator('.page-body')).toContainText('This photo was removed');
  await expect(page.locator('.page-body')).not.toContainText(slug);
  await expect(page.locator('.page-body').getByRole('img')).toHaveCount(0);
});

test('a main photo leaves room for the title and the text on a phone', async ({ page }) => {
  for (const [width, height] of [
    [390, 844],
    [360, 640],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const path of ['/anytown-water-tower', '/hartwell-feed-and-seed']) {
      await page.goto(path);
      expect(await page.locator('.main-photo img').getAttribute('loading')).toBeNull();
      const isInView = (selector: string, lines: number) =>
        page.locator(selector).evaluate((element, wanted) => {
          const view = globalThis as unknown as {
            innerHeight: number;
            getComputedStyle: (of: unknown) => { lineHeight: string };
          };
          const box = (
            element as unknown as { getBoundingClientRect: () => { top: number } }
          ).getBoundingClientRect();
          const line = parseFloat(view.getComputedStyle(element).lineHeight);
          return box.top >= 0 && box.top + wanted * line <= view.innerHeight;
        }, lines);
      const where = `${path} at ${width}x${height}`;
      expect(await isInView('h1', 1), where).toBe(true);
      expect(await isInView('.page-body p >> nth=0', 2), where).toBe(true);
    }
  }
});

test('an editor pastes a main photo, and takes it off again', async ({ page }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'main');
  await signIn(page, 'alum88@anytown.example', `/account/photos/new?for=${slug}`);
  await page.getByLabel('What does the photo show?').fill('A tall wall');
  await page.getByLabel('I took this photo').check();
  await choose(page, png(600, 900));
  await send(page);
  const line = await page.locator('input[data-photo-line]').inputValue();

  await page.goto(`/edit/${slug}`);
  await page.getByLabel('Text', { exact: true }).fill('Words.');
  const other = page.getByLabel('Another photo');
  await other.fill('the wall');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('alert')).toContainText('“Main photo” needs the line or web address');
  await expect(other).toHaveValue('the wall');
  await other.fill(line);
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.locator('.editor-preview .main-photo')).toBeVisible();
  // The form comes back as it was sent.
  await expect(page.getByRole('radio', { name: 'No main photo' })).toBeChecked();
  await expect(other).toHaveValue(line);
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  expect(await loadedWidth(page, 'A tall wall')).toBeGreaterThan(0);
  await expect(page.locator('meta[property="og:image"]')).toHaveCount(1);

  await page.goto(`/edit/${slug}`);
  await page.getByRole('radio', { name: 'No main photo' }).check();
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  await expect(page.getByRole('img', { name: 'A tall wall' })).toHaveCount(0);
  await expect(page.locator('meta[property^="og:image"]')).toHaveCount(0);
});
