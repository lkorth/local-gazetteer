import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { setTimes } from './helpers.js';
import { useTheme } from './theme-pages.js';

// The reader script's relative times. This file runs only in the project with JavaScript. Every
// test sets the times on the page and the clock of the browser, so the real date never counts.

// Far from the locality, in a zone where the calendar is often a day ahead.
test.use({ timezoneId: 'Asia/Tokyo' });

/** Noon in Anytown. */
const NOON = '2026-12-24T18:00:00Z';
const EXACT = 'December 24, 2026';
/** The longest that a list of changes shows. */
const SEPTEMBER = 'Sep 24, 2026';

const firstTime = (page: Page) => page.locator('main time').first();

/** Opens a page where everything happened at noon, with the clock of the browser at `now`. */
async function openAt(
  page: Page,
  now: string,
  path = '/recent',
  change?: (html: string) => string,
  exact = EXACT,
) {
  await setTimes(page, NOON, exact, change);
  await page.clock.install({ time: now });
  await page.goto(path);
}

/** What a browser does when the reader goes to another tab, or comes back. */
const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate(`{
    Object.defineProperty(document, 'hidden', { configurable: true, value: ${hidden} });
    document.dispatchEvent(new Event('visibilitychange'));
  }`);

test('a recent time gets words in front of the exact date, and an old one stays', async ({
  page,
}) => {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) problems.push(message.text());
  });
  await openAt(page, '2026-12-25T18:00:00Z');
  await expect(firstTime(page)).toHaveText('yesterday (December 24, 2026)');
  // The author has a line of its own, also in text that a reader copies.
  expect(await page.locator('.recent-list li').first().innerText()).toMatch(
    /\n[^\n,]+\nyesterday \(December 24, 2026\)\n+See what changed/i,
  );
  await expect(page.locator('main time', { hasText: 'yesterday' })).toHaveCount(100);
  await expect(firstTime(page)).toHaveAttribute('datetime', NOON);

  await page.goto('/luckys-diner');
  await expect(page.locator('.page-updated')).toContainText(
    'Last edited yesterday (December 24, 2026)',
  );
  await page.goto('/edit/luckys-diner/history');
  await expect(page.locator('.history-item a').first()).toHaveAccessibleName(
    'yesterday (December 24, 2026)',
  );

  await page.clock.setSystemTime('2026-12-31T18:00:00Z');
  await page.reload();
  await expect(firstTime(page)).toHaveText(EXACT);
  await expect(page.locator('.time-exact')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('days change at midnight in the locality, not at midnight of the reader', async ({ page }) => {
  // 11:59 PM in Anytown. In Tokyo it is the afternoon of the next day.
  await openAt(page, '2026-12-25T05:59:00Z');
  await expect(firstTime(page)).toHaveText(`11 hours ago (${EXACT})`);
  await page.clock.runFor(60_000);
  await expect(firstTime(page)).toHaveText(`yesterday (${EXACT})`);
});

test('the words follow the clock while the page is open, and nothing reads them out', async ({
  page,
}) => {
  await openAt(page, '2026-12-24T18:05:00Z', '/edit/luckys-diner/history');
  await expect(firstTime(page)).toHaveText(`5 minutes ago (${EXACT})`);
  await page.clock.runFor(60_000);
  await expect(firstTime(page)).toHaveText(`6 minutes ago (${EXACT})`);
  const live = page.locator('[aria-live], [role=status], [role=alert], [role=log], [role=timer]');
  await expect(live.locator('time')).toHaveCount(0);

  // A screen reader can read out a link again when its text changes under the focus.
  const link = page.locator('.history-item a').first();
  await link.focus();
  await page.clock.runFor(60_000);
  await expect(link).toHaveText(`6 minutes ago (${EXACT})`);
  await expect(page.locator('.history-item a').nth(1)).toHaveText(`7 minutes ago (${EXACT})`);
  await link.blur();
  await page.clock.runFor(60_000);
  await expect(link).toHaveText(`8 minutes ago (${EXACT})`);

  // Seven days later, on a page that nobody closed. A day after that, the timer stops.
  await page.clock.fastForward(7 * 24 * 60 * 60_000);
  await expect(link).toHaveText(EXACT);
  await page.evaluate(`{
    window.timers = 0;
    const set = window.setTimeout;
    window.setTimeout = (...args) => (window.timers++, set(...args));
  }`);
  await page.clock.runFor(2 * 60_000);
  expect(await page.evaluate('window.timers')).toBe(2);
  await page.clock.fastForward(24 * 60 * 60_000);
  await page.evaluate('window.timers = 0');
  await page.clock.runFor(10 * 60_000);
  expect(await page.evaluate('window.timers')).toBe(0);
});

test('a page in the background does nothing, and is right when the reader comes back', async ({
  page,
}) => {
  await openAt(page, '2026-12-24T18:05:00Z');
  await expect(firstTime(page)).toHaveText(`5 minutes ago (${EXACT})`);
  await setHidden(page, true);
  await page.clock.runFor(30 * 60_000);
  await expect(firstTime(page)).toHaveText(`5 minutes ago (${EXACT})`);
  await setHidden(page, false);
  await expect(firstTime(page)).toHaveText(`35 minutes ago (${EXACT})`);
  await page.clock.runFor(60_000);
  await expect(firstTime(page)).toHaveText(`36 minutes ago (${EXACT})`);
});

test('a selected date stays selected when the words change', async ({ page }) => {
  await openAt(page, '2026-12-24T18:05:00Z');
  await expect(firstTime(page)).toHaveText(`5 minutes ago (${EXACT})`);
  await page.evaluate(`getSelection().selectAllChildren(document.querySelector('.time-exact'))`);
  await page.clock.runFor(60_000);
  await expect(firstTime(page)).toHaveText(`6 minutes ago (${EXACT})`);
  expect(await page.evaluate('String(getSelection())')).toBe(`(${EXACT})`);
});

test('the words are right when a window gets the focus again', async ({ page }) => {
  await openAt(page, '2026-12-24T18:05:00Z');
  await expect(firstTime(page)).toHaveText(`5 minutes ago (${EXACT})`);
  // A computer that was asleep: the clock is ahead, and no timer has run.
  await page.clock.setSystemTime('2026-12-24T20:00:00Z');
  await page.evaluate(`window.dispatchEvent(new Event('focus'))`);
  await expect(firstTime(page)).toHaveText(`2 hours ago (${EXACT})`);
});

test('a page that comes back from the memory of the browser shows the words of now', async ({
  page,
}) => {
  await openAt(page, '2026-12-24T18:05:00Z');
  await expect(firstTime(page)).toHaveText(`5 minutes ago (${EXACT})`);
  // The browser of these tests has no such memory, so the test sends the event of its return.
  await page.clock.setSystemTime('2026-12-24T20:00:00Z');
  await page.evaluate(
    `window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))`,
  );
  await expect(firstTime(page)).toHaveText(`2 hours ago (${EXACT})`);
});

test('a wrong clock and a time that is not valid leave the exact date alone', async ({ page }) => {
  await openAt(page, '2026-12-24T17:57:00Z');
  await expect(page.locator('main time').nth(99)).toHaveText(EXACT);
  await expect(page.locator('.time-exact')).toHaveCount(0);
  // The words come when the slow clock has reached the time.
  await page.clock.runFor(3 * 60_000);
  await expect(firstTime(page)).toHaveText(`this minute (${EXACT})`);
  // Half a minute slow, as clocks often are.
  await page.clock.setSystemTime('2026-12-24T17:59:30Z');
  await page.reload();
  await expect(firstTime(page)).toHaveText(`this minute (${EXACT})`);

  await setTimes(page, 'not a time', EXACT);
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Search this site' })).toBeVisible();
  await expect(firstTime(page)).toHaveText(EXACT);
  await expect(page.locator('.time-exact')).toHaveCount(0);
});

for (const [what, prepare, change] of [
  ['the time zone', '', (html: string) => html.replace(/(data-time-zone=")[^"]*/, '$1No/Zone')],
  ['the language', '', (html: string) => html.replace(/(<html lang=")[^"]*/, '$1xx')],
  ['relative times', 'delete Intl.RelativeTimeFormat', undefined],
] as const)
  test(`a browser that does not know ${what} keeps the exact dates and the other features`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    if (prepare) await page.addInitScript(prepare);
    await openAt(page, '2026-12-24T18:05:00Z', '/recent', change);
    await expect(page.getByRole('combobox', { name: 'Search this site' })).toBeVisible();
    await expect(firstTime(page)).toHaveAttribute('datetime', NOON);
    await expect(firstTime(page)).toHaveText(EXACT);
    await expect(page.locator('.time-exact')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

// Timetable has the narrowest rows, because it insets them.
for (const theme of ['survey', 'timetable'] as const)
  test(`${theme}: nothing moves when the words appear, also below a long name`, async ({
    page,
  }) => {
    await useTheme(page, theme);
    // As long as a name can be.
    const longName = (html: string) =>
      html.replace(
        /(<span class="recent-meta">)[^<]*/g,
        `$1${'Friend of the old river museum'.padEnd(40, 'x')}`,
      );
    const heights = () =>
      page.evaluate(`[...document.querySelectorAll('main li')].map((row) => row.offsetHeight)`);
    for (const [path, exact, widths] of [
      ['/', SEPTEMBER, [320, 390, 720, 1280]],
      ['/recent', SEPTEMBER, [320, 390, 720, 760, 1280]],
      ['/edit/luckys-diner/history', 'Sep 24, 2026, 12:00 PM', [1280]],
    ] as const) {
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        // A time in the future stays as the server wrote it.
        await openAt(page, '2026-12-01T00:00:00Z', path, longName, exact);
        await expect(firstTime(page)).toHaveText(exact);
        const before = await heights();
        await page.clock.setSystemTime('2026-12-24T18:59:00Z');
        await page.reload();
        await expect(firstTime(page)).toHaveText(`59 minutes ago (${exact})`);
        expect(await heights(), `${path}, ${width} pixels`).toEqual(before);
      }
    }
  });
