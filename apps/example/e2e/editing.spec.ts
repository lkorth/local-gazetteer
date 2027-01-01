import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { signIn, uniqueSlug } from './helpers.js';

// These tests run with JavaScript turned off: the editor is a plain form.

test('a trusted editor creates a page from a red link, edits it and restores the first version', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'create');
  const response = await page.goto(`/${slug}`);
  expect(response?.status()).toBe(404);
  await page.getByRole('link', { name: 'Create this page' }).click();
  await expect(page).toHaveURL(/\/login\?next=/);
  await signIn(page, 'dot@anytown.example', `/edit/${slug}`);

  await page.getByLabel('Title').fill('The E2E Bench');
  await page.getByLabel('Kind of page').selectOption('topic');
  await page
    .getByLabel('Text', { exact: true })
    .fill('A bench near [[Courthouse Square]] and [[No Such Place Here]].');
  await page.getByRole('button', { name: 'Preview' }).click();
  const preview = page.locator('.editor-preview');
  await expect(preview.getByRole('link', { name: 'Courthouse Square' })).toBeVisible();
  await expect(preview.getByText('no-such-place-here')).toBeVisible();

  await page.getByLabel('Describe your change').fill('New page');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('The E2E Bench');

  await page.getByRole('link', { name: 'Edit this page' }).click();
  await page.getByLabel('Text', { exact: true }).fill('Painted green in the spring.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.locator('.page-body')).toHaveText('Painted green in the spring.');

  await page.getByRole('link', { name: 'History' }).click();
  const items = page.locator('.history-item');
  await expect(items).toHaveCount(2);
  await items.last().getByRole('link').click();
  await page.getByRole('button', { name: 'Restore this version' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  await expect(page.locator('.page-body')).toContainText('A bench near');
});

test('the writing guide opens from the form in a new tab, and the text stays', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'guide');
  await signIn(page, 'dot@anytown.example', `/edit/${slug}`);
  const text = page.getByLabel('Text', { exact: true });
  await text.fill('Half a sentence about');
  const newTab = page.waitForEvent('popup');
  await page
    .getByRole('main')
    .getByRole('link', { name: 'Writing for the Gazetteer (opens in a new tab)' })
    .click();
  const guide = await newTab;
  await expect(guide.getByRole('heading', { level: 1 })).toHaveText('Writing for the Gazetteer');
  await expect(page).toHaveURL(`/edit/${slug}`);
  await expect(text).toHaveValue('Half a sentence about');
});

test('the license opens from the form in a new tab, and the text stays', async ({
  page,
  context,
}, testInfo) => {
  await context.route(/^https:/, (route) => route.fulfill({ body: 'The license' }));
  const slug = uniqueSlug(testInfo, 'license');
  await signIn(page, 'dot@anytown.example', `/edit/${slug}`);
  const text = page.getByLabel('Text', { exact: true });
  await text.fill('Half a sentence about');
  const newTab = page.waitForEvent('popup');
  await page
    .getByRole('main')
    .getByRole('link', { name: 'CC BY-SA 4.0 (opens in a new tab)' })
    .click();
  await expect(await newTab).toHaveURL('https://creativecommons.org/licenses/by-sa/4.0/');
  await expect(page).toHaveURL(`/edit/${slug}`);
  await expect(text).toHaveValue('Half a sentence about');
});

test('after a failed save, the problems have the focus and lead to their fields @phone', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'problems');
  await signIn(page, 'dot@anytown.example', `/edit/${slug}`);
  await page.getByLabel('Also listed as, choice 1').selectOption('Park');
  await page.getByLabel('City or village').fill('Elsewhere');
  await page.getByLabel('Latitude').fill('40');
  await page.getByLabel('Tags', { exact: true }).fill('not/a/tag');

  // Preview and Publish check the form in the same way.
  for (const button of ['Preview', 'Publish']) {
    await page.getByRole('button', { name: button }).click();
    const problems = page.getByRole('alert');
    await expect(problems).toBeFocused();
    await expect(problems).toBeInViewport();
    await expect(problems.getByRole('listitem')).toHaveText([
      'Fill in both “Latitude” and “Longitude”, as numbers.',
      '“Also listed as” needs a “Place type”.',
      'An address needs “Street address”, not only “City or village” or “ZIP code”.',
      /^“Tags” can have only lowercase letters/,
    ]);
    for (const [link, label] of [
      [/^Fill in both/, 'Longitude'],
      [/^“Also listed as”/, 'Also listed as, choice 1'],
      [/^An address/, 'Street address'],
      [/^“Tags”/, 'Tags'],
    ] as const) {
      await page.getByRole('link', { name: link }).press('Enter');
      await expect(page.getByLabel(label, { exact: true })).toBeFocused();
      // The first menu of a group has the label of the group, without the number of the choice.
      const text = label.replace(/, choice.*/, '');
      await expect(page.locator('label', { hasText: text }).first()).toBeInViewport();
    }
  }
});

test('a new account’s edit waits for review until a trusted editor approves it', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'review');
  await signIn(page, `${slug}@anytown.example`, `/edit/${slug}`, 'E2E Newcomer');
  const title = `Newcomer ${slug}`;
  await page.getByLabel('Title').fill(title);
  await page.getByLabel('Kind of page').selectOption('topic');
  await page.getByLabel('Text', { exact: true }).fill('Written by someone new.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('heading', { name: /waiting for review/ })).toBeVisible();
  expect((await page.goto(`/${slug}`))?.status()).toBe(404);

  const reviewer = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
  await signIn(reviewer, 'millrat@anytown.example', `/admin/review?for=${slug}`);
  const item = reviewer.locator('.review-item', { hasText: title });
  await expect(item.locator('ins', { hasText: 'Written by someone new.' })).toBeVisible();
  await item.getByRole('button', { name: 'Approve' }).click();
  await expect(reviewer.locator('.review-item', { hasText: title })).toHaveCount(0);

  await page.goto(`/${slug}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
});

test('the author of an edit that waits goes on from it, and others read that it waits', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'waits');
  const title = `Waiting ${slug}`;
  const text = page.getByLabel('Text', { exact: true });
  await signIn(page, `${slug}@anytown.example`, `/edit/${slug}`, 'E2E Waiter');
  await page.getByLabel('Title').fill(title);
  await page.getByLabel('Kind of page').selectOption('topic');
  await text.fill('The first version.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('link', { name: 'keep working on your edit' }).click();
  await expect(page.getByText('Your edit is waiting for review')).toBeVisible();
  await expect(text).toHaveValue('The first version.');
  await text.fill('The second version.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('link', { name: 'See the edit you sent' }).click();
  await expect(page.locator('.diff')).toContainText('The second version.');

  const context = await browser.newContext({ javaScriptEnabled: false });
  const other = await context.newPage();
  await signIn(other, 'millrat@anytown.example', `/edit/${slug}`);
  await expect(other.getByLabel('Text', { exact: true })).toHaveValue('');
  const notice = other.locator('.notice', { hasText: 'Someone else’s edit is waiting' });
  await notice.getByRole('link', { name: 'Read the edit by E2E Waiter' }).click();
  await expect(other.locator('.diff')).toContainText('The second version.');
  await other.goto('/admin/review');
  const item = other.locator('.review-item', { hasText: title });
  await expect(item).toHaveCount(1);
  await expect(item).toContainText('you only need to review this one');
  await item.getByRole('button', { name: 'Reject' }).click();
  await expect(item).toHaveCount(0);
  await context.close();
});

test('a moderator protects a page, and a trusted editor’s change then waits for them', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'protected');
  await signIn(page, 'dot@anytown.example', `/edit/${slug}`);
  await page.getByLabel('Title', { exact: true }).fill(slug);
  await page.getByLabel('Kind of page').selectOption('topic');
  await page.getByLabel('Text', { exact: true }).fill('The first rule.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);

  await page.goto(`/edit/${slug}/history`);
  await page.getByRole('link', { name: 'Protection' }).click();
  await page.getByLabel('Reason').fill('The rules for everyone');
  await page.getByRole('button', { name: 'Protect this page' }).click();
  await expect(page.locator('.recent-list')).toContainText('The rules for everyone');
  await page
    .getByRole('navigation', { name: 'Moderation' })
    .getByRole('link', { name: 'Protected pages' })
    .click();
  await expect(page.getByRole('main').getByRole('link', { name: slug })).toBeVisible();

  const context = await browser.newContext({ javaScriptEnabled: false });
  const editor = await context.newPage();
  await signIn(editor, 'millrat@anytown.example', `/edit/${slug}`);
  const notice = editor.locator('.notice', { hasText: 'needs approval' });
  await expect(notice).toBeVisible();
  await editor.getByLabel('Text', { exact: true }).fill('The second rule.');
  await editor.getByRole('button', { name: 'Publish' }).click();
  await expect(editor.getByRole('heading', { name: /waiting for review/ })).toBeVisible();
  await editor.goto('/admin/review');
  await expect(editor.locator('.review-item', { hasText: slug })).toHaveCount(0);
  await editor.goto(`/${slug}`);
  await expect(editor.locator('main')).toContainText('The first rule.');

  await page.goto('/admin/review');
  const item = page.locator('.review-item', { hasText: slug });
  await expect(item).toContainText('This page is protected');
  await item.getByRole('button', { name: 'Approve' }).click();
  await editor.reload();
  await expect(editor.locator('main')).toContainText('The second rule.');

  // Without the protection, the same editor publishes at once.
  await page.goto(`/admin/protected/${slug}`);
  await page.getByLabel('Reason').fill('Calm again');
  await page.getByRole('button', { name: 'Stop protecting this page' }).click();
  await editor.goto(`/edit/${slug}`);
  await expect(editor.getByLabel('Text', { exact: true })).toBeVisible();
  await expect(notice).toHaveCount(0);
  await editor.getByLabel('Text', { exact: true }).fill('The third rule.');
  await editor.getByRole('button', { name: 'Publish' }).click();
  await expect(editor).toHaveURL(`/${slug}`);
  await context.close();
});

test('two people who change one page at once get the changes of both', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'two-people');
  const text = (who: Page) => who.getByLabel('Text', { exact: true });
  const write = async (who: Page, words: string, button: string) => {
    await text(who).fill(words);
    await who.getByRole('button', { name: button, exact: true }).click();
  };
  await signIn(page, 'ferris@anytown.example', `/edit/${slug}`);
  await page.getByLabel('Kind of page').selectOption('topic');
  await write(page, 'First.\n\nSecond.\n\nThird.', 'Publish');
  await expect(page).toHaveURL(`/${slug}`);

  const context = await browser.newContext({ javaScriptEnabled: false });
  const other = await context.newPage();
  await signIn(other, 'ron@anytown.example', `/edit/${slug}?as=ron`);

  await page.goto(`/edit/${slug}`);
  await write(page, 'First by Ferris.\n\nSecond.\n\nThird.', 'Publish');
  await expect(page).toHaveURL(`/${slug}`);

  // Ron changed something else, so one more press is enough.
  await write(other, 'First.\n\nSecond.\n\nThird by Ron.', 'Publish');
  await expect(other.getByRole('alert')).toBeFocused();
  await expect(other.getByRole('alert')).toContainText('changed this page while you were editing');
  await expect(other.locator('.diff ins')).toHaveText('First by Ferris.');
  await expect(text(other)).toHaveValue('First by Ferris.\n\nSecond.\n\nThird by Ron.');
  await other.getByRole('button', { name: 'Publish' }).click();
  await expect(other).toHaveURL(`/${slug}`);
  await expect(other.locator('.page-body')).toHaveText(/First by Ferris.*Third by Ron\./s);

  // Now both change the same line, and Ron decides.
  await other.goto(`/edit/${slug}?as=ron`);
  await page.goto(`/edit/${slug}`);
  await write(page, 'First by Ferris.\n\nSecond by Ferris.\n\nThird by Ron.', 'Publish');
  await expect(page).toHaveURL(`/${slug}`);
  const mine = 'First by Ferris.\n\nSecond by Ron.\n\nThird by Ron.';
  await write(other, mine, 'Publish');
  await expect(other.getByText('You both changed the same part of the page.')).toBeVisible();
  await expect(text(other)).toHaveValue(mine);
  await other.getByRole('button', { name: 'Use my choice' }).click();
  await expect(other.getByText('Choose a version first.')).toBeVisible();
  await expect(other.getByRole('group', { name: 'Text at the top' })).toContainText(
    'Second by Ferris.',
  );
  await other.getByLabel('Keep both, one after the other').check();
  await other.getByRole('button', { name: 'Use my choice' }).click();
  await expect(text(other)).toHaveValue(
    'First by Ferris.\n\nSecond by Ferris.\n\nSecond by Ron.\n\nThird by Ron.',
  );
  await other.getByRole('button', { name: 'Publish' }).click();
  await expect(other).toHaveURL(`/${slug}`);
  await expect(other.locator('.page-body p')).toHaveCount(4);
  await context.close();
});

test('a reviewer approves an edit together with what changed on the page since', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'moved-on');
  const title = `Moved on ${slug}`;
  const text = (who: Page) => who.getByLabel('Text', { exact: true });
  await signIn(page, 'ron@anytown.example', `/edit/${slug}`);
  await page.getByLabel('Title').fill(title);
  await page.getByLabel('Kind of page').selectOption('topic');
  await text(page).fill('First.\n\nSecond.\n\nThird.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);

  const context = await browser.newContext({ javaScriptEnabled: false });
  const author = await context.newPage();
  await signIn(author, `${slug}@anytown.example`, `/edit/${slug}`, 'New Neighbor');
  await text(author).fill('First.\n\nSecond.\n\nThird by a neighbor.');
  await author.getByRole('button', { name: 'Publish' }).click();
  await expect(author.getByRole('heading', { name: /waiting for review/ })).toBeVisible();

  await page.goto(`/edit/${slug}`);
  await text(page).fill('First by Ron.\n\nSecond.\n\nThird.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);

  await page.goto('/admin/review');
  const item = page.locator('.review-item', { hasText: title });
  await expect(item).toContainText('The page changed after New Neighbor sent this edit.');
  await expect(item.locator('.diff ins')).toHaveText('Third by a neighbor.');
  await item.getByRole('button', { name: 'Approve' }).click();
  await expect(page).toHaveURL('/admin/review');
  await expect(page.locator('.review-item', { hasText: title })).toHaveCount(0);

  await author.goto(`/${slug}`);
  await expect(author.locator('.page-body')).toHaveText(
    /First by Ron\..*Second\..*Third by a neighbor\./s,
  );
  await author.goto(`/edit/${slug}/history`);
  await expect(author.getByText('Approved with newer changes')).toBeVisible();
  await author.getByRole('link', { name: 'See the edit as it was sent' }).click();
  await expect(author.getByRole('link', { name: 'See the version that went live' })).toBeVisible();
  await context.close();
});

test('an editor writes the description of a place type, which shows above its listing', async ({
  page,
}, testInfo) => {
  const words = `Spans the race ${uniqueSlug(testInfo, 'bridge')}.`;
  await signIn(page, 'dot@anytown.example', '/edit/types/covered-bridge');
  await expect(page.getByLabel('Title')).toHaveValue('Covered bridge');
  await expect(page.getByLabel('Title')).not.toBeEditable();
  await page.getByLabel('Text', { exact: true }).fill(words);
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL('/types/covered-bridge');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Covered bridges');
  await expect(page.locator('.page-body')).toHaveText(words);
  await expect(page.locator('.entry-pages')).toBeVisible();
});

test('an editor gives a place an address and a location, without the map', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'address');
  await signIn(page, 'ron@anytown.example', `/edit/${slug}`);
  await expect(page.locator('.map-picker')).toBeHidden();
  await page.getByLabel('Street address').fill('14 Depot Street');
  await page.getByLabel('Latitude').fill('40.0012');
  await page.getByLabel('Longitude').fill('-100.0037');
  await page.getByLabel('Text', { exact: true }).fill('A shed.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  const where = page.locator('.page-location');
  await expect(where).toContainText('14 Depot Street');
  await expect(where).toContainText('Anytown, XX 00000');
  await expect(
    where.getByRole('link', { name: 'Open 40.00120, -100.00370 in maps' }),
  ).toBeVisible();
});

test('the preview gives hints about likely mistakes', async ({ page }, testInfo) => {
  await signIn(page, 'dot@anytown.example', `/edit/${uniqueSlug(testInfo, 'hints')}`);
  await page.getByLabel('Title').fill('Hints');
  await page.getByLabel('Text', { exact: true }).fill('##Colors\n\nA fact.[^1]');
  await page.getByRole('button', { name: 'Preview' }).click();
  const preview = page.locator('.editor-preview');
  await expect(preview.getByText('“##Colors” needs a space after the # signs')).toBeVisible();
  await expect(preview.getByText('The reference “1” doesn’t say where')).toBeVisible();
});
