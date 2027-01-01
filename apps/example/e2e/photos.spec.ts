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

test('a correction by a new account waits until a moderator approves it', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'correction');
  const description = `A blue wall ${slug}`;
  await signIn(page, `${slug}@anytown.example`, `/account/photos/new?for=${slug}`, 'E2E Corrector');
  await page.getByLabel('What does the photo show?').fill(description);
  await page.getByLabel('I took this photo').check();
  await choose(page, png(400, 300));
  await send(page);
  const publicPath = new URL(page.url()).pathname.replace('/account/photos', '/media');
  const moderators = await browser.newContext({ javaScriptEnabled: false });
  const moderator = await moderators.newPage();
  await signIn(moderator, 'dot@anytown.example', `/admin/review?for=${slug}`);
  const item = moderator.locator('.review-item', { hasText: description });
  await item.getByRole('button', { name: 'Approve' }).click();
  await expect(item).toHaveCount(0);

  await page.goto(publicPath);
  await page.getByRole('link', { name: 'Correct the details' }).click();
  await expect(page.getByLabel('What does the photo show?')).toHaveValue(description);
  await expect(page.getByLabel('Maker’s name')).toBeHidden();
  await page.getByLabel('Someone else made it').check();
  await page.getByLabel('Maker’s name').fill('Marguerite Oddly');
  await page.getByLabel('License or permission').fill('She said yes');
  await page.getByLabel('Where is the original?').fill('https://pictures.example.org/walls/8');
  await page.getByRole('button', { name: 'Send this correction for review' }).click();
  await expect(page.getByText('Your correction is waiting for review')).toBeVisible();
  await page.goto(publicPath);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Photo by E2E Corrector');

  await moderator.goto('/admin/review');
  await expect(item).toContainText('Now: E2E Corrector, who uploaded it');
  await expect(item).toContainText('New: Marguerite Oddly');
  await expect(
    item.getByRole('link', { name: 'View the original on pictures.example.org' }),
  ).toBeVisible();
  await item.getByRole('button', { name: 'Approve correction' }).click();
  await expect(moderator).toHaveURL('/admin/review');
  await expect(item).toHaveCount(0);
  await page.goto(publicPath);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('By Marguerite Oddly');

  // The moderator corrects it at once, and has no choice to call it the uploader's own.
  await moderator.goto(publicPath);
  await moderator.getByRole('link', { name: 'Correct the details' }).click();
  await expect(moderator.getByRole('radio')).toHaveCount(0);
  await moderator.getByLabel('Maker’s name').fill('M. Oddly');
  await moderator.getByRole('button', { name: 'Save these details' }).click();
  await expect(moderator.getByRole('heading', { level: 1 })).toHaveText('By M. Oddly');
  await moderators.close();
});

test('the form keeps the text when the file is wrong, and asks who made the photo', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'form');
  await signIn(page, 'millrat@anytown.example', `/account/photos/new?for=${slug}`);
  await expect(page.getByLabel('License or permission')).toBeHidden();
  await expect(page.getByLabel('Where is the original?')).toBeHidden();
  await page.getByLabel('Someone else made it').check();
  await page.getByLabel('What does the photo show?').fill(slug);
  await page.getByLabel('Maker’s name').fill('Marguerite Oddly');
  await page.getByLabel('License or permission').fill('She said yes');
  const original = page.getByLabel('Where is the original?');
  await original.fill('https://pictures.example.org/walls/7');

  // The server answers before it has the whole file, and the browser still shows the answer.
  await choose(page, Buffer.concat([png(10, 10), Buffer.alloc(21_000_000)]));
  await send(page);
  await expect(page.getByRole('alert')).toContainText('The photo is larger than 20 MB');
  await choose(page, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
  await send(page);
  await expect(page.getByRole('alert')).toContainText('This site can’t use that file');
  await expect(page.getByLabel('What does the photo show?')).toHaveValue(slug);
  await expect(page.getByLabel('Maker’s name')).toHaveValue('Marguerite Oddly');
  await expect(original).toHaveValue('https://pictures.example.org/walls/7');

  await original.fill('pictures.example.org/walls/7');
  await choose(page, png(300, 200));
  await send(page);
  await expect(page.getByRole('alert')).toContainText('Enter the full web address of the original');
  await expect(original).toHaveValue('pictures.example.org/walls/7');
  await original.fill('https://pictures.example.org/walls/7');
  await choose(page, png(300, 200));
  await send(page);
  // The photo of a trusted account is public at once.
  await page.getByRole('link', { name: 'its public page' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('By Marguerite Oddly');
  await expect(page.getByText('She said yes')).toBeVisible();
  await expect(
    page.getByRole('link', {
      name: 'View the original on pictures.example.org (opens in a new tab)',
    }),
  ).toHaveAttribute('href', 'https://pictures.example.org/walls/7');
  expect(await loadedWidth(page, slug)).toBeGreaterThan(0);
});

test('someone deletes their own photo for good', async ({ page, browser }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'delete');
  await signIn(page, 'millrat@anytown.example', `/account/photos/new?for=${slug}`);
  await page.getByLabel('What does the photo show?').fill(slug);
  // A wrong address in a field that is hidden by now stops nothing.
  await page.getByLabel('Someone else made it').check();
  await page.getByLabel('Where is the original?').fill('maps');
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

  // The photo keeps its room before it loads, and is as wide as the text on a small screen.
  await page.setViewportSize({ width: 320, height: 640 });
  const image = page.getByRole('img', { name: slug });
  const sizeOf = async () => {
    const box = (await image.boundingBox())!;
    return [Math.round(box.width), Math.round(box.height)];
  };
  await image.scrollIntoViewIfNeeded();
  const loaded = await sizeOf();
  const textBox = await page.locator('.page-body').boundingBox();
  expect(loaded[0]).toBe(Math.round(textBox?.width ?? 0));
  expect((loaded[1] ?? 0) / (loaded[0] ?? 1)).toBeCloseTo(1500 / 600, 1);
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

test('every photo is as wide as the text on a phone, and nothing is cut off', async ({ page }) => {
  for (const [width, height] of [
    [390, 844],
    [360, 640],
  ] as const) {
    await page.setViewportSize({ width, height });
    // A tall main photo, a wide one, and photos in a text.
    for (const path of ['/anytown-water-tower', '/hartwell-feed-and-seed', '/founders-park']) {
      await page.goto(path);
      const text = await page.locator('.page-body').boundingBox();
      const photos = page.locator('.main-photo img, .photo-figure img');
      expect(await photos.count(), path).toBeGreaterThan(0);
      for (const photo of await photos.all()) {
        const where = `${path} at ${width}x${height}: ${await photo.getAttribute('alt')}`;
        const box = await photo.boundingBox();
        expect(box?.width, where).toBeCloseTo(text?.width ?? 0, 0);
        const shape =
          Number(await photo.getAttribute('width')) / Number(await photo.getAttribute('height'));
        expect((box?.width ?? 0) / (box?.height ?? 1), where).toBeCloseTo(shape, 1);
      }
    }
  }
});

test('a photo is as wide as the text on a wide screen, except a tall one at the top', async ({
  page,
}) => {
  // So low that a limit for the height would make the photos narrower.
  await page.setViewportSize({ width: 1280, height: 600 });
  for (const path of ['/hartwell-feed-and-seed', '/founders-park']) {
    await page.goto(path);
    const text = await page.locator('.page-body').boundingBox();
    const photos = page.locator('.main-photo img, .photo-figure img');
    expect(await photos.count(), path).toBeGreaterThan(0);
    for (const photo of await photos.all()) {
      const box = await photo.boundingBox();
      expect(box?.width, path).toBeCloseTo(text?.width ?? 0, 0);
      const shape =
        Number(await photo.getAttribute('width')) / Number(await photo.getAttribute('height'));
      expect((box?.width ?? 0) / (box?.height ?? 1), path).toBeCloseTo(shape, 1);
    }
  }

  await page.goto('/anytown-water-tower');
  const photo = await page.locator('.main-photo img').boundingBox();
  const caption = await page.locator('.main-photo figcaption').boundingBox();
  expect(photo?.height).toBeCloseTo(300, 0);
  expect(caption?.x).toBeGreaterThan((photo?.x ?? 0) + (photo?.width ?? 0));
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
