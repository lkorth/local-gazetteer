import { fnv1a } from '@local-gazetteer/core';
import type { LogoConfig, ThemeName } from '@local-gazetteer/theme-default';
import { buildTheme } from '@local-gazetteer/theme-default';
import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { visualText } from './helpers.js';
import { siteName } from '../../../packages/render/src/layout.js';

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
  search: '/search?q=tower',
  missing: '/no-such-page',
  offline: '/offline',
  editor: '/edit/pratts-grist-mill',
  'visual editor': '/edit/great-anytown-pumpkin-weigh-off',
  'add a page': '/edit',
  history: '/edit/pratts-grist-mill/history',
  revision: '/edit/pratts-grist-mill/history',
  account: '/account',
  review: '/admin/review',
  vocabulary: '/admin/vocabulary',
  accounts: '/admin/accounts',
  person: '/admin/accounts/u-dot',
  photos: '/admin/photos',
  photo: '/admin/photos',
  'photos in a text, one of them removed': '/founders-park',
  'a tall main photo': '/anytown-water-tower',
  questions: '/questions',
  question: '/questions?show=answered',
  'new question': '/account/questions/new?page=pratts-grist-mill',
};

/**
 * The other kinds of page. They share a layout with one of THEME_PAGES, but not the content. The
 * account in SESSION_FILE opens them, so usability.spec.ts has the pages for signing in itself.
 */
export const MORE_PAGES: Record<string, string> = {
  type: '/types/school',
  events: '/events',
  event: '/events/festivals',
  tags: '/tags',
  tag: '/tags/school-lore',
  'event series': '/harvest-days',
  'a wide main photo': '/hartwell-feed-and-seed',
  'former place': '/the-bijou',
  'ended event': '/little-muddy-bathtub-race',
  'empty listing': '/types/zoo',
  'search form': '/search',
  'search without results': '/search?q=zyzzyva',
  'expired link': '/login/verify?token=none',
  mailbox: '/login/dev-mailbox',
  'new page': '/edit/no-such-page',
  'editor of an event': '/edit/great-anytown-pumpkin-weigh-off',
  'editor of a topic': '/edit/little-muddy-river',
  description: '/edit/areas/old-town',
  'version to hide': '/admin/review',
  'hidden version': '/edit/statue-of-cornelius-pratt/history',
  'broken links': '/admin/links',
  'protected pages': '/admin/protected',
  'protected page': '/admin/protected/writing-for-the-gazetteer',
  'page to protect': '/admin/protected/luckys-diner',
  'your edits': '/account/edits',
  'your waiting edits': '/account/edits?show=waiting',
  'your name': '/account/name',
  'your photos': '/account/photos',
  'new photo': '/account/photos/new',
  'photo to moderate': '/admin/photos',
  'removed photo': '/admin/photos',
  'questions about a page': '/questions?about=pratts-grist-mill',
  'no open questions': '/questions?area=north-hill',
  'answered question': '/edit/the-bijou/history',
  'questions to moderate': '/admin/questions',
  'question to moderate': '/admin/questions',
  'answers to add': '/questions?show=answered',
  'your questions': '/account/questions',
  'your answers': '/account/answers',
  'new answer': '/pratts-grist-mill',
  'answer to moderate': '/admin/review',
  'photo correction to review': '/admin/review',
  'report form': '/report?page=luckys-diner',
  'closed reports': '/admin/reports',
  moderation: '/admin',
  'update all pages': '/admin/update-pages',
  'tags to decide': '/admin/vocabulary/tags',
  'new place type': '/admin/vocabulary/new/place-type',
  'place type entry': '/admin/vocabulary/types/park',
  'group entry': '/admin/vocabulary/types/food-and-drink',
  'standard list': '/admin/vocabulary/defaults',
  'last page of accounts': '/admin/accounts?page=2',
  'new account': '/admin/accounts/new',
  'only admin': '/admin/accounts/u-extension',
};

/**
 * The pages of photos have a random address. Each one starts at the list of all photos and follows
 * the link of a photo in this state, and those for readers have the same id at another address.
 */
const PHOTO_PAGES: Record<string, { status: string; isPublic: boolean }> = {
  photo: { status: 'Published', isPublic: true },
  'photo to moderate': { status: 'Published', isPublic: false },
  'removed photo': { status: 'Hidden', isPublic: true },
};

/** These have a random address too. Each one starts at a page with a link to it. */
const LINKS: Record<string, string> = {
  question: '.question-list a',
  'answered question': '.history-answers a',
  'question to moderate': '.question-list a',
  'new answer': '.question-list a[href^="/account/answers/new"]',
  'answer to moderate': '.review-item a[href^="/admin/answers/"]',
  'photo correction to review': '.review-item a[href$="/correction"]',
  'version to hide': '.review-item a[href^="/admin/versions/"]',
};

/** Every kind of page. usability.spec.ts opens them all in one theme. */
export const SITE_PAGES: Record<string, string> = { ...THEME_PAGES, ...MORE_PAGES };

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

/** Fictional logos, which the unit tests of the theme use too. */
export const logoFile = (name: string) =>
  new URL(`../../../packages/theme-default/test/logos/${name}`, import.meta.url);

/**
 * Puts a logo into the header of the open page, as a page of a site with this logo has it. Anytown
 * has none. The files and the markup are those that the build and the templates make.
 */
export async function putLogo(page: Page, config: LogoConfig) {
  const { logo, files } = buildTheme(fnv1a, { base: 'survey', logo: config });
  if (!logo) throw new Error('The theme has no logo');
  for (const { file, content } of files.filter((f) => f.file.startsWith('logo-')))
    await page.route(`**/assets/${file}`, (route) =>
      route.fulfill({ contentType: 'image/svg+xml', body: content }),
    );
  const link = page.locator('.site-name');
  const name = (await link.textContent()) ?? '';
  await link.evaluate(
    (element, markup) => {
      element.innerHTML = markup;
    },
    String(siteName(name.trim(), logo)),
  );
  await expect(page.locator('.site-logo')).toHaveJSProperty('complete', true);
}

/** Opens one of SITE_PAGES and waits for the stylesheet of the theme, its fonts and the map. */
export async function openThemePage(page: Page, name: string) {
  const styled = page.waitForResponse('**/assets/theme-*.css');
  await page.goto(SITE_PAGES[name] ?? '');
  if (name === 'revision') {
    await styled;
    const again = page.waitForResponse('**/assets/theme-*.css');
    await page.locator('.history-list a').first().click();
    await expect(page.locator('.diff')).toBeVisible();
    await again;
  }
  const photo = PHOTO_PAGES[name];
  if (photo) {
    await styled;
    const again = page.waitForResponse('**/assets/theme-*.css');
    const item = page.locator('.photo-list li', { hasText: photo.status }).last();
    const link = (await item.getByRole('link').getAttribute('href')) ?? '';
    await page.goto(photo.isPublic ? link.replace('/admin/photos', '/media') : link);
    await again;
  }
  if (name === 'hidden version') {
    await styled;
    const item = page.locator('.history-list li', { hasText: 'A moderator hid this version' });
    const version = (await item.first().getByRole('link').getAttribute('href')) ?? '';
    const again = page.waitForResponse('**/assets/theme-*.css');
    await page.goto(version.replace(/^.*\/revisions/, '/admin/versions'));
    await again;
  }
  const link = LINKS[name];
  if (link) {
    await styled;
    const again = page.waitForResponse('**/assets/theme-*.css');
    await page.goto((await page.locator(link).first().getAttribute('href')) ?? '');
    await again;
  }
  await styled;
  if (await page.locator('form.editor').count()) await expect(visualText(page)).toBeVisible();
  if (name === 'editor') {
    // Each of the two pages shows one way to write.
    await page.evaluate("localStorage.setItem('gazetteer:writing', 'markdown')");
    const again = page.waitForResponse('**/assets/theme-*.css');
    await page.reload();
    await again;
    await page.evaluate("localStorage.removeItem('gazetteer:writing')");
  }
  const map = page.locator('[data-map]');
  if (await map.count()) {
    // The map starts when it is near the screen.
    await map.scrollIntoViewIfNeeded();
    await page.locator('[data-map][data-ready]').waitFor();
    await page.evaluate('window.scrollTo(0, 0)');
  }
  await page.evaluate('document.fonts.ready.then(() => null)');
}
