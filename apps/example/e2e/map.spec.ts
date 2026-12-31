import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { expectRoomForLargeText } from './checks.js';
import { mapView, openOnMap, pointOnMap } from './helpers.js';

/** Opens the home page and waits until the map has drawn its tiles and places. */
async function openMap(page: Page) {
  await page.goto('/');
  await expect(page.locator('[data-map][data-ready]')).toBeVisible({ timeout: 20_000 });
}

/** Fails the test for anything that the browser reports, such as a blocked file. */
function collectProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (!['error', 'warning'].includes(message.type())) return;
    // Software drawing in the test browser reports its own speed, and Playwright reports that
    // it blocks the service worker (playwright.config.ts).
    if (/GL Driver Message|registration blocked by Playwright/.test(message.text())) return;
    problems.push(message.text());
  });
  return problems;
}

/** Makes a browser that cannot draw. */
async function withoutWebGl(page: Page) {
  await page.addInitScript(() => {
    const canvas = (globalThis as unknown as { HTMLCanvasElement: { prototype: object } })
      .HTMLCanvasElement;
    Object.assign(canvas.prototype, { getContext: () => null });
  });
}

/** The places on the map that the tests press. At the start, the square is in a group. */
const SQUARE = [-100.0007, 40.0001] as const;
const FEED_STORE = [-99.9862, 40.0035] as const;
const ELEPHANT = [-100.0017, 40.0043] as const;
/** An event that no longer takes place, near a dairy. */
const RACE = [-100.0036, 39.9937] as const;
/** This café is alone until the history adds a theater beside it. */
const CAFE = [-100.00232, 39.99801] as const;
const THEATER = [-100.0027, 39.9989] as const;

/** Presses the map once, where a page with this location is. */
async function pressAt(page: Page, lng: number, lat: number) {
  await page.locator('.map-canvas').click({ position: await pointOnMap(page, lng, lat) });
}

test('the map draws with files from this site only, and breaks no security rule', async ({
  page,
}) => {
  const problems = collectProblems(page);
  const hosts = new Set<string>();
  const paths: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    // A picture that the page makes itself has no host.
    if (url.host) hosts.add(url.host);
    paths.push(url.pathname);
  });
  await openMap(page);
  expect([...hosts]).toEqual([new URL(page.url()).host]);
  expect(paths).toContain('/map/places.geojson');
  expect(paths.some((path) => /^\/map\/.*\.pmtiles$/.test(path))).toBe(true);
  expect(problems).toEqual([]);
});

/**
 * Presses the map and runs a script right after that, before an answer about a group can arrive.
 * The script can use `press`.
 */
async function pressThen(page: Page, [lng, lat]: readonly [number, number], script: string) {
  await page.evaluate(`{
    const canvas = document.querySelector('.maplibregl-canvas');
    const { left, top } = canvas.getBoundingClientRect();
    const press = ({ x, y }) => {
      for (const type of ['mousedown', 'mouseup', 'click'])
        canvas.dispatchEvent(
          new MouseEvent(type, { bubbles: true, clientX: left + x, clientY: top + y }),
        );
    };
    press(${JSON.stringify(await pointOnMap(page, lng, lat))});
    ${script}
  }`);
}

/** Changes to dark mode, and waits until the map is drawn again. */
async function goDark(page: Page, meanwhile = async () => {}) {
  const redrawn = page.evaluate(`new Promise((done) => {
    const map = document.querySelector('[data-map]');
    new MutationObserver((_, observer) => {
      if (!map.hasAttribute('data-ready')) return;
      observer.disconnect();
      done();
    }).observe(map, { attributeFilter: ['data-ready'] });
  })`);
  await page.emulateMedia({ colorScheme: 'dark' });
  await meanwhile();
  await redrawn;
}

test('a press on a place shows a card that leads to its page', async ({ page }) => {
  await openMap(page);
  await pressAt(page, ...FEED_STORE);
  const card = page.getByRole('group', { name: 'Places here' });
  await expect(card).toBeFocused();
  await expect(card.getByRole('link', { name: 'Hartwell Feed and Seed' })).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  await pressAt(page, ...FEED_STORE);
  await card.getByRole('link', { name: 'Hartwell Feed and Seed' }).click();
  await expect(page).toHaveURL('/hartwell-feed-and-seed');
});

test('on a wide screen, the card takes the place of the list beside the map', async ({ page }) => {
  await openMap(page);
  const list = page.getByRole('heading', { name: 'Places', exact: true });
  const below = page.getByRole('heading', { name: 'Recently edited' });
  const map = await page.locator('.map').boundingBox();
  expect((await list.boundingBox())!.x).toBeGreaterThan(map!.x + map!.width);
  const top = () =>
    page.evaluate('window.scrollY').then(async (y) => {
      return Number(y) + (await below.boundingBox())!.y;
    });
  const before = await top();

  await pressAt(page, ...FEED_STORE);
  const card = page.getByRole('group', { name: 'Places here' });
  expect((await card.boundingBox())!.x).toBeGreaterThan(map!.x + map!.width);
  await expect(list).toBeHidden();
  expect(await top()).toBe(before);
  await card.getByRole('button', { name: 'Close' }).click();
  await expect(list).toBeVisible();
});

test('on a phone, the card is on the screen and covers no part of the map', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openMap(page);
  // Several places are close together here.
  await openOnMap(page, ...SQUARE);
  const card = page.getByRole('group', { name: 'Places here' });
  await expect(card.getByRole('link', { name: 'Courthouse Square' })).toBeInViewport();
  const map = await page.locator('.map').boundingBox();
  const below = await card.boundingBox();
  expect(below!.y).toBeGreaterThanOrEqual(map!.y + map!.height);

  await card.getByRole('button', { name: 'Close' }).click();
  await expect(card).toBeHidden();
  await expect(page.locator('.maplibregl-canvas')).toBeFocused();
});

test('the history stays off the map until the reader asks', async ({ page }) => {
  const problems = collectProblems(page);
  await openMap(page);
  const boxes = page.getByRole('group', { name: 'Also show on the map' });
  const history = boxes.getByRole('checkbox', { name: /^History \(\d+\)$/ });
  await expect(boxes.getByRole('checkbox')).toHaveCount(1);
  await expect(history).not.toBeChecked();
  const card = page.getByRole('group', { name: 'Places here' });
  const row = (title: string) => card.getByRole('listitem').filter({ hasText: title });

  await pressAt(page, ...ELEPHANT);
  await expect(row('The Elephant of 1926')).toHaveCount(0);
  await pressAt(page, ...RACE);
  await expect(row('Little Muddy Bathtub Race')).toHaveCount(0);
  await expect(row('Fairweather Dairy')).toBeVisible();

  await history.check();
  await expect(card).toBeHidden();
  await pressAt(page, ...ELEPHANT);
  await expect(row('The Elephant of 1926')).toBeVisible();
  await pressAt(page, -99.9983, 39.9933);
  await expect(row("Anytown's 150th Birthday")).toBeVisible();
  // A place that is gone and an event that no longer takes place come with the history.
  await openOnMap(page, ...THEATER);
  await expect(row('The Bijou')).toContainText('Theater · Former');
  await openMap(page);
  await openOnMap(page, ...RACE);
  await expect(row('Little Muddy Bathtub Race')).toContainText('Ended');
  expect(problems).toEqual([]);
});

test('the choice to see the history stays', async ({ page }) => {
  await openMap(page);
  const history = page.getByRole('checkbox', { name: /^History/ });
  await history.check();
  await openMap(page);
  await expect(history).toBeChecked();
  const elephant = page.getByRole('link', { name: 'The Elephant of 1926' });
  await pressAt(page, ...ELEPHANT);
  await expect(elephant).toBeVisible();
  await history.uncheck();
  await openMap(page);
  await expect(history).not.toBeChecked();
  await pressAt(page, ...ELEPHANT);
  await expect(elephant).toHaveCount(0);
});

test('a weekly market shows from the start, because it still takes place', async ({ page }) => {
  await openMap(page);
  await openOnMap(page, -100.0009, 40.0004);
  await expect(page.getByRole('link', { name: 'Saturday Farmers Market' })).toBeVisible();
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`a press on a group moves closer until it splits, motion: ${reducedMotion}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await openMap(page);
    const start = await mapView(page);
    const card = page.getByRole('group', { name: 'Places here' });
    await pressAt(page, ...FEED_STORE);
    await expect(card).toBeVisible();

    await pressAt(page, ...SQUARE);
    await expect.poll(() => mapView(page)).not.toBe(start);
    await expect(card).toBeHidden();
    expect(Number((await mapView(page)).split(',')[2])).toBeGreaterThan(14);
    await openOnMap(page, ...SQUARE);
    await expect(card.getByRole('link', { name: 'Courthouse Square' })).toBeVisible();
  });
}

/** The requests for the places, from now on. */
function countPlacesRequests(page: Page): string[] {
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/map/places.geojson')) requests.push(request.url());
  });
  return requests;
}

/** Presses the map where a group has to be: the map moves, and no card shows. */
async function expectGroupAt(page: Page, point: readonly [number, number]) {
  const before = await mapView(page);
  await pressAt(page, ...point);
  await expect.poll(() => mapView(page)).not.toBe(before);
  await expect(page.locator('.map-card')).toBeHidden();
}

test('the groups count what the map shows, and the places load once', async ({ page }) => {
  const requests = countPlacesRequests(page);
  await openMap(page);
  await pressAt(page, ...CAFE);
  await expect(page.getByRole('link', { name: 'The Quiet Acorn Café' })).toBeVisible();
  await page.getByRole('checkbox', { name: /^History/ }).check();
  await expectGroupAt(page, CAFE);
  expect(requests).toHaveLength(1);

  // The map starts with the choice from before.
  await openMap(page);
  await expectGroupAt(page, CAFE);
  expect(requests).toHaveLength(2);
});

test('dark mode keeps the groups, also with a new choice in the same moment', async ({ page }) => {
  const requests = countPlacesRequests(page);
  await openMap(page);
  // The style with the other colors is still on its way.
  await goDark(page, () => page.getByRole('checkbox', { name: /^History/ }).check());
  await expectGroupAt(page, CAFE);
  expect(requests).toHaveLength(1);
});

test('an answer about a group that comes too late moves nothing', async ({ page }) => {
  await openMap(page);
  const start = await mapView(page);
  const card = page.getByRole('group', { name: 'Places here' });

  const store = JSON.stringify(await pointOnMap(page, ...FEED_STORE));
  await pressThen(page, SQUARE, `press(${store});`);
  await expect(card.getByRole('link', { name: 'Hartwell Feed and Seed' })).toBeVisible();
  // Long enough for the answer.
  await page.waitForTimeout(500);
  expect(await mapView(page)).toBe(start);
  await expect(card).toBeVisible();

  await pressThen(page, SQUARE, `document.querySelector('.map-layers input').click();`);
  await page.waitForTimeout(500);
  expect(await mapView(page)).toBe(start);

  await pressThen(page, SQUARE, `document.querySelector('.map-zoom button:last-child').click();`);
  await expect.poll(() => mapView(page)).toMatch(/,13$/);
});

test('the checkbox and dark mode work without a connection', async ({ page, context }) => {
  await openMap(page);
  await context.setOffline(true);
  await page.getByRole('checkbox', { name: /^History/ }).check();
  const elephant = page.getByRole('link', { name: 'The Elephant of 1926' });
  await pressAt(page, ...ELEPHANT);
  await expect(elephant).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await goDark(page);
  await pressAt(page, ...ELEPHANT);
  await expect(elephant).toBeVisible();
});

test('a site without a checkbox shows every place', async ({ page }) => {
  await page.route('/', async (route) => {
    const answer = await route.fetch();
    const html = (await answer.text()).replace(/<div class="map-layers"[^>]*><\/div>/, '');
    await route.fulfill({ response: answer, body: html });
  });
  await openMap(page);
  await expect(page.locator('.map-layers')).toHaveCount(0);
  await pressAt(page, ...ELEPHANT);
  await expect(page.getByRole('link', { name: 'The Elephant of 1926' })).toBeVisible();
});

test('the map and the page still work if the places don’t load', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  for (const status of [0, 503]) {
    await page.route('**/map/places.geojson', (route) =>
      status ? route.fulfill({ status, body: 'Sorry' }) : route.abort(),
    );
    const warning = page.waitForEvent('console', (message) =>
      message.text().startsWith('The places on the map couldn’t load.'),
    );
    await openMap(page);
    await warning;
    await page.getByRole('checkbox', { name: /^History/ }).click();
    await pressAt(page, ...FEED_STORE);
    await expect(page.locator('.map-card')).toBeHidden();
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await expect.poll(() => mapView(page)).toMatch(/,15$/);
    await expect(page.getByRole('link', { name: 'All place types' })).toBeVisible();
    await page.unroute('**/map/places.geojson');
  }
  expect(errors).toEqual([]);
});

test('the checkbox works in a browser that refuses storage', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      get() {
        throw new Error('denied');
      },
    });
  });
  await openMap(page);
  await page.getByRole('checkbox', { name: /^History/ }).check();
  await pressAt(page, ...ELEPHANT);
  await expect(page.getByRole('link', { name: 'The Elephant of 1926' })).toBeVisible();
});

test('on a phone, the checkbox is below the map and large enough for a finger', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/');
  // The row keeps its space before the map is there, so nothing moves.
  const below = page.locator('.home-side');
  const before = await below.boundingBox();
  await expect(page.locator('[data-map][data-ready]')).toBeVisible({ timeout: 20_000 });
  const map = await page.locator('.map').boundingBox();
  const box = await page.locator('.map-layers label').boundingBox();
  expect(box!.y).toBeGreaterThanOrEqual(map!.y + map!.height);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect((await below.boundingBox())!.y).toBe(before!.y);
});

test('the wheel scrolls the page and not the map, and the buttons zoom', async ({ page }) => {
  await openMap(page);
  await page.locator('.map-canvas').hover();
  await page.mouse.wheel(0, 300);
  await expect.poll(() => page.evaluate('window.scrollY')).toBeGreaterThan(0);

  const parts: string[] = [];
  page.on('request', (request) => parts.push(request.url()));
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await expect.poll(() => parts.some((url) => url.endsWith('.pmtiles'))).toBe(true);
});

test('the map follows a change to dark mode', async ({ page }) => {
  const problems = collectProblems(page);
  await openMap(page);
  await goDark(page);
  expect(problems).toEqual([]);
});

test('a browser without WebGL keeps the text, and does not download the map', async ({ page }) => {
  await withoutWebGl(page);
  const scripts: string[] = [];
  page.on('request', (request) => scripts.push(request.url()));
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Every place on the map is also in the lists.')).toBeVisible();
  expect(scripts.filter((url) => url.includes('map-library'))).toEqual([]);
  await expect(page.locator('.map-layers')).toBeHidden();
  await expectRoomForLargeText(page, 'home without a map');
});

test('the page of a place has a small map of its own, which does not move', async ({ page }) => {
  const problems = collectProblems(page);
  const paths: string[] = [];
  page.on('request', (request) => paths.push(new URL(request.url()).pathname));
  await page.goto('/hartwell-feed-and-seed');
  const map = page.getByRole('img', { name: /^Map of the streets around Hartwell/ });
  await expect(map).toHaveAttribute('data-ready', '', { timeout: 20_000 });
  await expect(map.getByRole('button')).toHaveCount(0);
  // The Tab key passes it.
  await expect(page.locator('.maplibregl-canvas')).toHaveAttribute('tabindex', '-1');
  expect(paths.some((path) => path.endsWith('.pmtiles'))).toBe(true);
  expect(paths).not.toContain('/map/places.geojson');
  expect(problems).toEqual([]);
});

test('the page of a place that is gone still has its small map', async ({ page }) => {
  await page.goto('/the-bijou');
  const map = page.getByRole('img', { name: /^Map of the streets around The Bijou/ });
  await expect(map).toHaveAttribute('data-ready', '', { timeout: 20_000 });
  await expect(page.locator('.page-meta')).toContainText('Theater Former');
});

test('the credit is small, stays below the map, and has room for a finger', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  for (const path of ['/', '/hartwell-feed-and-seed']) {
    await page.goto(path);
    await expect(page.locator('[data-map][data-ready]')).toBeAttached({ timeout: 20_000 });
    const link = page.locator('.map-credit a');
    await expect(link).toBeVisible();
    await expect(link).toHaveCSS('font-size', '12px');
    const lines = await link.evaluate((a) => [...a.getClientRects()].map((line) => line.height));
    // The smallest target of WCAG 2.2 (2.5.8).
    for (const height of lines) expect(height, path).toBeGreaterThanOrEqual(24);
    const map = await page.locator('[data-map]').boundingBox();
    const target = await link.boundingBox();
    expect(target?.y, path).toBeGreaterThanOrEqual((map?.y ?? 0) + (map?.height ?? Infinity));
  }
});

test('on a phone, the small map loads only when the reader comes near it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 });
  const urls: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  await page.goto('/anytown-water-tower');
  await page.waitForLoadState('networkidle');
  const library = () => urls.some((url) => url.includes('map-library'));
  expect(library()).toBe(false);
  await page.locator('.place-map').scrollIntoViewIfNeeded();
  await expect.poll(library).toBe(true);
});

test('a page of a place without WebGL has the link and no empty map', async ({ page }) => {
  await withoutWebGl(page);
  await page.goto('/hartwell-feed-and-seed');
  await expect(page.locator('.place-map')).toBeHidden();
  await expect(
    page.getByRole('link', { name: /^Open 40\.00350, -99\.98620 in maps/ }),
  ).toBeVisible();
});

for (const [device, userAgent, start, newTab] of [
  // An app opens without a tab. A website gets a new one.
  [
    'an Android phone',
    'Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/142.0',
    'geo:40.00350,-99',
    false,
  ],
  [
    'an iPhone',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)',
    'https://maps.apple.com/',
    false,
  ],
  [
    'a Mac',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/142.0',
    'https://maps.apple.com/',
    true,
  ],
  ['a PC', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'https://www.openstreetmap.org/', true],
] as const) {
  test(`the link of a place opens the maps of ${device}`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({ userAgent, baseURL: baseURL ?? '' });
    const page = await context.newPage();
    await page.goto('/hartwell-feed-and-seed');
    const link = page.getByRole('link', { name: /in maps/ });
    await expect.poll(() => link.getAttribute('href')).toContain(start);
    await expect(link).toHaveAccessibleName(
      `Open 40.00350, -99.98620 in maps${newTab ? ' (opens in a new tab)' : ''}`,
    );
    expect(await link.getAttribute('target')).toBe(newTab ? '_blank' : null);
    await expect(link).toHaveClass(newTab ? 'external-link' : '');
    await context.close();
  });
}
