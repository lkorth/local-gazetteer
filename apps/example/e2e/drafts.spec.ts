import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { signIn, uniqueSlug } from './helpers.js';

// The editor's script runs only in this file's project, which turns JavaScript on.

test('the editor keeps a draft in the browser and offers it back', async ({
  page,
  context,
}, testInfo) => {
  page.on('dialog', (dialog) => dialog.accept());
  const slug = uniqueSlug(testInfo, 'draft');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);

  await page.getByLabel('Text', { exact: true }).fill('Words I do not want to lose.');
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), `gazetteer:draft:${slug}`))
    .toContain('Words I do not want to lose.');

  const offline = page.getByText('You’re offline');
  await context.setOffline(true);
  await expect(offline).toBeVisible();
  await context.setOffline(false);
  await expect(offline).toBeHidden();

  // The offer stays until the author answers it, whatever the connection does.
  await page.reload();
  const offer = page.locator('.editor-draft');
  await expect(offer).toContainText('You have unsaved changes');
  await context.setOffline(true);
  await expect(offline).toBeVisible();
  await expect(offer).toContainText('You have unsaved changes');
  await context.setOffline(false);
  await expect(offline).toBeHidden();
  await expect(offer).toContainText('You have unsaved changes');

  // On a phone, the second button goes below the first one, and they do not touch.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  const restore = (await offer.getByRole('button', { name: 'Restore' }).boundingBox())!;
  const discard = (await offer.getByRole('button', { name: 'Discard' }).boundingBox())!;
  expect(discard.y - (restore.y + restore.height)).toBeGreaterThanOrEqual(8);
  await page.setViewportSize(size);

  await page.getByRole('button', { name: 'Restore my changes' }).click();
  await expect(page.getByLabel('Text', { exact: true })).toHaveValue(
    'Words I do not want to lose.',
  );

  await page.goto('/account');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL('/');
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((k) => k.startsWith('gazetteer:draft:')),
    ),
  ).toEqual([]);
});

/** The texts of the drafts that the browser keeps for a page, newest first. */
const draftsOf = (page: Page, slug: string) =>
  page.evaluate((key) => {
    type Stored = { savedAt: string; fields: { body: string } };
    return Object.keys(localStorage)
      .filter((k) => k === key || k.startsWith(`${key}#`))
      .map((k) => JSON.parse(localStorage.getItem(k)!) as Stored)
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt))
      .map((draft) => draft.fields.body);
  }, `gazetteer:draft:${slug}`);

test('typing while a draft is offered keeps both, until the author decides', async ({
  page,
}, testInfo) => {
  page.on('dialog', (dialog) => dialog.accept());
  const slug = uniqueSlug(testInfo, 'both');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  const text = page.getByLabel('Text', { exact: true });
  const offer = page.locator('.editor-draft');
  await text.fill('The old words.');
  await expect.poll(() => draftsOf(page, slug)).toEqual(['The old words.']);
  await page.reload();
  await expect(offer).toContainText('This browser keeps them until you publish.');
  await text.fill('The new words.');
  await expect.poll(() => draftsOf(page, slug)).toEqual(['The new words.', 'The old words.']);
  await expect(offer.getByRole('button', { name: 'Restore my changes' })).toBeVisible();

  // Both are there after the browser closed. The newest comes first.
  await page.reload();
  const restore = offer.getByRole('button', { name: /^Restore the changes from / });
  await expect(restore).toHaveCount(2);
  await expect(restore.first()).toHaveAccessibleDescription(/The new words\./);
  await expect(restore.last()).toHaveAccessibleDescription(/The old words\./);
  await restore.last().click();
  await expect(text).toHaveValue('The old words.');
  await expect(offer).toBeFocused();
  await expect(offer).toContainText('Your changes are back in the form.');

  // The text in the form and the offered one change places, so neither gets lost.
  await text.fill('The old words, and more.');
  await offer.getByRole('button', { name: 'Restore my changes' }).click();
  await expect(text).toHaveValue('The new words.');
  await expect(offer.getByRole('button', { name: 'Restore my changes' })).toBeVisible();
  await offer.getByRole('button', { name: 'Discard changes' }).click();
  await expect(offer).toHaveText('Your unsaved changes are gone.');
  expect(await draftsOf(page, slug)).toEqual(['The new words.']);
});

test('a preview keeps the offer of the old draft, and its own text', async ({ page }, testInfo) => {
  page.on('dialog', (dialog) => dialog.accept());
  const slug = uniqueSlug(testInfo, 'previewed');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  const text = page.getByLabel('Text', { exact: true });
  await text.fill('The old words.');
  await expect.poll(() => draftsOf(page, slug)).toHaveLength(1);
  await page.reload();
  for (const words of ['The new words.', 'The newest words.']) {
    await text.fill(words);
    await page.getByRole('button', { name: 'Preview' }).click();
    await expect(page.locator('.editor-preview')).toContainText(words);
    await expect(page.locator('.editor-draft')).toContainText('You have unsaved changes');
    expect(await draftsOf(page, slug)).toEqual([words, 'The old words.']);
  }
});

for (const [who, email] of [
  ['a trusted editor', 'alum88@anytown.example'],
  ['a new account', 'newbie@anytown.example'],
] as const) {
  test(`after ${who} ignores the offer and publishes, no draft is left`, async ({
    page,
  }, testInfo) => {
    page.on('dialog', (dialog) => dialog.accept());
    const slug = uniqueSlug(testInfo, 'ignored');
    await signIn(page, email, `/edit/${slug}`);
    const text = page.getByLabel('Text', { exact: true });
    await text.fill('The old words.');
    await expect.poll(() => draftsOf(page, slug)).toHaveLength(1);
    await page.reload();
    await text.fill('The new words.');
    // A publish that fails takes nothing away.
    await page.getByLabel('Latitude').fill('40');
    await page.getByRole('button', { name: 'Publish' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    expect(await draftsOf(page, slug)).toEqual(['The new words.', 'The old words.']);
    await page.getByLabel('Latitude').fill('');
    await page.getByRole('button', { name: 'Publish' }).click();
    await expect(text).toBeHidden();
    await page.goto(`/edit/${slug}`);
    await expect(text).toHaveValue('The new words.');
    await expect(page.locator('.editor-draft')).toBeHidden();
    expect(await draftsOf(page, slug)).toEqual([]);
  });
}

test('two tabs with the same page keep a draft each', async ({ page, context }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'tabs');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  const other = await context.newPage();
  for (const tab of [page, other]) tab.on('dialog', (dialog) => dialog.accept());
  await other.goto(`/edit/${slug}`);
  await page.getByLabel('Text', { exact: true }).fill('Words in the first tab.');
  await expect.poll(() => draftsOf(page, slug)).toHaveLength(1);
  await other.getByLabel('Text', { exact: true }).fill('Words in the second tab.');
  await expect.poll(() => draftsOf(page, slug)).toHaveLength(2);
  await page.getByLabel('Text', { exact: true }).fill('More words in the first tab.');
  await expect
    .poll(() => draftsOf(page, slug))
    .toEqual(['More words in the first tab.', 'Words in the second tab.']);
});

test('a draft from before the edit that waits is not taken for that edit', async ({
  page,
  context,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'waits');
  await signIn(page, 'newbie@anytown.example', `/edit/${slug}`);
  const other = await context.newPage();
  for (const tab of [page, other]) tab.on('dialog', (dialog) => dialog.accept());
  await other.goto(`/edit/${slug}`);
  await other.getByLabel('Text', { exact: true }).fill('The edit that waits.');
  await other.getByRole('button', { name: 'Publish' }).click();
  await expect(other.getByRole('heading', { name: /waiting for review/ })).toBeVisible();

  const text = page.getByLabel('Text', { exact: true });
  await text.fill('From the blank form.');
  await expect.poll(() => draftsOf(page, slug)).toEqual(['From the blank form.']);
  await page.reload();
  await expect(text).toHaveValue('The edit that waits.');
  await expect(page.getByText('This form opened with that edit')).toBeVisible();
  const offer = page.locator('.editor-draft');
  await expect(offer).toContainText('before you sent your edit that’s waiting for review');
  await offer.getByRole('button', { name: 'Restore my changes' }).click();
  await expect(text).toHaveValue('From the blank form.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(
    page.getByRole('heading', { name: 'You already sent another version' }),
  ).toBeVisible();
  await expect(page.locator('.diff ins', { hasText: 'The edit that waits.' })).toBeVisible();
  await expect(text).toHaveValue('From the blank form.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('heading', { name: /Thank you/ })).toBeVisible();
  expect(await draftsOf(page, slug)).toEqual([]);
});

test('the editor says when the browser cannot keep a draft', async ({ page }, testInfo) => {
  page.on('dialog', (dialog) => dialog.accept());
  const slug = uniqueSlug(testInfo, 'full');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  const text = page.getByLabel('Text', { exact: true });
  const notice = page.getByText('This browser can’t keep a copy of your changes.');
  await page.evaluate(() => {
    const { setItem } = Storage.prototype;
    Object.assign(globalThis, { makeRoom: () => (Storage.prototype.setItem = setItem) });
    Storage.prototype.setItem = () => {
      throw new DOMException('Full', 'QuotaExceededError');
    };
  });
  await text.fill('Too much.');
  await expect(notice).toBeVisible();
  await page.evaluate(() => (globalThis as unknown as { makeRoom: () => void }).makeRoom());
  await text.fill('Fits again.');
  await expect(notice).toBeHidden();
  expect(await draftsOf(page, slug)).toEqual(['Fits again.']);
});

test('a restored draft brings back the other place types', async ({ page }, testInfo) => {
  page.on('dialog', (dialog) => dialog.accept());
  const slug = uniqueSlug(testInfo, 'types');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  const second = page.getByLabel('Also listed as, choice 2');
  await page.getByLabel('Place type', { exact: true }).selectOption('Restaurant');
  await second.selectOption('Bar');
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), `gazetteer:draft:${slug}`))
    .toContain('"other_place_type_2":"bar"');
  await page.reload();
  await expect(second).toHaveValue('');
  await page.getByRole('button', { name: 'Restore my changes' }).click();
  await expect(second).toHaveValue('bar');

  // The published page holds the same types in other menus, so there is no draft to offer.
  await page.getByLabel('Text', { exact: true }).fill('Food and drinks.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.locator('.page-meta')).toContainText('Restaurant also Bar');
  await page.goto(`/edit/${slug}`);
  await expect(page.getByLabel('Also listed as, choice 1')).toHaveValue('bar');
  await expect(page.locator('.editor-draft')).toBeHidden();
});

test('a restored draft keeps a place type that the menu no longer offers', async ({
  page,
}, testInfo) => {
  page.on('dialog', (dialog) => dialog.accept());
  const slug = uniqueSlug(testInfo, 'gone');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  await page.evaluate(
    ([key, fields]) =>
      localStorage.setItem(
        key!,
        JSON.stringify({ base: 'new', savedAt: new Date().toISOString(), fields }),
      ),
    [
      `gazetteer:draft:${slug}`,
      { place_type: 'gone', other_place_type_1: 'gone-too', event_category_9: 'no-menu' },
    ] as const,
  );
  await page.reload();
  await page.getByRole('button', { name: 'Restore my changes' }).click();
  await expect(page.getByLabel('Place type', { exact: true })).toHaveValue('gone');
  await expect(page.getByLabel('Also listed as, choice 1')).toHaveValue('gone-too');
  // The form has no menu of this name, as on a site whose last event category retired.
  await expect(page.locator('select[name=event_category_9]')).toHaveValue('no-menu');
});

test('a restored draft keeps the values of the fields that its kind of page hides', async ({
  page,
}, testInfo) => {
  page.on('dialog', (dialog) => dialog.accept());
  const slug = uniqueSlug(testInfo, 'hidden');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  const kind = page.getByLabel('Kind of page');
  const street = page.getByLabel('Street address');
  await page.getByLabel('Place type', { exact: true }).selectOption('Park');
  await street.fill('14 Depot Street');
  const former = page.getByRole('checkbox', { name: 'This place has closed or is gone' });
  await former.check();
  await kind.selectOption('topic');
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), `gazetteer:draft:${slug}`))
    .toContain('"type":"topic"');
  await page.reload();
  await expect(kind).toHaveValue('place');
  await page.getByRole('button', { name: 'Restore my changes' }).click();
  await expect(kind).toHaveValue('topic');
  await expect(street).toBeHidden();
  await kind.selectOption('place');
  await expect(street).toHaveValue('14 Depot Street');
  await expect(former).toBeChecked();
  await expect(page.getByLabel('Place type', { exact: true })).toHaveValue('park');
});

test('a choice that the kind of page cannot have makes no draft, also without its menu', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'fourth');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  await page.getByLabel('Kind of page').selectOption('topic');
  await page.getByLabel('Text', { exact: true }).fill('A thought.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);

  // The form had more menus once, or the site had event categories.
  const key = `gazetteer:draft:${slug}`;
  await page.evaluate((name) => {
    const draft = JSON.parse(localStorage.getItem(name)!) as { fields: Record<string, string> };
    draft.fields.other_place_type_4 = 'bar';
    draft.fields.event_category_9 = 'festival';
    localStorage.setItem(name, JSON.stringify(draft));
  }, key);
  await page.goto(`/edit/${slug}`);
  await expect(page.getByRole('button', { name: 'Reset changes' })).toBeVisible();
  await expect(page.locator('.editor-draft')).toBeHidden();
  expect(await page.evaluate((name) => localStorage.getItem(name), key)).toBeNull();
});

test('a screen reader hears what another kind of page removes', async ({ page }, testInfo) => {
  page.on('dialog', (dialog) => dialog.accept());
  const name = uniqueSlug(testInfo, 'heard');
  await signIn(page, 'alum88@anytown.example', `/edit/luckys-diner?as=${name}`);
  const kind = page.getByLabel('Kind of page');
  const status = page.getByRole('status').filter({ hasText: 'removes them' });
  await expect(page.locator('.kind-status')).toHaveText('');
  await expect(status).toHaveCount(0);
  await kind.selectOption('topic');
  await expect(status).toHaveText(await page.locator('.kind-note').innerText());
  await expect(status).toHaveCount(1);
  await kind.selectOption('place');
  await expect(status).toHaveCount(0);
});

test('reset discards the changes after a confirmation', async ({ page }, testInfo) => {
  page.on('dialog', (dialog) => dialog.accept());
  const slug = uniqueSlug(testInfo, 'reset');
  await signIn(page, 'liars@anytown.example', `/edit/${slug}`);
  const text = page.getByLabel('Text', { exact: true });
  await text.fill('Throw this away.');
  await page.getByRole('button', { name: 'Reset changes' }).click();
  await expect(text).toHaveValue('');
  await expect(page.locator('.editor-draft')).toBeHidden();
});

for (const [who, email] of [
  ['a trusted editor', 'alum88@anytown.example'],
  ['a new account', 'newbie@anytown.example'],
] as const) {
  test(`after ${who} submits an edit with a summary, the editor offers no old draft`, async ({
    page,
  }, testInfo) => {
    const slug = uniqueSlug(testInfo, 'submitted');
    await signIn(page, email, `/edit/${slug}`);
    await page.getByLabel('Kind of page').selectOption('topic');
    await page.getByLabel('Text', { exact: true }).fill('A finished thought.  \n\n');
    await page.getByLabel('Describe your change').fill('First version');
    await page.getByRole('button', { name: 'Publish' }).click();
    // A trusted edit redirects to the page. A pending edit gets a message at the same URL.
    await expect(page.getByLabel('Text', { exact: true })).toBeHidden();

    await page.goto(`/edit/${slug}`);
    await expect(page.getByLabel('Text', { exact: true })).toBeVisible();
    await expect(page.locator('.editor-draft')).toBeHidden();
  });
}

test('a title from the address makes no draft, and never replaces one', async ({
  page,
}, testInfo) => {
  page.on('dialog', (dialog) => dialog.accept());
  const slug = uniqueSlug(testInfo, 'title');
  const path = `/edit/${slug}?title=The%20Blue%20Bench`;
  await signIn(page, 'alum88@anytown.example', path);
  const title = page.getByLabel('Title');
  const draft = () => page.evaluate((key) => localStorage.getItem(key), `gazetteer:draft:${slug}`);
  await expect(title).toHaveValue('The Blue Bench');
  // Leaving would store a draft of a form that changed.
  await page.goto('/recent');
  await page.goto(path);
  expect(await draft()).toBeNull();
  await expect(page.locator('.editor-draft')).toBeHidden();

  await title.fill('The Green Bench');
  await expect.poll(draft).toContain('The Green Bench');
  await page.goto(path);
  await expect(title).toHaveValue('The Blue Bench');
  await page.getByRole('button', { name: 'Restore my changes' }).click();
  await expect(title).toHaveValue('The Green Bench');

  await page.getByRole('button', { name: 'Reset changes' }).click();
  await expect(title).toHaveValue('The Blue Bench');
  await expect(page.locator('.editor-draft')).toBeHidden();
  expect(await draft()).toBeNull();
});

test('a restored draft brings back the ticked questions, also after a failure, and unticks none', async ({
  page,
}, testInfo) => {
  page.on('dialog', (dialog) => dialog.accept());
  const slug = uniqueSlug(testInfo, 'ticks');
  const draft = () => page.evaluate((key) => localStorage.getItem(key), `gazetteer:draft:${slug}`);
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  await page.getByLabel('Text', { exact: true }).fill('An old barn.');
  await page.getByRole('button', { name: 'Publish' }).click();
  for (const question of ['Who built it?', 'How old is it?', 'Who owns it?', 'Is it open?']) {
    await page.goto(`/account/questions/new?page=${slug}`);
    await page.getByLabel('Your question').fill(question);
    await page.getByLabel('Something is missing').check();
    await page.getByRole('button', { name: 'Ask this question' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your question');
  }

  await page.goto(`/edit/${slug}`);
  // Only the newest questions show at first.
  await page.getByText('One more question').click();
  await page.getByLabel('Who built it?').check();
  await page.getByLabel('Text', { exact: true }).fill('Ann built the barn.');
  await expect.poll(draft).toMatch(/"answers_[0-9a-f]{32}":"1"/);

  // The server could not read the questions, so its form has only a hidden field for the tick.
  const editor = await (await page.request.get(`/edit/${slug}`)).text();
  await page.route(`**/edit/${slug}`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const [ticked] = /answers_[0-9a-f]{32}/.exec(route.request().postData() ?? '') ?? [];
    const body = editor
      .replace(
        /<fieldset class="editor-questions">.*?<\/fieldset>/s,
        `<input type="hidden" name="${ticked}" value="1">`,
      )
      .replace(' data-draft=', ' data-unsaved data-draft=')
      .replace('An old barn.', 'Ann built the barn.');
    return route.fulfill({ status: 503, contentType: 'text/html', body });
  });
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.locator('input[type=hidden][name^=answers_]')).toHaveCount(1);
  await expect.poll(draft).toMatch(/"body":"Ann built the barn\."/);
  expect(await draft()).toMatch(/"answers_[0-9a-f]{32}":"1"/);
  await page.unroute(`**/edit/${slug}`);

  await page.goto(`/${slug}`);
  await page.getByRole('link', { name: 'How old is it?', exact: true }).click();
  await page.getByRole('link', { name: 'Answer by editing the page' }).click();
  await expect(page.getByLabel('How old is it?')).toBeChecked();
  await expect(page.getByLabel('Who built it?')).toBeHidden();
  await page.getByRole('button', { name: 'Restore my changes' }).click();
  await expect(page.getByLabel('Text', { exact: true })).toHaveValue('Ann built the barn.');
  await expect(page.getByLabel('Who built it?')).toBeVisible();
  await expect(page.getByLabel('Who built it?')).toBeChecked();
  await expect(page.getByLabel('How old is it?')).toBeChecked();
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('link', { name: 'Who owns it?', exact: true })).toBeVisible();
  await expect(page.getByText(/Who built it|How old is it/)).toHaveCount(0);
  await page.goto(`/edit/${slug}`);
  await expect(page.locator('.editor-draft')).toBeHidden();
});

test('a publish without a change that fails keeps the offered draft', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'unchanged');
  page.on('dialog', (dialog) => dialog.accept());
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  const text = page.getByLabel('Text', { exact: true });
  await text.fill('Important words.');
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), `gazetteer:draft:${slug}`))
    .toContain('Important');
  await page.reload();
  const restore = page.getByRole('button', { name: 'Restore my changes' });
  await expect(restore).toBeVisible();
  await page.getByLabel('Describe your change').fill('Nothing yet');
  await page.route(`**/edit/${slug}`, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 502, body: 'Bad gateway' })
      : route.continue(),
  );
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Bad gateway')).toBeVisible();
  await page.goto(`/edit/${slug}`);
  await restore.click();
  await expect(text).toHaveValue('Important words.');
});

test('a sign-out in another tab removes the draft for good', async ({ page }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'signout');
  page.on('dialog', (dialog) => dialog.accept());
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  const drafts = () =>
    page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('gazetteer:')));
  const text = page.getByLabel('Text', { exact: true });
  await text.fill('Private.');
  await expect.poll(drafts).toHaveLength(1);
  const other = await page.context().newPage();
  await other.goto('/account');
  await other.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByText('You signed out in another tab')).toBeVisible();
  await text.fill('Private, and more.');
  await page.waitForTimeout(1500);
  expect(await drafts()).toEqual([]);
});

test('the choices after someone else’s change keep one draft and the buttons in their place', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'choices');
  const text = (who: Page) => who.getByLabel('Text', { exact: true });
  await signIn(page, 'ferris@anytown.example', `/edit/${slug}`);
  await page.getByLabel('Kind of page').selectOption('topic');
  await text(page).fill('First.\n\nSecond.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  await page.goto(`/edit/${slug}`);

  const context = await browser.newContext({ javaScriptEnabled: false });
  const other = await context.newPage();
  await signIn(other, 'ron@anytown.example', `/edit/${slug}`);
  await text(other).fill('First.\n\nSecond by Ron.');
  await other.getByRole('button', { name: 'Publish' }).click();
  await expect(other).toHaveURL(`/${slug}`);
  await context.close();

  await text(page).fill('First.\n\nSecond by Ferris.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('You both changed the same part of the page.')).toBeVisible();
  const actions = page.locator('.form-actions', { hasText: 'Reset changes' });
  await expect(actions).toHaveCount(1);
  await expect(actions.getByRole('button', { name: 'Publish' })).toBeVisible();

  // A preview with every answer is the merged text. The draft becomes that text.
  await page.getByLabel('Keep both, one after the other').check();
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(text(page)).toHaveValue('First.\n\nSecond by Ron.\n\nSecond by Ferris.');
  await expect(page.locator('.editor-draft')).toBeHidden();
  await page.reload();
  await expect(page.locator('.editor-draft')).toBeHidden();
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  await page.goto(`/edit/${slug}`);
  await expect(page.locator('.editor-draft')).toBeHidden();
});
