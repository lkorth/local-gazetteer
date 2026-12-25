import { connect, createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { Browser, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import {
  PASSKEY_OFFER,
  addAuthenticator,
  addPasskey,
  signIn,
  uniqueSlug,
  useSignInLink,
} from './helpers.js';

// Passkeys, with the virtual authenticator of Chromium (decision 0019). It answers without a
// dialog. The tests of packages/server cover the answers that no browser gives.

const passkeyButton = (page: Page) => page.getByRole('button', { name: 'Sign in with a passkey' });

/** A new account in this browser. */
async function newAccount(page: Page, slug: string) {
  const email = `${slug}@anytown.example`;
  await signIn(page, email, `/account?for=${slug}`, slug.slice(-30));
  return email;
}

/** The same visitor in a browser without JavaScript. */
async function withoutScripts(browser: Browser, page?: Page) {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    ...(page ? { storageState: await page.context().storageState() } : {}),
  });
  return context.newPage();
}

test('add a passkey, sign out, sign in with it, and remove it', async ({ page }, testInfo) => {
  const problems: string[] = [];
  page.on('console', (message) => {
    // The browser also reports the refused sign-in at the end.
    if (message.type() === 'error' && !message.text().includes('status of 400'))
      problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
  const authenticator = await addAuthenticator(page);
  const email = await newAccount(page, uniqueSlug(testInfo, 'passkey'));
  await expect(page.getByText('This browser cannot add a passkey')).toBeHidden();
  await addPasskey(page, 'Work laptop');
  await expect(page.locator('#passkeys')).toContainText('never used');
  const link = await page.getByRole('link', { name: 'Work laptop' }).boundingBox();
  expect(link?.height).toBeGreaterThanOrEqual(48);
  const [stored] = await authenticator.credentials();
  expect(stored).toMatchObject({ isResidentCredential: true, rpId: 'localhost' });

  // The same device cannot have a second one. What someone typed stays.
  await page.getByLabel('Name of the new passkey').fill('Phone');
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page.getByRole('alert')).toHaveText(
    'This device already has a passkey for your account.',
  );
  await expect(page.getByLabel('Name of the new passkey')).toHaveValue('Phone');

  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.goto('/login?next=%2Fedit%2Felm-park');
  await passkeyButton(page).click();
  await expect(page).toHaveURL('/edit/elm-park');
  await page.goto('/account');
  await expect(page.locator('#passkeys')).toContainText('last used');

  await page.getByRole('link', { name: 'Work laptop' }).click();
  await page.getByRole('button', { name: 'Remove this passkey' }).click();
  await expect(page).toHaveURL('/account#passkeys');
  await expect(page.getByRole('link', { name: 'Work laptop' })).toHaveCount(0);
  await page.goto('/login/dev-mailbox');
  const mails = page.locator('.mailbox li', { hasText: email });
  await expect(mails.filter({ hasText: 'A passkey was added' })).toHaveCount(1);
  await expect(mails.filter({ hasText: 'A passkey was removed' })).toHaveCount(1);

  // The device still has it, but the site does not take it any more.
  await page.context().clearCookies();
  await page.goto('/login?next=%2Frecent');
  await passkeyButton(page).click();
  await expect(page.getByRole('main')).toContainText('This passkey does not work here');
  // Signing in by email goes on from the same page, to the same place.
  await expect(page.getByLabel('Email address')).toBeVisible();
  await expect(page.locator('form[action="/login"] [name=next]')).toHaveValue('/recent');
  expect(problems).toEqual([]);
});

/** Signs in with a link in a new account, and returns what later sign-ins need. */
async function offered(page: Page, slug: string) {
  const email = `${slug}@anytown.example`;
  const next = `/account?for=${slug}`;
  await useSignInLink(page, email, next, slug.slice(-30));
  await expect(page).toHaveURL(`${PASSKEY_OFFER}?next=${encodeURIComponent(next)}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Add a passkey?');
  return { email, next };
}

const addButton = (page: Page) => page.getByRole('button', { name: 'Add a passkey' });
const noThanks = (page: Page) => page.getByRole('button', { name: 'No thanks' });

test('the first sign-in with a link offers a passkey, and one press adds it', async ({
  page,
}, testInfo) => {
  const problems: string[] = [];
  page.on('console', (message) => {
    // Browsers can report a blocked feature as a warning. Playwright adds one of its own.
    if (
      ['error', 'warning'].includes(message.type()) &&
      message.text() !== 'Service Worker registration blocked by Playwright'
    )
      problems.push(message.text());
  });
  await page.addInitScript(`{
    const create = navigator.credentials.create.bind(navigator.credentials);
    navigator.credentials.create = (options) => {
      sessionStorage.setItem('dialogs', Number(sessionStorage.getItem('dialogs')) + 1);
      return create(options);
    };
  }`);
  const dialogs = () => page.evaluate("Number(sessionStorage.getItem('dialogs'))");
  const authenticator = await addAuthenticator(page);
  const slug = uniqueSlug(testInfo, 'offer');
  const { email, next } = await offered(page, slug);
  // Nothing opens the dialog of the browser before someone asks for it.
  await expect(addButton(page)).toBeVisible();
  await expect(page.getByText('This browser cannot add a passkey')).toBeHidden();
  await page.waitForTimeout(500);
  expect(await dialogs()).toBe(0);
  await addButton(page).click();
  await expect(page).toHaveURL(next);
  expect(await dialogs()).toBe(1);
  expect(await authenticator.credentials()).toHaveLength(1);
  await expect(page.getByRole('link', { name: 'Passkey', exact: true })).toBeVisible();

  // Someone who had a passkey is not asked again.
  await page.getByRole('link', { name: 'Passkey', exact: true }).click();
  await page.getByRole('button', { name: 'Remove this passkey' }).click();
  await expect(page).toHaveURL('/account#passkeys');
  await page.context().clearCookies();
  await useSignInLink(page, email, `${next}-again`);
  await expect(page).toHaveURL(`${next}-again`);
  expect(problems).toEqual([]);
});

test('no thanks counts for every browser of the account', async ({ page, browser }, testInfo) => {
  const { email, next } = await offered(page, uniqueSlug(testInfo, 'no'));
  await noThanks(page).click();
  await expect(page).toHaveURL(next);
  await page.goto(`${PASSKEY_OFFER}?next=%2Frecent`);
  await expect(page).toHaveURL('/recent');

  const context = await browser.newContext();
  const other = await context.newPage();
  await useSignInLink(other, email, `${next}-other`);
  await expect(other).toHaveURL(`${next}-other`);
  // The account page still adds one.
  await expect(addButton(other)).toBeVisible();
  await context.close();
});

test('a closed dialog or leaving the offer is no answer', async ({ page }, testInfo) => {
  const authenticator = await addAuthenticator(page);
  await authenticator.agree(false);
  const { email, next } = await offered(page, uniqueSlug(testInfo, 'later'));
  await addButton(page).click();
  await expect(page.getByRole('alert')).toContainText('No passkey was added');
  await expect(page).toHaveURL(new RegExp(PASSKEY_OFFER));
  // The message has a row of its own above the buttons, which stay next to each other.
  const message = await page.getByRole('alert').boundingBox();
  const add = await addButton(page).boundingBox();
  const no = await noThanks(page).boundingBox();
  if (!message || !add || !no) throw new Error('The message or a button has no size');
  expect(message.y + message.height).toBeLessThanOrEqual(Math.min(add.y, no.y));
  expect(no.y).toBe(add.y);
  expect(no.x).toBeGreaterThan(add.x + add.width);
  // Both buttons still work: this one asks the browser again.
  await addButton(page).click();
  await expect(page.getByRole('alert')).toContainText('No passkey was added');
  await expect(noThanks(page)).toBeEnabled();

  await page.goto('/recent');
  await page.context().clearCookies();
  await useSignInLink(page, email, `${next}-again`);
  await expect(page).toHaveURL(new RegExp(PASSKEY_OFFER));
  await addButton(page).click();
  await expect(page.getByRole('alert')).toContainText('No passkey was added');
  await noThanks(page).click();
  await expect(page).toHaveURL(`${next}-again`);
});

test('no offer without JavaScript, or in a browser without passkeys', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'none');
  const email = `${slug}@anytown.example`;
  const plain = await withoutScripts(browser);
  await useSignInLink(plain, email, `/account?for=${slug}`, slug.slice(-30));
  await expect(plain).toHaveURL(`/account?for=${slug}`);
  // Someone can still open the address of the offer.
  await plain.goto(PASSKEY_OFFER);
  await expect(plain.getByText('This browser cannot add a passkey')).toBeVisible();
  await expect(addButton(plain)).toBeHidden();
  await plain.context().close();

  await page.addInitScript('delete window.PublicKeyCredential');
  await useSignInLink(page, email, `/account?for=${slug}-old`);
  await expect(page).toHaveURL(`/account?for=${slug}-old`);
});

test('a closed dialog changes nothing, and the button works again', async ({ page }, testInfo) => {
  const authenticator = await addAuthenticator(page);
  await newAccount(page, uniqueSlug(testInfo, 'cancel'));
  await authenticator.agree(false);
  await expect(page.getByLabel('Name of the new passkey')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page.getByRole('alert')).toContainText('No passkey was added');
  expect(await authenticator.credentials()).toEqual([]);
  await authenticator.agree(true);
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page.getByRole('link', { name: 'Passkey', exact: true })).toBeVisible();

  await page.context().clearCookies();
  await page.goto('/login?next=%2Frecent');
  await authenticator.agree(false);
  await passkeyButton(page).click();
  await expect(page.getByRole('alert')).toContainText('No passkey was used');
  await expect(page).toHaveURL('/login?next=%2Frecent');
  await authenticator.agree(true);
  await passkeyButton(page).click();
  await expect(page).toHaveURL('/recent');
});

test('no connection and a busy site have a message', async ({ page }) => {
  await addAuthenticator(page);
  await page.goto('/login');
  await page.route('**/login/passkey/options', (route) => route.abort());
  await passkeyButton(page).click();
  await expect(page.getByRole('alert')).toContainText('The site did not answer');
  await page.route('**/login/passkey/options', (route) =>
    route.fulfill({ status: 429, json: { message: 'Too many tries.' } }),
  );
  await passkeyButton(page).click();
  await expect(page.getByRole('alert')).toHaveText('Too many tries.');
});

test('managing passkeys and browsers works without JavaScript', async ({
  page,
  browser,
}, testInfo) => {
  await addAuthenticator(page);
  await newAccount(page, uniqueSlug(testInfo, 'plain'));
  await addPasskey(page, 'Phone');

  const plain = await withoutScripts(browser, page);
  await plain.goto('/account');
  await expect(plain.getByText('This browser cannot add a passkey')).toBeVisible();
  await expect(plain.getByRole('button', { name: 'Add a passkey' })).toBeHidden();
  await plain.getByRole('link', { name: 'Phone' }).click();
  await plain.getByLabel('Name').fill('Old phone');
  await plain.getByRole('button', { name: 'Rename' }).click();
  await plain.getByRole('link', { name: 'Old phone' }).click();
  await plain.getByRole('button', { name: 'Remove this passkey' }).click();
  await expect(plain.locator('#passkeys')).not.toContainText('Old phone');
  await plain.context().close();
});

test('sign out every other browser', async ({ page, browser }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'others');
  const email = await newAccount(page, slug);
  await expect(page.locator('#browsers')).toContainText('No other browser is signed in');
  const other = await withoutScripts(browser);
  await signIn(other, email, `/account?for=${slug}-other`);
  await other.getByRole('button', { name: 'Sign out every other browser' }).click();
  await expect(other.locator('#browsers')).toContainText('No other browser is signed in');
  await page.goto('/account');
  await expect(page).toHaveURL(/\/login/);
  await other.context().close();
});

test('no button without JavaScript, or in a browser without passkeys', async ({
  page,
  browser,
}) => {
  const plain = await withoutScripts(browser);
  await plain.goto('/login');
  await expect(plain.getByLabel('Email address')).toBeVisible();
  await expect(passkeyButton(plain)).toBeHidden();
  await expect(plain.getByRole('heading', { name: 'Already added a passkey?' })).toBeHidden();
  await plain.context().close();

  await page.addInitScript('delete window.PublicKeyCredential');
  await page.goto('/login');
  await expect(page.getByLabel('Email address')).toBeVisible();
  await expect(passkeyButton(page)).toBeHidden();
});

test('at an IP address, signing in works and says nothing of passkeys', async ({
  page,
  baseURL,
}, testInfo) => {
  const { port } = new URL(baseURL ?? '');
  const slug = uniqueSlug(testInfo, 'address');
  const email = `${slug}@anytown.example`;
  const origin = `http://127.0.0.1:${port}`;
  await page.goto(`${origin}/login?next=%2Faccount`);
  await expect(page.getByRole('main')).not.toContainText(/passkey/i);
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Send me a sign-in link' }).click();
  await page.goto(`${origin}/login/dev-mailbox`);
  await page.locator('.mailbox li', { hasText: email }).getByRole('link').first().click();
  await page.getByLabel('Display name').fill(slug.slice(-30));
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(`${origin}/account`);
  await expect(page.getByRole('main')).not.toContainText(/passkey/i);
  await expect(page.getByRole('heading', { name: 'Other browsers' })).toBeVisible();
});

test('passkeys work through a tunnel to another port of localhost', async ({
  browser,
  baseURL,
}, testInfo) => {
  // What `ssh -L` does: it passes on the bytes, and the browser names the port of the tunnel.
  const target = Number(new URL(baseURL ?? '').port);
  const tunnel = createServer((socket) => {
    const server = connect(target, 'localhost');
    socket.on('error', () => server.destroy()).pipe(server);
    server.on('error', () => socket.destroy()).pipe(socket);
  });
  await new Promise<void>((resolve) => tunnel.listen(0, '127.0.0.1', resolve));
  const { port } = tunnel.address() as AddressInfo;
  const context = await browser.newContext({ baseURL: `http://localhost:${port}` });
  try {
    const page = await context.newPage();
    await addAuthenticator(page);
    await newAccount(page, uniqueSlug(testInfo, 'tunnel'));
    await addPasskey(page, 'Laptop');
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.goto('/login?next=%2Frecent');
    await passkeyButton(page).click();
    await expect(page).toHaveURL(`http://localhost:${port}/recent`);
  } finally {
    await context.close();
    tunnel.close();
  }
});

const OPTIONS = '**/login/passkey/options';

/** The browser keeps the page for the back button and shows it again. Playwright turns that off. */
const leaveAndComeBack = (page: Page) =>
  page.evaluate(`for (const type of ['pagehide', 'pageshow'])
    window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }))`);

for (const [how, goOn] of [
  ['the browser brings the page back', leaveAndComeBack],
  ['the next page never comes', (page: Page) => page.clock.runFor('00:10')],
] as const)
  test(`the button does nothing while the page signs in, until ${how}`, async ({
    page,
  }, testInfo) => {
    await addAuthenticator(page);
    await newAccount(page, uniqueSlug(testInfo, 'once'));
    await addPasskey(page, 'Phone');
    await page.context().clearCookies();
    let challenges = 0;
    let answers = 0;
    await page.route(OPTIONS, (route) => {
      challenges++;
      return route.continue();
    });
    // The browser stays on the page after this status, as after its stop button.
    await page.route('**/login/passkey', (route) => {
      answers++;
      return route.fulfill({ status: 204 });
    });
    await page.clock.install();
    await page.goto('/login?next=%2Frecent');
    await passkeyButton(page).click();
    await expect.poll(() => answers).toBe(1);
    await passkeyButton(page).click();
    await page.waitForTimeout(500);
    expect({ challenges, answers }).toEqual({ challenges: 1, answers: 1 });

    await page.unroute('**/login/passkey');
    await goOn(page);
    await passkeyButton(page).click();
    await expect(page).toHaveURL('/recent');
  });

test('no dialog is open when the browser brings the page back', async ({ page }) => {
  // A dialog that stays open until the page closes it.
  await page.addInitScript(`{
    window.dialogs = [];
    navigator.credentials.get = ({ signal }) =>
      new Promise((resolve, reject) => {
        window.dialogs.push(signal);
        signal.addEventListener('abort', () => reject(signal.reason));
      });
  }`);
  const dialogs = () =>
    page.evaluate("window.dialogs.map((signal) => (signal.aborted ? 'closed' : 'open'))");
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = 0;
  await page.route(OPTIONS, async (route) => {
    held++;
    await released;
    // The page can have given up this request.
    await route.continue().catch(() => undefined);
  });
  await page.goto('/login');

  // The site has not answered the click yet.
  await passkeyButton(page).click();
  await expect.poll(() => held).toBe(1);
  await leaveAndComeBack(page);
  release();
  await page.waitForTimeout(500);
  expect(await dialogs()).toEqual([]);
  await expect(page.getByRole('alert')).toBeHidden();

  // The dialog is open.
  await passkeyButton(page).click();
  await expect.poll(dialogs).toEqual(['open']);
  await leaveAndComeBack(page);
  await expect.poll(dialogs).toEqual(['closed']);
  await expect(page.getByRole('alert')).toBeHidden();
  await passkeyButton(page).click();
  await expect.poll(dialogs).toEqual(['closed', 'open']);
});
