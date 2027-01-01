import { crc32, deflateSync } from 'node:zlib';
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
 * Signs in through the development mailbox, up to the page that comes then: `next`, or the offer
 * of a passkey. `next` must be unique to the test: it picks this test's link out of the shared
 * mailbox.
 */
export async function useSignInLink(page: Page, email: string, next: string, displayName?: string) {
  await requestSignInLink(page, email, next);
  await openSignInLink(page, email, next);
  if (displayName) {
    await page.getByLabel('Display name').fill(displayName);
    await page.getByRole('button', { name: 'Create account' }).click();
  } else {
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
  await page.waitForURL((url) => url.pathname !== '/login/verify');
}

/** The path of the page that offers a passkey. */
export const PASSKEY_OFFER = '/account/passkey-offer';

/**
 * Signs in as `useSignInLink` does, and goes on to `next`. With JavaScript, the first sign-in of
 * an account leads to the offer of a passkey. Which test is the first one for a shared account
 * depends on the order, so this says no to the offer if it comes.
 */
export async function signIn(page: Page, email: string, next: string, displayName?: string) {
  await useSignInLink(page, email, next, displayName);
  if (new URL(page.url()).pathname === PASSKEY_OFFER)
    await page.getByRole('button', { name: 'No thanks' }).click();
  await expect(page).toHaveURL(next);
}

/** The text in the visual editor, which opens by itself (decision 0037). */
export const visualText = (page: Page) => page.locator('.visual-page');

/** The text box, which always has the Markdown of the text. The visual editor hides it. */
export const textBox = (page: Page) => page.locator('#f-body');

/** Opens the editor with the text box from now on, as for someone who chose Markdown before. */
export const chooseMarkdown = (page: Page) =>
  page.addInitScript("localStorage.setItem('gazetteer:writing', 'markdown')");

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

/** Gives the browser a device that keeps passkeys and agrees to everything, without a dialog. */
export async function addAuthenticator(page: Page) {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('WebAuthn.enable');
  const { authenticatorId } = await devtools.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return {
    /** Whether the person proves who they are. A browser reports a no like a closed dialog. */
    agree: (isUserVerified: boolean) =>
      devtools.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified }),
    credentials: async () =>
      (await devtools.send('WebAuthn.getCredentials', { authenticatorId })).credentials,
  };
}

/**
 * Adds a passkey to an account without one, on the account page. That page asks for no name then,
 * so this renames the passkey afterwards.
 */
export async function addPasskey(page: Page, name: string) {
  await page.goto('/account');
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page).toHaveURL(/\/account#passkey-/);
  await page.getByRole('link', { name: 'Passkey', exact: true }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByRole('button', { name: 'Rename' }).click();
  await expect(page).toHaveURL(/\/account#passkey-/);
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
}

/**
 * What the map shows, as `longitude,latitude,zoom`. Waits until everything is drawn, which is later
 * than the end of a movement.
 */
export async function mapView(page: Page): Promise<string> {
  const map = page.locator('[data-map][data-ready]');
  return (await map.getAttribute('data-view', { timeout: 20_000 })) ?? '';
}

/** Where a location is on the map of the home page now. */
export async function pointOnMap(page: Page, lng: number, lat: number) {
  const [centerLng, centerLat, zoom] = (await mapView(page)).split(',').map(Number) as [
    number,
    number,
    number,
  ];
  const box = await page.locator('.map-canvas').boundingBox();
  if (!box) throw new Error('The map has no size');
  // Web Mercator with tiles of 512 pixels.
  const world = 512 * 2 ** zoom;
  const y = (degrees: number) => {
    const sin = Math.sin((degrees * Math.PI) / 180);
    return (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world;
  };
  return {
    x: box.width / 2 + ((lng - centerLng) / 360) * world,
    y: box.height / 2 + y(lat) - y(centerLat),
  };
}

/**
 * Presses the map where a page with this location is, until the card shows. Each press on a group
 * moves the map closer first.
 */
export async function openOnMap(
  page: Page,
  lng: number,
  lat: number,
  how: 'click' | 'tap' = 'click',
) {
  const card = page.locator('.map-card');
  let isOpen = false;
  while (!isOpen) {
    const before = await mapView(page);
    await page.locator('.map-canvas')[how]({ position: await pointOnMap(page, lng, lat) });
    await expect(async () => {
      isOpen = await card.isVisible();
      expect(isOpen || (await mapView(page)) !== before).toBe(true);
    }).toPass({ timeout: 20_000 });
  }
}

/** A PNG of one color. */
export function png(width: number, height: number): Buffer {
  const chunk = (name: string, data: Buffer) => {
    const named = Buffer.concat([Buffer.from(name, 'latin1'), data]);
    const [length, checksum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    checksum.writeUInt32BE(crc32(named));
    return Buffer.concat([length, named, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // Eight bits for each of three colors.
  header.set([8, 2], 8);
  const row = Buffer.concat([Buffer.of(0), Buffer.alloc(width * 3, Buffer.of(40, 120, 90))]);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
