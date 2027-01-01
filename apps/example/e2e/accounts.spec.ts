import { expect, test } from '@playwright/test';
import { signIn, uniqueSlug } from './helpers.js';

// These tests run with JavaScript turned off. Each one makes its own accounts, because all
// tests share one database.

const ADMIN = 'extension@anytown.example';

test('an admin makes someone a moderator, who can then review an edit', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'role');
  // A display name has at most 40 characters.
  const name = `Helper ${slug.slice(-8)} ${testInfo.project.name.slice(0, 8)}`;
  const helperContext = await browser.newContext({ javaScriptEnabled: false });
  const helper = await helperContext.newPage();
  await signIn(helper, `${slug}@anytown.example`, `/account?for=${slug}`, name);
  expect((await helper.goto('/admin/review'))?.status()).toBe(403);

  // Someone new writes a page, which waits for review.
  const authorContext = await browser.newContext({ javaScriptEnabled: false });
  const author = await authorContext.newPage();
  await signIn(author, `${slug}-author@anytown.example`, `/edit/${slug}`, 'Author');
  await author.getByLabel('Title', { exact: true }).fill(slug);
  await author.getByLabel('Text', { exact: true }).fill('A new page.');
  await author.getByRole('button', { name: 'Publish' }).click();
  await expect(author.getByRole('heading', { name: /waiting for review/ })).toBeVisible();
  expect((await author.goto(`/${slug}`))?.status()).toBe(404);

  await signIn(page, ADMIN, `/account?for=${slug}`);
  await page.getByRole('link', { name: 'Moderation' }).click();
  await expect(page).toHaveURL('/admin');
  await page
    .getByRole('navigation', { name: 'Moderation' })
    .getByRole('link', { name: 'Accounts and roles' })
    .click();
  await page.getByLabel('Find an account').fill(name);
  await page.getByRole('button', { name: 'Find' }).click();
  await expect(page).toHaveURL('/admin/accounts');
  await page.getByRole('link', { name }).click();
  await expect(page.locator('main')).toContainText(`${slug}@anytown.example`);
  await page.getByLabel('Moderator', { exact: true }).check();
  await page.getByLabel('Reason').first().fill(`Helps with ${slug}`);
  await page.getByRole('button', { name: 'Change the role' }).click();
  await expect(page.locator('.recent-list')).toContainText('’s role from New to Moderator');

  // The session that is already open has the new role.
  await helper.goto('/admin/review');
  const item = helper.locator('.review-item', {
    has: helper.getByRole('link', { name: slug, exact: true }),
  });
  await item.getByRole('button', { name: 'Approve' }).click();
  await expect(helper).toHaveURL('/admin/review');
  expect((await helper.goto(`/${slug}`))?.status()).toBe(200);
  await helperContext.close();
  await authorContext.close();
});

test('an admin suspends an account, which signs it out, and lifts the suspension', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'suspend');
  const name = `Guest ${slug.slice(-8)} ${testInfo.project.name.slice(0, 8)}`;
  const guestContext = await browser.newContext({ javaScriptEnabled: false });
  const guest = await guestContext.newPage();
  await signIn(guest, `${slug}@anytown.example`, `/account?for=${slug}`, name);

  await signIn(page, ADMIN, `/admin/accounts?for=${slug}`);
  await page.getByLabel('Find an account').fill(`${slug}@anytown.example`);
  await page.getByRole('button', { name: 'Find' }).click();
  await page.getByRole('link', { name }).click();
  await page.getByLabel('Reason').last().fill('Spam');
  await page.getByRole('button', { name: 'Suspend the account' }).click();
  await expect(page.locator('.notice')).toContainText('This account is suspended');
  await guest.goto('/account');
  await expect(guest).toHaveURL(/\/login/);

  await page.getByLabel('Reason').last().fill('Sorted out');
  await page.getByRole('button', { name: 'Lift the suspension' }).click();
  await expect(page.locator('.recent-list')).toContainText('’s suspension');
  await signIn(guest, `${slug}@anytown.example`, `/account?for=${slug}-again`);
  await guestContext.close();
});

test('an admin removes an account, whose edits stay without the name', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'remove');
  const email = `${slug}@anytown.example`;
  const name = `Leaver ${slug.slice(-8)} ${testInfo.project.name.slice(0, 8)}`;
  const guestContext = await browser.newContext({ javaScriptEnabled: false });
  const guest = await guestContext.newPage();
  await signIn(guest, email, `/edit/${slug}`, name);
  await guest.getByLabel('Title', { exact: true }).fill(slug);
  await guest.getByLabel('Text', { exact: true }).fill('A new page.');
  await guest.getByRole('button', { name: 'Publish' }).click();
  await expect(guest.getByRole('heading', { name: /waiting for review/ })).toBeVisible();

  await signIn(page, ADMIN, `/admin/accounts?for=${slug}`);
  await page.getByLabel('Find an account').fill(email);
  await page.getByRole('button', { name: 'Find' }).click();
  await page.getByRole('link', { name }).click();
  await page.getByRole('link', { name: 'Remove this account' }).click();
  await expect(page.locator('main')).toContainText(email);
  await page.getByRole('link', { name: 'Keep this account' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  await page.getByRole('link', { name: 'Remove this account' }).click();
  await page.getByRole('button', { name: 'Remove this account' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Former editor');
  await expect(page.locator('.notice')).toContainText('This account was removed on');
  await expect(page.locator('main')).not.toContainText(name);

  // The edit still waits, and goes live under the other name.
  await page.goto('/admin/review');
  const item = page.locator('.review-item', {
    has: page.getByRole('link', { name: slug, exact: true }),
  });
  await expect(item).toContainText('Former editor');
  await item.getByRole('button', { name: 'Approve' }).click();
  await page.goto(`/edit/${slug}/history`);
  await expect(page.locator('.history-list')).toContainText('Former editor');

  // The address makes a new account.
  await guest.goto('/account');
  await expect(guest).toHaveURL(/\/login/);
  await signIn(guest, email, `/account?for=${slug}-again`, 'Newcomer');
  await expect(guest.locator('main')).toContainText('Newcomer');
  await expect(guest.getByRole('link', { name: slug, exact: true })).toHaveCount(0);
  await guestContext.close();
});

test('an admin adds an email address, which gets an email, and removes it again', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'add');
  const email = `${slug}@anytown.example`;
  await signIn(page, ADMIN, `/admin/accounts?for=${slug}`);
  await page.getByRole('link', { name: 'Add an account' }).click();
  await page.getByLabel('Email address').fill('dot@anytown.example');
  await page.getByLabel('New', { exact: true }).check();
  await page.getByRole('button', { name: 'Add the account' }).click();
  await expect(page.getByRole('alert')).toContainText('already has an account');
  await expect(page.getByRole('alert').getByRole('link')).toHaveText('Dot at the Library');

  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Add the account' }).click();
  await expect(page).toHaveURL(/\/admin\/accounts#added-/);
  const entry = page.getByRole('listitem').filter({ hasText: email });
  await expect(entry).toContainText('New, added by County Extension Office');
  await expect(entry).toContainText('email sent');

  await page.goto('/login/dev-mailbox');
  const message = page.locator('.mailbox li', { hasText: email });
  await expect(message).toContainText('County Extension Office, who helps run');
  await expect(message.getByRole('link', { name: /\/login$/ })).toHaveAttribute('href', /\/login$/);
  await expect(message.getByRole('link', { name: /\/privacy$/ })).toBeVisible();

  await page.goto('/admin/accounts');
  await page.getByRole('button', { name: `Remove this email address (${email})` }).click();
  await expect(page).toHaveURL('/admin/accounts');
  await expect(page.locator('main')).not.toContainText(email);
});
