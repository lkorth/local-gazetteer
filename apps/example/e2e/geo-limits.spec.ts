import type { BrowserContext } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { expectNoOverflow } from './checks.js';
import { requestSignInLink, openSignInLink, signIn, uniqueSlug } from './helpers.js';

// The limits by location (decision 0028), at the address where the server of these tests has them
// (worker.ts): the United States for reading, and US-XX for editing.

const LIMITED = `http://limited.localhost:${process.env.E2E_PORT ?? 8788}`;
test.use({ baseURL: LIMITED });

/** From now on, requests come from this place. */
const goTo = (context: BrowserContext, place: string) =>
  context.addCookies([{ name: 'local-location', value: place, url: LIMITED }]);

test('a reader outside gets a short page, signs in, and reads on @phone', async ({
  page,
  context,
}, testInfo) => {
  const email = `${uniqueSlug(testInfo, 'traveler')}@anytown.example`;
  await signIn(page, email, '/recent', 'E2E Traveler');
  await page.goto('/account');
  await page.context().clearCookies();

  await goTo(context, 'CA-ON');
  const refused = await page.goto('/luckys-diner');
  expect(refused?.status()).toBe(403);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'You can’t read this site from here',
  );
  await expect(page.getByText('is open to readers in the United States')).toBeVisible();
  await expect(page.locator('main')).not.toContainText('Lucky');
  await expectNoOverflow(page, 'the refused page');

  await page.getByRole('main').getByRole('link', { name: 'Sign in' }).click();
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Send me a sign-in link' }).click();
  await openSignInLink(page, email, '/luckys-diner');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL('/luckys-diner');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Lucky');

  // Nothing of this reached the cache that the open site shares.
  const open = await page.request.get(
    `http://localhost:${process.env.E2E_PORT ?? 8788}/luckys-diner`,
  );
  expect(open.status()).toBe(200);
  expect(await open.text()).toContain('Lucky');
});

test('a reader outside can open the privacy page, and only that @phone', async ({
  page,
  context,
}) => {
  await goTo(context, 'CA-ON');
  await page.goto('/luckys-diner');
  await page.getByRole('main').getByRole('link', { name: 'Privacy Policy' }).click();
  await expect(page).toHaveURL('/privacy');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy at the Gazetteer');
  // The page has its style, and no list of pages that only people inside can open.
  await expect(page.locator('link[rel="stylesheet"]').first()).toHaveAttribute(
    'href',
    /^\/assets\//,
  );
  await expect(page.getByText('Pages that link here')).toHaveCount(0);
  await expectNoOverflow(page, 'the privacy page');
  // A link in its text leads back to the short page.
  await page.getByRole('main').getByRole('link', { name: 'Anytown Historical Society' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'You can’t read this site from here',
  );
});

test('an edit from outside comes back with its text, and works from inside', async ({
  page,
  context,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'far');
  await signIn(page, `${slug}@anytown.example`, `/edit/${slug}`, 'E2E Far Away');
  await goTo(context, 'US-YY');
  await page.reload();
  await expect(
    page.getByText('You can write and preview here, but you can’t publish.'),
  ).toBeVisible();

  await page.getByLabel('Title').fill('A far page');
  await page.getByLabel('Kind of page').selectOption('topic');
  await page.getByLabel('Text', { exact: true }).fill('A long text that must not get lost.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(
    page.getByText(/This site takes changes only from the area around Anytown/),
  ).toBeVisible();
  await expect(page.getByLabel('Title')).toHaveValue('A far page');
  await expect(page.getByLabel('Text', { exact: true })).toHaveValue(
    'A long text that must not get lost.',
  );

  await goTo(context, 'US-XX');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    'Your edit is waiting for review',
  );
});

test('an answer from outside comes back with its text, and its author can always withdraw it', async ({
  page,
  context,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'words');
  await signIn(page, `${slug}@anytown.example`, '/questions', 'E2E Far Away');
  await goTo(context, 'US-YY');
  await page.getByRole('link', { name: 'Do you have photos of the mill' }).click();
  await page.getByRole('link', { name: 'Answer this question' }).click();
  await expect(page.getByText('You can’t send this form from here.')).toBeVisible();
  await page.getByLabel('Your answer').fill(`My uncle built it, ${slug}.`);
  await page.getByRole('button', { name: 'Post your answer' }).click();
  await expect(page.getByText('Your answer isn’t saved')).toBeVisible();
  await expect(page.getByLabel('Your answer')).toHaveValue(`My uncle built it, ${slug}.`);

  await goTo(context, 'US-XX');
  await page.getByRole('button', { name: 'Post your answer' }).click();
  await expect(page.getByText('Your answer is waiting for review.')).toBeVisible();
  await goTo(context, 'US-YY');
  await page.getByRole('button', { name: 'Withdraw this answer' }).click();
  await expect(page.getByText('You withdrew this answer')).toBeVisible();
});

test('nobody makes a new account from outside, and the link still works later', async ({
  page,
  context,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'new');
  const email = `${slug}@anytown.example`;
  await goTo(context, 'US-YY');
  await page.goto(`/login?next=/${slug}`);
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Send me a sign-in link' }).click();
  await expect(page.getByText(`There’s no account with the address ${email}`)).toBeVisible();
  await expect(page.getByLabel('Email address')).toHaveValue(email);

  // Someone can also ask for the link at home and open it somewhere else.
  await goTo(context, 'US-XX');
  await requestSignInLink(page, email, `/${slug}`);
  await goTo(context, 'US-YY');
  await openSignInLink(page, email, `/${slug}`);
  await page.getByLabel('Display name').fill('E2E Too Far');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(
    page.getByText('New accounts are only for people in the area around Anytown'),
  ).toBeVisible();
  await expect(page.getByLabel('Display name')).toHaveValue('E2E Too Far');

  await goTo(context, 'US-XX');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(`/${slug}`);
});

test('someone far away whom an admin added makes an account and can edit @phone', async ({
  page,
  context,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'added');
  const email = `${slug}@anytown.example`;
  await signIn(page, 'extension@anytown.example', `/admin/accounts?for=${slug}`);
  await page.getByRole('link', { name: 'Add an account' }).click();
  await expect(page.getByText('not only from the area around Anytown')).toBeVisible();
  await expectNoOverflow(page, 'the form that adds an account');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Trusted editor').check();
  await page.getByRole('button', { name: 'Add the account' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: email })).toContainText('email sent');
  await expectNoOverflow(page, 'the list with someone who hasn’t signed in');
  await context.clearCookies();

  await goTo(context, 'CA-ON');
  await page.goto('/login/dev-mailbox');
  await expectNoOverflow(page, 'the email about the account');
  const message = page.locator('.mailbox li', { hasText: email });
  // The email leads to what the site keeps about them too, which opens from there.
  await message.getByRole('link', { name: /\/privacy$/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy at the Gazetteer');
  await page.goBack();
  await message.getByRole('link', { name: /\/login$/ }).click();
  await expect(page).toHaveURL('/login');
  await requestSignInLink(page, email, `/edit/${slug}`);
  await openSignInLink(page, email, `/edit/${slug}`);
  await page.getByLabel('Display name').fill('E2E Grew Up Here');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(`/edit/${slug}`);

  await page.getByLabel('Title').fill('Memories of the mill');
  await page.getByLabel('Kind of page').selectOption('topic');
  await page.getByLabel('Text', { exact: true }).fill('We went there each summer.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
});
