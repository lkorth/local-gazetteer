import { THEMES } from '@local-gazetteer/theme-default';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  DESKTOP,
  SMALL_PHONE,
  STYLE_RULES,
  expectAccessible,
  expectNoOverflow,
  expectRoomForLargeText,
  expectRoomForLongWords,
  expectWholeWords,
} from './checks.js';
import { addAuthenticator, addPasskey, setTimes, signIn, uniqueSlug } from './helpers.js';
import {
  SESSION_FILE,
  THEME_PAGES,
  logoFile,
  openThemePage,
  putLogo,
  useTheme,
} from './theme-pages.js';

// Anytown uses one theme, so nobody sees a change that breaks another one. These tests open
// one page of each layout in every built-in theme. usability.spec.ts checks everything that does
// not depend on the theme.

test.use({ storageState: SESSION_FILE });
test.slow();

// The script adds words to these dates, so the lines get longer than the server wrote them.
const LONGEST = '59 minutes ago (September 24, 2026, 12:00 PM)';

/** Gives every edit the longest text that it can have. */
async function setLongestTimes(page: Page) {
  await setTimes(page, '2026-09-24T17:00:00Z', 'September 24, 2026, 12:00 PM');
  await page.clock.setFixedTime('2026-09-24T17:59:00Z');
}

async function expectRoomForTimes(page: Page, name: string) {
  await expect(page.locator('main time').first()).toHaveText(LONGEST);
  await expectNoOverflow(page, `${name}, relative times`);
  await expectWholeWords(page, `${name}, relative times`);
  await expectAccessible(page, `${name}, relative times`, STYLE_RULES);
  await expectRoomForLargeText(page, `${name}, relative times`);
}

test('the longest relative times fit into the changes of an account', async ({
  page,
  browser,
}, testInfo) => {
  // The seed changes no account, so this one makes a change of its own.
  const slug = uniqueSlug(testInfo, 'times');
  const email = `${slug}@anytown.example`;
  const name = `Times ${slug.slice(-8)}`;
  const theirs = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  await signIn(await theirs.newPage(), email, `/account?for=${slug}`, name);
  await theirs.close();
  await page.goto('/admin/accounts');
  await page.getByLabel('Find an account').fill(email);
  await page.getByRole('button', { name: 'Find', exact: true }).click();
  await page.getByRole('link', { name }).click();
  await page.getByLabel('Reason').last().fill('Spam');
  await page.getByRole('button', { name: 'Suspend the account' }).click();
  await expect(page.locator('.recent-list')).toContainText('suspended');

  await setLongestTimes(page);
  for (const theme of THEMES) {
    await useTheme(page, theme);
    await page.setViewportSize(SMALL_PHONE);
    const styled = page.waitForResponse('**/assets/theme-*.css');
    await page.reload();
    await styled;
    await page.evaluate('document.fonts.ready.then(() => null)');
    await expectRoomForTimes(page, `person in ${theme}`);
  }
});

test('the longest relative times fit into the list of passkeys', async ({ browser }, testInfo) => {
  // In a context of its own, because signing in would end the session that the tests share.
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await addAuthenticator(page);
  const slug = uniqueSlug(testInfo, 'dates');
  await signIn(page, `${slug}@anytown.example`, `/account?for=${slug}`, slug.slice(-30));
  await addPasskey(page, 'Phone');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.goto('/login?next=%2Faccount');
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  // A row then has two dates: when the passkey was added, and when it was last used.
  await expect(page.locator('#passkeys time')).toHaveCount(2);

  await setLongestTimes(page);
  for (const theme of THEMES) {
    await useTheme(page, theme);
    await page.setViewportSize(SMALL_PHONE);
    const styled = page.waitForResponse('**/assets/theme-*.css');
    await page.goto('/account');
    await styled;
    await page.evaluate('document.fonts.ready.then(() => null)');
    await expectRoomForTimes(page, `passkeys in ${theme}`);
  }
  await context.close();
});

for (const theme of THEMES)
  test(`${theme}: the longest relative times fit a small phone and large text`, async ({
    page,
  }) => {
    await useTheme(page, theme);
    await setLongestTimes(page);
    for (const name of ['home', 'place', 'recent', 'history', 'review']) {
      await page.setViewportSize(SMALL_PHONE);
      await openThemePage(page, name);
      await expectRoomForTimes(page, name);
    }
  });

const LOGOS = {
  'next to the name': { file: logoFile('mill.svg') },
  'in place of the name': {
    file: logoFile('name.svg'),
    darkFile: logoFile('name-dark.svg'),
    replacesName: true,
  },
};

const headerHeight = (page: Page) =>
  page.locator('.site-header').evaluate((e) => e.getBoundingClientRect().height);

for (const theme of THEMES)
  for (const [place, logo] of Object.entries(LOGOS))
    test(`${theme}: a logo ${place} fits the header`, async ({ page }) => {
      await useTheme(page, theme);
      for (const [colorScheme, viewport] of [
        ['light', DESKTOP],
        ['dark', SMALL_PHONE],
        ['light', { width: 390, height: 700 }],
      ] as const) {
        const view = `${theme}, ${colorScheme}, ${viewport.width} pixels`;
        await page.emulateMedia({ colorScheme });
        await page.setViewportSize(viewport);
        await openThemePage(page, 'recent');
        const name = (await page.locator('.site-name').textContent())?.trim() ?? '';
        const before = await headerHeight(page);
        await putLogo(page, logo);
        await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
        const image = page.locator('.site-logo');
        await expect(image).toBeVisible();
        expect(
          await image.evaluate((e) => (e as unknown as { currentSrc: string }).currentSrc),
        ).toContain(
          colorScheme === 'dark' && 'darkFile' in logo ? '/assets/logo-dark-' : '/assets/logo-',
        );
        // A logo next to the name is as high as the line, so only a name that wraps adds to it.
        if (!('replacesName' in logo)) {
          const words = await page.locator('.site-name span').boundingBox();
          const line = (await image.boundingBox())?.height ?? 0;
          if ((words?.height ?? 0) < 1.5 * line)
            expect.soft(await headerHeight(page), `${view}: header height`).toBe(before);
        }
        // The box of a square logo is square, not as wide as its `width` attribute says.
        if (!('replacesName' in logo)) {
          const box = await image.boundingBox();
          expect.soft(box?.width, `${view}: logo width`).toBeCloseTo(box?.height ?? 0, 0);
        }
        await expectNoOverflow(page, view);
        await expectWholeWords(page, view);
      }
      await expectRoomForLargeText(page, `${theme}, logo ${place}`);
    });

test('a very wide logo shrinks to the width of a small phone', async ({ page }) => {
  await page.setViewportSize(SMALL_PHONE);
  const strip = test.info().outputPath('strip.svg');
  writeFileSync(strip, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 3000 40"/>');
  for (const theme of THEMES)
    for (const replacesName of [true, false]) {
      await useTheme(page, theme);
      await openThemePage(page, 'recent');
      await putLogo(page, { file: pathToFileURL(strip), replacesName });
      await expectNoOverflow(page, `${theme}, wide logo, replaces name: ${replacesName}`);
    }
});

test('the dark colors inside an SVG logo follow the reader’s device', async ({ page }) => {
  const own = test.info().outputPath('own.svg');
  writeFileSync(
    own,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><style>rect{fill:#000}
@media (prefers-color-scheme:dark){rect{fill:#fff}}</style><rect width="8" height="8"/></svg>`,
  );
  await openThemePage(page, 'recent');
  await putLogo(page, { file: pathToFileURL(own) });
  const image = page.locator('.site-logo');
  await page.emulateMedia({ colorScheme: 'light' });
  const light = await image.screenshot();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(async () => light.equals(await image.screenshot())).toBe(false);
});

// Each theme gets both color modes and both screens in two passes. A theme changes its colors
// and its layout separately, so the other two combinations have nothing new to show.
for (const theme of THEMES) {
  // The layout of the header is the part that a theme changes most.
  test(`${theme}: the header has room for large text and for long words`, async ({ page }) => {
    await useTheme(page, theme);
    await openThemePage(page, 'recent');
    await expectRoomForLargeText(page, 'recent');
    await expectRoomForLongWords(page, 'recent');
  });

  test(`${theme}: the menu fits on one line of a phone`, async ({ page }) => {
    await useTheme(page, theme);
    await openThemePage(page, 'home');
    const links = page.getByRole('navigation', { name: 'Site' }).getByRole('link');
    await expect(links).toHaveText(['Areas', 'Places', 'Recent', 'Account']);
    for (const width of [360, 375, 390]) {
      await page.setViewportSize({ width, height: 700 });
      const tops = await links.evaluateAll((all) => all.map((e) => e.getBoundingClientRect().top));
      expect.soft(new Set(tops).size, `lines at ${width} pixels`).toBe(1);
      await expectNoOverflow(page, `home, ${width} pixels`);
    }
    // The menu may wrap here, because the width of the words depends on the fonts of the device.
    await page.setViewportSize(SMALL_PHONE);
    await expectNoOverflow(page, 'home, small phone');
  });

  for (const [mode, colorScheme, viewport] of [
    ['light on a desktop', 'light', DESKTOP],
    ['dark on a phone', 'dark', SMALL_PHONE],
  ] as const)
    test.describe(`${theme}, ${mode}`, () => {
      test.use({ viewport, colorScheme });

      test('every page fits the screen and is easy to read', async ({ page }) => {
        await useTheme(page, theme);
        for (const name of Object.keys(THEME_PAGES)) {
          await openThemePage(page, name);
          await expectNoOverflow(page, name);
          await expectWholeWords(page, name);
          await expectAccessible(page, name, STYLE_RULES);
        }
      });
    });
}
