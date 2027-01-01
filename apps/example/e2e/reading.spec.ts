import { expect, test } from '@playwright/test';

test('home page shows groups of places, areas and recent edits', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('The Anytown Gazetteer');
  await expect(page.getByRole('link', { name: 'History and culture' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'North Hill' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recently edited' })).toBeVisible();
});

test('a reader can browse from a group to a place type to a place', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'History and culture' }).click();
  await expect(page).toHaveURL('/types/history-and-culture');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('History and culture');
  await page.getByRole('link', { name: 'Statues and monuments' }).click();
  await expect(page).toHaveURL('/types/monument');
  await page.getByRole('link', { name: 'Statue of Cornelius Pratt' }).click();
  await expect(
    page.locator('.page-meta').getByRole('link', { name: 'Statue or monument' }),
  ).toBeVisible();
});

test('the place type index lists the types under their groups', async ({ page }) => {
  await page.goto('/types');
  const group = page.locator('.type-group').filter({ hasText: 'Food and drink' });
  await expect(group.getByRole('link', { name: 'Cafés' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Golf courses' })).toHaveCount(0);
});

test('a reader can browse from an area to a place and follow a wiki link', async ({ page }) => {
  await page.goto('/neighborhoods');
  await page.getByRole('link', { name: 'Old Town' }).first().click();
  await expect(page).toHaveURL('/neighborhoods/old-town');
  await page
    .locator('.area-pages')
    .getByRole('link', { name: 'Statue of Cornelius Pratt' })
    .click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Statue of Cornelius Pratt');
  await page.locator('.page-body').getByRole('link', { name: 'Courthouse Square' }).first().click();
  await expect(page).toHaveURL('/courthouse-square');
  await expect(page.getByRole('heading', { name: 'Pages that link here' })).toBeVisible();
});

test('the pumpkin weigh-off page lists ten years of champions', async ({ page }) => {
  await page.goto('/great-anytown-pumpkin-weigh-off');
  const rows = page.locator('table').first().locator('tbody tr');
  await expect(rows).toHaveCount(10);
  await expect(rows.first()).toContainText('2026');
});

test('place type and tag listings link to their pages', async ({ page }) => {
  await page.goto('/types/school');
  await expect(page.getByRole('link', { name: 'Anytown High School' })).toBeVisible();
  await page.goto('/anytown-high-school');
  await page.getByRole('link', { name: 'school lore' }).click();
  await expect(page).toHaveURL('/tags/school-lore');
  await expect(page.getByRole('link', { name: 'The Tunnel Under North Hill' })).toBeVisible();
});

test('what belongs to the past comes last in the listings, and its page says so', async ({
  page,
}) => {
  await page.goto('/neighborhoods/riverside');
  const listing = page.locator('.area-pages');
  await expect(listing.getByRole('heading', { level: 3 })).toHaveText([
    'No longer here',
    'No longer taking place',
  ]);
  const former = listing.locator('h3 + ul').getByRole('link');
  await expect(former).toHaveText(['Anytown Depot', 'Little Muddy Bathtub Race']);
  await former.first().click();
  await expect(page.locator('.page-meta')).toContainText('Former');
  await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(0);

  await page.goto('/events/festivals');
  await expect(page.getByRole('heading', { level: 3 })).toHaveText('No longer taking place');
  await page.locator('h3 + ul').getByRole('link', { name: 'Little Muddy Bathtub Race' }).click();
  await expect(page.locator('.page-meta')).toContainText('Festival Ended in Riverside');
  await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(0);
});

test('recent changes lists edits with authors', async ({ page }) => {
  await page.goto('/recent');
  await expect(page.locator('.recent-list li')).toHaveCount(100);
  // Each day has a heading, and each row leads to what that edit changed.
  await expect(page.getByRole('heading', { level: 2 }).first()).toHaveText(/\d{4}$/);
  const row = page.locator('.recent-list li').first();
  const title = await row.getByRole('link').first().innerText();
  await row.getByRole('link', { name: `See what changed on ${title}` }).click();
  await expect(page).toHaveURL(/\/edit\/.+\/revisions\/./);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Edit from /);
});

test('the footer of every page leads to the writing guide', async ({ page }) => {
  // A page of the wiki, a listing, and a page that the server builds for each request.
  for (const path of ['/pratts-grist-mill', '/types', '/search']) {
    await page.goto(path);
    await page
      .getByRole('contentinfo')
      .getByRole('link', { name: 'Writing for the Gazetteer' })
      .click();
    await expect(page).toHaveURL('/writing-for-the-gazetteer');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Writing for the Gazetteer');
  }
});

test('the privacy page is one step away from every page, and from the email field', async ({
  page,
}) => {
  for (const path of ['/pratts-grist-mill', '/types', '/search']) {
    await page.goto(path);
    await page
      .getByRole('contentinfo')
      .getByRole('link', { name: 'Privacy Policy', exact: true })
      .click();
    await expect(page).toHaveURL('/privacy');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy at the Gazetteer');
  }
  // It opens in a new tab, so what someone typed stays.
  await page.goto('/login');
  await page.getByLabel('Email address').fill('someone@anytown.example');
  const newTab = page.waitForEvent('popup');
  await page
    .getByRole('main')
    .getByRole('link', { name: 'Privacy Policy (opens in a new tab)', exact: true })
    .click();
  await expect((await newTab).getByRole('heading', { level: 1 })).toHaveText(
    'Privacy at the Gazetteer',
  );
  await expect(page.getByLabel('Email address')).toHaveValue('someone@anytown.example');
});

test('a link to another site opens in a new tab, says so, and keeps its arrow', async ({
  page,
  context,
}) => {
  // No test asks another server for anything.
  await context.route(/^https:/, (route) => route.fulfill({ body: 'Another site' }));
  await page.goto('/pratts-grist-mill');
  for (const [area, name, url] of [
    [page.locator('.page-body'), 'millstones', 'https://en.wikipedia.org/wiki/Millstone'],
    [
      page.getByRole('contentinfo'),
      'CC BY-SA 4.0',
      'https://creativecommons.org/licenses/by-sa/4.0/',
    ],
  ] as const) {
    const link = area.getByRole('link', { name: `${name} (opens in a new tab)`, exact: true });
    const newTab = page.waitForEvent('popup');
    await link.click();
    await expect(await newTab).toHaveURL(url);
    await expect(page).toHaveURL('/pratts-grist-mill');
  }

  // One word and its arrow are always on one line, whatever the width of the page.
  const link = page.locator('.page-body .external-link');
  for (let width = 320; width <= 480; width += 8) {
    await page.setViewportSize({ width, height: 800 });
    expect(await link.evaluate((a) => a.getClientRects().length), `${width} pixels`).toBe(1);
  }
});

test('unknown pages return a helpful 404', async ({ page }) => {
  const response = await page.goto('/no-such-place');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});

test('reading pages load only hashed scripts that they need, and send a strict policy', async ({
  page,
  baseURL,
}) => {
  const response = await page.goto('/luckys-diner');
  const policy = response?.headers()['content-security-policy'] ?? '';
  expect(policy).toContain(`script-src ${baseURL}/assets/;`);
  expect(policy).not.toContain('unsafe');
  // Structured data is not a script that runs, whatever its element is called.
  const scripts = page.locator('script:not([type="application/ld+json"])');
  const reader = /^\/assets\/reader-[0-9a-f]{8}\.js$/;
  await expect(scripts).toHaveCount(2);
  await expect(scripts.nth(0)).toHaveAttribute('src', reader);
  await expect(scripts.nth(1)).toHaveAttribute('src', /^\/assets\/map-[0-9a-f]{8}\.js$/);
  for (const script of await scripts.all()) await expect(script).toHaveAttribute('type', 'module');
  await expect(page.locator('link[rel=stylesheet]')).toHaveAttribute(
    'href',
    /^\/assets\/theme-[0-9a-f]{8}\.css$/,
  );

  // A page without a map does not load the script of the map.
  await page.goto('/recent');
  await expect(scripts).toHaveCount(1);
  await expect(scripts).toHaveAttribute('src', reader);
});

test('the theme stylesheet is served', async ({ request, page }) => {
  await page.goto('/');
  const href = await page.locator('link[rel=stylesheet]').getAttribute('href');
  const css = await request.get(href ?? '');
  expect(css.ok()).toBe(true);
  expect(await css.text()).toContain('--color-accent');
});

test("an area page shows its wiki text above the area's listing", async ({ page }) => {
  await page.goto('/anytown');
  await page.locator('.page-body').getByRole('link', { name: 'Old Town', exact: true }).click();
  await expect(page).toHaveURL('/neighborhoods/old-town');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Old Town');
  await expect(page.locator('.page-body')).toContainText('laid out in 1871');
  await expect(page.getByRole('heading', { name: 'Pages in Old Town' })).toBeVisible();
  await expect(
    page.locator('.area-pages').getByRole('link', { name: "Lucky's Diner" }),
  ).toBeVisible();
});

test('a reader can browse from an event category to an event', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Festivals', exact: true }).click();
  await expect(page).toHaveURL('/events/festivals');
  await page.getByRole('link', { name: 'Harvest Days', exact: true }).click();
  await expect(page.locator('.page-meta').getByRole('link', { name: 'Festival' })).toBeVisible();
});

test('a place describes itself to search engines', async ({ page }) => {
  await page.goto('/luckys-diner');
  const text = await page.locator('script[type="application/ld+json"]').textContent();
  expect(JSON.parse(text ?? '')).toMatchObject({
    '@type': 'Restaurant',
    name: "Lucky's Diner",
    geo: { '@type': 'GeoCoordinates' },
  });
});

test('a place links to a map on the web, and shows no empty map', async ({ page }) => {
  await page.goto('/luckys-diner');
  await expect(page.getByRole('link', { name: /in maps \(opens in a new tab\)$/ })).toHaveAttribute(
    'href',
    /^https:\/\/www\.openstreetmap\.org\//,
  );
  await expect(page.locator('.place-map')).toBeHidden();
});

test('every page links the icons, and the browser can load them', async ({ page, request }) => {
  const icons = page.locator('link[rel="icon"], link[rel="apple-touch-icon"]');
  // A reading page, the page for a missing address and two dynamic pages.
  for (const path of ['/luckys-diner', '/no-such-page', '/search?q=mill', '/login']) {
    await page.goto(path);
    await expect(icons).toHaveCount(3);
    await expect(page.locator('meta[name="theme-color"]')).toHaveCount(2);
  }

  const paths = await icons.evaluateAll((links) => links.map((l) => l.getAttribute('href') ?? ''));
  for (const path of paths) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()['content-type'], path).toMatch(/^image\//);
    // The Worker did not answer: it sends this header with everything.
    expect(response.headers()['x-frame-options'], path).toBeUndefined();
    // An SVG that is opened on its own is a document of this site, so it may run nothing.
    expect(response.headers()['content-security-policy'], path).toBe(
      path.endsWith('.svg') ? "default-src 'none'; style-src 'unsafe-inline'; sandbox" : undefined,
    );
    // The name of favicon.ico never changes, so browsers must ask again before long.
    expect(response.headers()['cache-control'], path).toBe(
      path === '/favicon.ico' ? 'public, max-age=86400' : 'public, max-age=31536000, immutable',
    );
  }
});
