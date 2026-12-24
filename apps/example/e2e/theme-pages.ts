import { fnv1a } from '@local-gazetteer/core';
import type { ThemeName } from '@local-gazetteer/theme-default';
import { buildTheme } from '@local-gazetteer/theme-default';
import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

/** Where themes.setup.ts keeps the session, so that each run signs in once. */
export const SESSION_FILE = 'test-results/themes-session.json';

/** One page of each layout. Add a page here when a new one has a layout of its own. */
export const THEME_PAGES: Record<string, string> = {
  home: '/',
  place: '/pratts-grist-mill',
  table: '/great-anytown-pumpkin-weigh-off',
  areas: '/neighborhoods',
  area: '/neighborhoods/old-town',
  types: '/types',
  group: '/types/history-and-culture',
  recent: '/recent',
  search: '/search?q=mill',
  missing: '/no-such-page',
  offline: '/offline',
  editor: '/edit/pratts-grist-mill',
  history: '/edit/pratts-grist-mill/history',
  revision: '/edit/pratts-grist-mill/history',
  account: '/account',
  review: '/admin/review',
  vocabulary: '/admin/vocabulary',
  accounts: '/admin/accounts',
  person: '/admin/accounts/u-dot',
};

/**
 * Shows the site in another theme. The pages name the stylesheet of gazetteer.theme.ts, and
 * the browser gets the stylesheet of `base` in its place, so one seeded site shows them all.
 */
export async function useTheme(page: Page, base: ThemeName) {
  const { stylesheet, files } = buildTheme(fnv1a, { base });
  await page.route('**/assets/theme-*.css', (route) =>
    route.fulfill({ contentType: 'text/css', body: stylesheet.content }),
  );
  for (const { file, content } of files)
    await page.route(`**/assets/${file}`, (route) => route.fulfill({ body: content }));
}

/** Opens one of THEME_PAGES and waits for the stylesheet of the theme, its fonts and the map. */
export async function openThemePage(page: Page, name: string) {
  const styled = page.waitForResponse('**/assets/theme-*.css');
  await page.goto(THEME_PAGES[name] ?? '');
  if (name === 'revision') {
    await styled;
    const again = page.waitForResponse('**/assets/theme-*.css');
    await page.locator('.history-list a').first().click();
    await expect(page.locator('.diff')).toBeVisible();
    await again;
  }
  await styled;
  const map = page.locator('[data-map]');
  if (await map.count()) {
    // The map starts when it is near the screen.
    await map.scrollIntoViewIfNeeded();
    await page.locator('[data-map][data-ready]').waitFor();
    await page.evaluate('window.scrollTo(0, 0)');
  }
  await page.evaluate('document.fonts.ready.then(() => null)');
}
