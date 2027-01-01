import { expect, test } from '@playwright/test';
import { signIn, uniqueSlug } from './helpers.js';

// These tests run with JavaScript turned off. Without an account, a client can send only a few
// reports a day, and all tests count as one client, so only one report here is sent that way.

test('a reader without an account reports a page, and a moderator deals with it', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'report');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  await page.getByLabel('Title').fill(`Barn ${slug}`);
  await page.getByLabel('Text', { exact: true }).fill('Ann lives in the red barn.');
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page).toHaveURL(`/${slug}`);

  const visitors = await browser.newContext({ javaScriptEnabled: false });
  const reader = await visitors.newPage();
  await reader.goto(`/${slug}`);
  await reader.getByRole('link', { name: 'Report this page' }).click();
  await expect(reader.getByText('you won’t get an answer')).toBeVisible();
  await reader.getByLabel('It shows private details about someone').check();
  // The browser would stop an empty field, so this one has only spaces.
  await reader.getByLabel('What should the moderators know?').fill('   ');
  const send = reader.getByRole('button', { name: 'Send report' });
  await send.click();
  await expect(
    reader.getByRole('link', { name: 'Say what’s wrong and where it is.' }),
  ).toBeVisible();
  await expect(reader.getByLabel('It shows private details about someone')).toBeChecked();

  // From here on without a problem, because the way back leads to the page that someone saw last.
  await reader.getByRole('link', { name: 'Cancel' }).click();
  await reader.getByRole('link', { name: 'Report this page' }).click();
  await reader.getByLabel('It shows private details about someone').check();
  const text = 'It says where I live.\n\nPlease take <b>that</b> out.';
  await reader.getByLabel('What should the moderators know?').fill(text);
  await send.click();
  await expect(reader.getByRole('heading', { name: 'Thank you for your report' })).toBeVisible();
  await expect(reader).toHaveURL(`/report/sent?page=${slug}`);
  // Nobody else at this computer finds the text on the way back.
  await reader.goBack();
  await expect(reader.getByLabel('What should the moderators know?')).not.toHaveValue(
    /where I live/,
  );
  await reader.goForward();
  expect(await visitors.cookies()).toEqual([]);
  await reader.getByRole('link', { name: 'Back to the page' }).click();
  await expect(reader).toHaveURL(`/${slug}`);

  const moderators = await browser.newContext({ javaScriptEnabled: false });
  const moderator = await moderators.newPage();
  await signIn(moderator, 'dot@anytown.example', '/admin/review');
  const item = moderator.locator('.review-item', { hasText: slug });
  await expect(item).toContainText('Sent without an account');
  await expect(item).toContainText('Please take <b>that</b> out.');
  await item.getByRole('link', { name: 'Edit the page' }).click();
  await moderator.getByLabel('Text', { exact: true }).fill('A red barn.');
  await moderator.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(moderator).toHaveURL(`/${slug}`);

  await moderator.goto('/admin/review');
  await item.getByRole('button', { name: 'Close as fixed' }).click();
  await expect(moderator).toHaveURL('/admin/review');
  await expect(item).toHaveCount(0);

  // It was the wrong one, so it has to come back.
  await moderator.getByRole('link', { name: 'Closed reports' }).click();
  const closed = moderator.getByRole('listitem').filter({ hasText: slug });
  await expect(closed).toContainText('closed this report as fixed');
  await expect(closed).toContainText('It says where I live.');
  await closed.getByRole('button', { name: 'Reopen this report' }).click();
  await expect(item).toContainText('It says where I live.');
  await item.getByRole('button', { name: 'Dismiss this report' }).click();
  await expect(item).toHaveCount(0);
});
