import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { chooseMarkdown, openOnMap, signIn, textBox, uniqueSlug } from './helpers.js';

// The service worker runs only in this file's project.

/** The addresses in one of the browser's caches. A string, because the types here are not the browser's. */
function keptUrls(page: Page, cache: 'pages' | 'files' | 'map' | 'assets'): Promise<string[]> {
  return page.evaluate(
    `caches.open('gazetteer-${cache}').then((c) => c.keys()).then((keys) => keys.map((k) => k.url))`,
  );
}

const keptPaths = async (page: Page) =>
  (await keptUrls(page, 'pages')).map((url) => new URL(url).pathname);

/** Waits until the browser holds a copy of each path. */
async function expectKept(page: Page, ...paths: string[]) {
  await expect.poll(() => keptPaths(page)).toEqual(expect.arrayContaining(paths));
}

/** Fails the test for a page error, or for anything that the security policy blocks. */
function collectProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (/Content Security Policy|could not be kept|cannot be kept/.test(message.text()))
      problems.push(message.text());
  });
  return problems;
}

test('a question that was withdrawn leaves the copies, and a list with filters never gets in', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'question');
  await signIn(page, 'alum88@anytown.example', '/account/questions/new?page=hollis-family-farm');
  await page.getByLabel('Your question').fill(`Who built the barn ${slug}?`);
  await page.getByLabel('Something is missing').check();
  await page.getByRole('button', { name: 'Ask this question' }).click();
  await page.getByRole('link', { name: 'Go to the public page of this question' }).click();
  const { pathname } = new URL(page.url());
  await page.goto('/questions?type=wrong');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Open questions');
  await page.goto('/luckys-diner');
  await expectKept(page, pathname, '/luckys-diner');
  expect(await keptPaths(page)).not.toContain('/questions');

  await page.goto(`/account${pathname}`);
  await page.getByRole('button', { name: 'Withdraw this question' }).click();
  await expect(page.getByText('You withdrew this question')).toBeVisible();
  expect((await page.goto(pathname))?.status()).toBe(404);
  await expect.poll(() => keptPaths(page)).not.toContain(pathname);
  expect((await keptPaths(page)).filter((path) => path.startsWith('/account'))).toEqual([]);
});

test('pages that were opened before work without a connection, the first one too', async ({
  page,
  context,
}) => {
  const problems = collectProblems(page);
  await page.goto('/luckys-diner');
  await expectKept(page, '/offline', '/luckys-diner');
  await page.goto('/types/park');
  await expectKept(page, '/types/park');
  await expect(page.locator('.offline-bar')).toHaveCount(0);
  // The server redirects this address to the page, which must not cost us the copy.
  await page.goto('/luckys-diner/');
  await expect(page).toHaveURL('/luckys-diner');

  await context.setOffline(true);
  await page.goto('/luckys-diner');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Lucky/);
  await expect(page.getByRole('status').filter({ hasText: 'No connection' })).toContainText(
    /This is a copy from .*\d/,
  );
  // The page has its look: the font of the headings and the colors come from the stylesheet.
  expect(
    await page.evaluate("document.fonts.load('700 1rem Overpass').then((f) => f.length)"),
  ).toBe(1);
  await expect(page.locator('.offline-bar')).toHaveCSS('position', 'sticky');
  await page.goto('/types/park/?from=mail');
  await expect(page.locator('.offline-bar')).toBeVisible();

  // The icons are kept with the pages, and the security policy lets a page show them.
  const kept = (await keptUrls(page, 'assets')).join(' ');
  expect(kept).toMatch(/\/assets\/icon-\w+\.svg/);
  expect(kept).toMatch(/\/assets\/apple-touch-icon-\w+\.png/);
  for (const rel of ['icon"][type="image/svg+xml', 'apple-touch-icon'])
    expect(
      await page.evaluate(
        `new Promise((done) => {
          const image = new Image();
          image.onload = () => done(image.naturalWidth > 0);
          image.onerror = () => done(false);
          image.src = document.querySelector('link[rel="${rel}"]').getAttribute('href');
        })`,
      ),
      rel,
    ).toBe(true);

  await context.setOffline(false);
  await page.getByRole('button', { name: 'Load the current page' }).click();
  await expect(page.locator('.offline-bar')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('other pages say that there is no connection, and list the pages on the device', async ({
  page,
  context,
}) => {
  await page.goto('/luckys-diner');
  await expectKept(page, '/offline', '/luckys-diner');
  await page.goto('/recent');
  await expectKept(page, '/recent');
  await page.goto('/');
  await expectKept(page, '/');

  await context.setOffline(true);
  await page.goto('/pratts-grist-mill');
  await expect(page.getByRole('heading', { name: 'No connection' })).toBeVisible();
  const saved = page.locator('[data-saved-pages] li');
  await expect(saved).toHaveText(['The Anytown Gazetteer', 'Recent changes', /Lucky/]);
  await saved.nth(2).getByRole('link').click();
  await expect(page).toHaveURL('/luckys-diner');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Lucky/);

  await page.getByRole('searchbox').or(page.getByRole('combobox')).first().fill('mill');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/search?q=mill');
  await expect(page.getByRole('heading', { name: 'No connection' })).toBeVisible();
  await context.setOffline(false);
  await page.getByRole('link', { name: 'Try again' }).click();
  await expect(page).toHaveURL('/search?q=mill');
  await expect(page.getByRole('heading', { name: 'Search', exact: true })).toBeVisible();
});

test('the map draws again without a connection', async ({ page, context }) => {
  await page.goto('/');
  await expectKept(page, '/offline', '/');
  await page.reload();
  const map = page.locator('[data-map][data-ready]');
  await expect(map).toBeVisible({ timeout: 20_000 });
  const files = async () => (await keptUrls(page, 'map')).length;
  await expect.poll(files).toBeGreaterThan(1);
  await page.waitForLoadState('networkidle');

  // Chromium also keeps assets and tiles in its own cache. Without it, only our copies are left.
  const session = await context.newCDPSession(page);
  await session.send('Network.clearBrowserCache');
  await context.setOffline(true);
  await page.goto('/');
  await expect(page.locator('.offline-bar')).toBeVisible();
  await expect(map).toBeVisible({ timeout: 20_000 });
  // The places are there too.
  await openOnMap(page, -99.9862, 40.0035);
  await expect(page.getByRole('link', { name: 'Hartwell Feed and Seed' })).toBeVisible();
});

test('an edit shows at once, and the copy is the new version', async ({
  page,
  context,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'offline');
  // The first version has a picture that only Markdown can hold.
  await chooseMarkdown(page);
  const publish = async (text: string) => {
    await page.goto(`/edit/${slug}`);
    await textBox(page).fill(text);
    await page.getByRole('button', { name: 'Publish' }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}$`));
    await expect(page.locator('main')).toContainText(text);
  };
  const keptText = () =>
    page.evaluate(async (path) => {
      const copy = await (await caches.open('gazetteer-pages')).match(path);
      return (await copy?.text()) ?? '';
    }, `/${slug}`);

  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  await expectKept(page, '/offline');
  await page.getByLabel('Kind of page').selectOption('topic');
  await textBox(page).fill('The first version. ![Mine](/account)');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.locator('main')).toContainText('The first version.');
  // The form led to this page, and it still counts as opened.
  await expect.poll(keptText).toContain('The first version.');
  await publish('The second version.');
  await expect.poll(keptText).toContain('The second version.');

  // Nothing that belongs to one visitor is on the device.
  await page.goto('/account');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your account');
  await page.goto(`/${slug}`);
  const paths = await keptPaths(page);
  const files = (await keptUrls(page, 'files')).map((url) => new URL(url).pathname);
  // The first version showed the account page as a picture, which any editor can write.
  expect(
    [...paths, ...files].filter((path) => /^\/(?:edit|account|login|admin)/.test(path)),
  ).toEqual([]);

  await context.setOffline(true);
  await page.goto(`/edit/${slug}`);
  await expect(page.getByRole('heading', { name: 'No connection' })).toBeVisible();
});

test('a kept page shows how long ago an edit is now, not when the page was kept', async ({
  page,
  context,
}) => {
  await page.goto('/luckys-diner');
  await expectKept(page, '/luckys-diner');
  const time = page.locator('.page-updated time');
  const edited = Date.parse((await time.getAttribute('datetime')) ?? '');
  await context.setOffline(true);
  for (const minutes of [5, 50]) {
    await page.clock.setFixedTime(edited + minutes * 60_000);
    await page.goto('/luckys-diner');
    await expect(page.locator('.offline-bar')).toBeVisible();
    await expect(time).toHaveText(new RegExp(`^${minutes} minutes ago \\(.*\\d{4}\\)$`));
  }
});

test('a page keeps a WebP file of its photo, and never the JPEG file', async ({
  page,
  context,
}) => {
  const photosKept = async () =>
    (await keptUrls(page, 'files')).filter((url) => url.includes('/media/'));
  const width = () =>
    page
      .locator('.main-photo img')
      .evaluate((image) => (image as unknown as { naturalWidth: number }).naturalWidth);

  // The first page of a visit comes before the service worker, and the second one through it.
  for (const [index, path] of ['/anytown-water-tower', '/hartwell-feed-and-seed'].entries()) {
    await page.goto(path);
    await expectKept(page, path);
    const middle = async () =>
      (await photosKept()).filter((url) => url.endsWith('-800.webp')).length;
    await expect.poll(middle).toBe(index + 1);
  }
  expect((await photosKept()).filter((url) => !url.endsWith('.webp'))).toEqual([]);
  await context.setOffline(true);
  await page.goto('/anytown-water-tower');
  await expect(page.locator('.offline-bar')).toBeVisible();
  await expect.poll(width).toBeGreaterThan(0);
});
