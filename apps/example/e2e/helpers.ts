import type { Page, TestInfo } from '@playwright/test';
import { expect } from '@playwright/test';

/** A slug no other test or project uses, so tests can run in parallel on one database. */
export function uniqueSlug(testInfo: TestInfo, name: string): string {
  const project = testInfo.project.name.replace(/[^a-z0-9]+/g, '-');
  return `e2e-${name}-${project}-${Date.now().toString(36)}`;
}

/** Asks for a sign-in link. The page then says that the email is on its way. */
export async function requestSignInLink(page: Page, email: string, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Send me a sign-in link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
}

/** Opens the link from the development mailbox. */
export async function openSignInLink(page: Page, email: string, next: string) {
  await page.goto('/login/dev-mailbox');
  const link = page
    .locator('.mailbox li', { hasText: email })
    .locator(`a[href*="next=${encodeURIComponent(next)}"]`)
    .first();
  await page.goto((await link.getAttribute('href')) ?? '');
}

/**
 * Signs in through the development mailbox. `next` must be unique to the test: it picks
 * this test's link out of the shared mailbox.
 */
export async function signIn(page: Page, email: string, next: string, displayName?: string) {
  await requestSignInLink(page, email, next);
  await openSignInLink(page, email, next);
  if (displayName) {
    await page.getByLabel('Display name').fill(displayName);
    await page.getByRole('button', { name: 'Create account' }).click();
  } else {
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
  await expect(page).toHaveURL(next);
}

/**
 * Gives every time that can become relative the same value and the same exact text, on each page
 * that `page` opens from now on. With `page.clock`, a test then never depends on the real date.
 * `change` can change more of the page, because only one handler of a request gets to answer it.
 */
export async function setTimes(
  page: Page,
  iso: string,
  exact: string,
  change = (html: string) => html,
) {
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const answer = await route.fetch();
    const html = (await answer.text()).replace(
      /( datetime=")[^"]*(" data-relative>)[^<]*</g,
      `$1${iso}$2${exact}<`,
    );
    await route.fulfill({ response: answer, body: change(html) });
  });
}

/** Where a location is on the map of the home page, which must show what it starts with. */
export async function pointOnMap(page: Page, lng: number, lat: number) {
  const box = await page.locator('.map-canvas').boundingBox();
  if (!box) throw new Error('The map has no size');
  // Web Mercator with tiles of 512 pixels, at the zoom and the center of gazetteer.config.ts.
  const world = 512 * 2 ** 14;
  const y = (degrees: number) => {
    const sin = Math.sin((degrees * Math.PI) / 180);
    return (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world;
  };
  return {
    x: box.width / 2 + ((lng + 100) / 360) * world,
    y: box.height / 2 + y(lat) - y(40),
  };
}
