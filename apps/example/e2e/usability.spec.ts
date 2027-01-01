import { SAVED_AT_ATTRIBUTE } from '@local-gazetteer/offline/shared';
import { THEMES } from '@local-gazetteer/theme-default';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import {
  SMALL_PHONE,
  expectAccessible,
  expectNoOverflow,
  expectTabOrder,
  expectUsable,
  nextFrame,
  expectWholeWords,
} from './checks.js';
import {
  PASSKEY_OFFER,
  addAuthenticator,
  addPasskey,
  chooseMarkdown,
  openSignInLink,
  openOnMap,
  requestSignInLink,
  png,
  signIn,
  textBox,
  uniqueSlug,
  useSignInLink,
  visualText,
} from './helpers.js';
import { SESSION_FILE, SITE_PAGES, openThemePage, useTheme } from './theme-pages.js';

// Accessibility, the keyboard, touch, small screens and large text. The first tests open every
// kind of page. The next ones open the states that a page has only after an action.

test.use({ storageState: SESSION_FILE });
// Some tests go through many states of a page, so the usual limit is too short.
test.describe.configure({ timeout: 300_000 });

test.beforeEach(({ page }) => {
  // The editor warns before it discards unsaved changes.
  page.on('dialog', (dialog) => dialog.accept());
});

// Each page has a test of its own, so more pages never make one test too long.
for (const name of Object.keys(SITE_PAGES)) {
  test(`${name}: usable, also with the Tab key`, async ({ page }) => {
    await openThemePage(page, name);
    await expectTabOrder(page, name);
    // Last, because it changes the page.
    await openThemePage(page, name);
    await expectUsable(page, name);
  });
}

test('the page that refuses a reader from elsewhere is usable', async ({ page, context }) => {
  // The site with limits by location, see worker.ts.
  const url = `http://limited.localhost:${process.env.E2E_PORT ?? 8788}`;
  await context.addCookies([{ name: 'local-location', value: 'CA-ON', url }]);
  expect((await page.goto(`${url}/luckys-diner`))?.status()).toBe(403);
  await expectUsable(page, 'refused');
  await expectTabOrder(page, 'refused');
});

/** What an author can write that is wider than a phone. */
const CELLS =
  'Year | Champion | Weight | Variety | Grower | Neighborhood | [Notes](https://elsewhere.example/)';
const WIDE_TEXT = `# A main heading

## Another one

### And below it

#### Even lower

##### Nearly the lowest

###### The lowest

See [[No Such Place]].[^1]

| ${CELLS} |
|${' --- |'.repeat(7)}
| ${CELLS} |

    ${CELLS} | ${CELLS}

[^1]: A footnote with [its source](https://elsewhere.example/).`;

/** Sends a form that the browser would stop, so the answer of the server shows. */
async function submit(page: Page, button: string) {
  await page.evaluate('for (const form of document.forms) form.noValidate = true');
  const answer = page.waitForEvent('load');
  await page.getByRole('button', { name: button, exact: true }).click();
  await answer;
}

/** A screen reader says the problem together with the field. */
async function expectProblemAt(field: Locator, problem: RegExp) {
  await expect.soft(field).toHaveAttribute('aria-invalid', 'true');
  await expect.soft(field).toHaveAccessibleDescription(problem);
}

test('the answers to the title of a new page are usable', async ({ page }) => {
  for (const [title, answer] of [
    ['?', page.getByRole('alert')],
    ['Pratts Grist Mill', page.getByRole('alert')],
    ['Mill', page.getByRole('heading', { name: 'Is it one of these?' })],
  ] as const) {
    await page.goto('/edit');
    await page.getByLabel('Title').fill(title);
    await submit(page, 'Continue');
    await expect(answer).toBeFocused();
    await expectUsable(page, `add a page, ${title}`);
  }
});

test('the editor is usable with a problem, a preview, a conflict and a draft', async ({ page }) => {
  await page.goto('/edit/pratts-grist-mill');
  await page.getByLabel('Latitude').fill('north');
  await page.getByLabel('Tags', { exact: true }).fill('not/a/tag');
  await submit(page, 'Publish');
  await expect(page.getByRole('alert')).toBeFocused();
  await expect(visualText(page)).toBeVisible();
  await expectProblemAt(page.getByLabel('Latitude'), /both “Latitude” and “Longitude”/);
  await expectProblemAt(page.getByLabel('Longitude'), /both “Latitude” and “Longitude”/);
  await expectProblemAt(page.getByLabel('Tags', { exact: true }), /“Tags” can have only/);
  await expect(page.getByLabel('Title')).not.toHaveAttribute('aria-invalid');
  await expectUsable(page, 'editor with problems');

  // The browser kept the text of the form that has a problem.
  await page.goto('/edit/pratts-grist-mill');
  await expect(page.getByRole('button', { name: 'Restore my changes' })).toBeVisible();
  await expect(visualText(page)).toBeVisible();
  await expectUsable(page, 'editor with a draft');

  // The text box takes a wide text as it is. The next test has one in the visual editor.
  await chooseMarkdown(page);
  await page.goto('/edit/luckys-diner');
  await textBox(page).fill(WIDE_TEXT);
  await submit(page, 'Preview');
  await expect(page.getByRole('heading', { name: 'Preview' })).toBeVisible();
  await expectUsable(page, 'editor with a preview');

  // Another kind of page hides the fields of a place, and a note says what goes.
  await page.goto('/edit/luckys-diner');
  await page.getByLabel('Kind of page').selectOption('topic');
  await expect(page.getByLabel('Street address')).toBeHidden();
  await expect(page.locator('.kind-note')).toBeVisible();
  // The buttons of the map come with it, and it starts when it is near the screen.
  await page.locator('[data-picker]').scrollIntoViewIfNeeded();
  await expect(page.locator('[data-picker][data-ready]')).toBeVisible({ timeout: 20_000 });
  await page.evaluate('window.scrollTo(0, 0)');
  await expectTabOrder(page, 'editor with another kind');
  await expectUsable(page, 'editor with another kind');

  await page.goto('/edit/luckys-diner');
  // An edit that started before the page changed.
  await page.evaluate(`document.querySelector('[name=base_revision_id]').value = 'older'`);
  await submit(page, 'Publish');
  await expect(page.getByRole('heading', { name: 'Someone else changed' })).toBeVisible();
  await expect(page.getByRole('alert')).toBeFocused();
  await expectUsable(page, 'editor with a conflict');

  // A form from before the page existed, so both wrote everything.
  const openChoices = async () => {
    await page.goto('/edit/luckys-diner');
    await page.evaluate(`document.querySelector('[name=base_revision_id]').value = ''`);
    await page.getByLabel('Title').fill('A diner');
    await textBox(page).fill(WIDE_TEXT);
    await submit(page, 'Publish');
    await expect(page.getByText('changed the same parts of the page')).toBeVisible();
    await expect(page.getByRole('alert')).toBeFocused();
  };
  await openChoices();
  await expectUsable(page, 'editor with a choice');
  await openChoices();
  for (const mine of await page.getByLabel('Use my version', { exact: true }).all())
    await mine.check();
  await submit(page, 'Use my choices');
  await expect(page.getByText('The text below has what you chose')).toBeVisible();
  await expect(page.getByRole('alert')).toBeFocused();
  await expectUsable(page, 'editor with the changes of two people');
});

test('the visual editor is usable with wide text, a selected link and a problem', async ({
  page,
}) => {
  /** Each state needs a fresh page, because the check leaves long words in it. */
  const openWith = async (text: string) => {
    await page.goto('/edit/luckys-diner');
    await page.getByRole('button', { name: 'Markdown', exact: true }).click();
    await textBox(page).fill(text);
    await page.getByRole('button', { name: 'Visual', exact: true }).click();
  };
  const visual = visualText(page);
  await openWith(WIDE_TEXT);
  await expect(visual).toBeVisible();
  await expectUsable(page, 'visual editor with wide text');

  await openWith(WIDE_TEXT);
  await visual.getByText('No Such Place').click();
  await expect(page.getByRole('button', { name: 'Change link' })).toBeVisible();
  await expectUsable(page, 'visual editor with a selected link');

  // A table without rows is something that it can't show.
  await openWith('| Year |\n| --- |\n');
  await expect(page.getByText(/can’t show something in this text/)).toBeVisible();
  await expectUsable(page, 'visual editor that stays in Markdown');
});

test('open lists of suggestions are usable', async ({ page }) => {
  const option = page.locator('.suggestions [role=option]').first();
  // Only the text box suggests links. The visual editor has a form for them.
  await chooseMarkdown(page);
  await page.goto('/recent');
  await page.getByRole('combobox', { name: 'Search this site' }).fill('mill');
  await expect(option).toBeVisible();
  await expect(page.getByRole('status').first()).toHaveText(/suggestion/);
  await page.keyboard.press('ArrowDown');
  await expectUsable(page, 'search suggestions');

  for (const [label, text] of [
    ['Tags', 'hist'],
    ['Search place types', 'coffee'],
    ['Text', '[[old t'],
  ] as const) {
    await page.goto('/edit/luckys-diner');
    await page.getByLabel(label, { exact: true }).fill(text);
    await expect(option).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: /suggestion|1 of/ })).toBeAttached();
    await expectUsable(page, `suggestions for ${label}`);
  }
});

test('the vocabulary forms are usable with a problem', async ({ page }) => {
  await page.goto('/admin/vocabulary/new/place-type');
  await page.getByLabel('Name', { exact: true }).fill('Park');
  await page.getByLabel('Address').fill('another-park');
  await submit(page, 'Add');
  await expectProblemAt(page.getByLabel('Name', { exact: true }), /already in use as a name/);
  await expectProblemAt(page.getByLabel('Group'), /Choose a group/);
  await expectUsable(page, 'new place type with problems');

  await page.goto('/admin/vocabulary/types/park');
  await submit(page, 'Stop using Park');
  await expectProblemAt(page.getByLabel('Replacement'), /Choose an option from/);
  await expectUsable(page, 'place type with a problem');

  await page.goto('/admin/vocabulary/defaults');
  await submit(page, 'Add');
  await expect(page.getByRole('alert')).toContainText('Choose at least one entry.');
  await expectUsable(page, 'standard list with a problem');
});

test('the form for a photo is usable with a problem', async ({ page }) => {
  await openThemePage(page, 'new photo');
  await page.getByLabel('Someone else made it').check();
  await page.getByLabel('Where is the original?').fill('maps');
  await page.evaluate('for (const form of document.forms) form.noValidate = true');
  await page.getByRole('button', { name: 'Upload photo' }).click();
  await expect(page.getByRole('alert')).toContainText('Choose a photo.');
  await expectProblemAt(page.getByLabel('Where is the original?'), /Enter the full web address/);
  await expectUsable(page, 'photo form with a problem');
});

test('the form for a correction of a photo is usable, with a problem too', async ({ page }) => {
  await openThemePage(page, 'photo to moderate');
  await page.getByRole('link', { name: 'Correct the details' }).click();
  await expectUsable(page, 'correction of a photo');
  // The check replaces the words on the page, so this starts again.
  await page.reload();
  // The photo can be one that its uploader took, if another test added it. Its form asks first.
  const other = page.getByLabel('Someone else made it');
  if (await other.count()) await other.check();
  await page.getByLabel('Where is the original?').fill('maps');
  await submit(page, 'Save these details');
  await expectProblemAt(page.getByLabel('Where is the original?'), /Enter the full web address/);
  await expectUsable(page, 'correction of a photo with a problem');
});

test('photos in the editor are usable: the form, its problems and the preview', async ({
  page,
}) => {
  const dialog = page.getByRole('dialog', { name: 'Add a photo' });
  const open = async () => {
    await page.goto('/edit/luckys-diner');
    await expect(visualText(page)).toBeVisible();
    await page.locator('[data-add-photo]').getByRole('button').click();
    await expect(dialog.getByLabel('What does the photo show?')).toBeFocused();
  };
  await open();
  await expectUsable(page, 'photo form in the editor');

  await open();
  await page.evaluate('for (const form of document.forms) form.noValidate = true');
  await dialog.getByRole('button', { name: 'Upload photo' }).click();
  await expect(dialog.getByRole('alert')).toBeFocused();
  await expectProblemAt(dialog.getByLabel('The photo', { exact: true }), /Choose a photo/);
  await expectUsable(page, 'photo form in the editor with a problem');

  await open();
  await dialog.getByLabel('What does the photo show?').fill('A green wall');
  await dialog.getByLabel('I took this photo').check();
  const photo = { name: 'wall.png', mimeType: 'image/png', buffer: png(400, 300) };
  await dialog.getByLabel('The photo', { exact: true }).setInputFiles(photo);
  await dialog.getByRole('button', { name: 'Upload photo' }).click();
  await expect(page.getByText('The photo is in your text now.')).toBeVisible();
  await page.getByRole('button', { name: 'Markdown', exact: true }).click();
  const text = textBox(page);
  await text.fill(`${await text.inputValue()}\n\n![x](/media/nothing)`);
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.locator('.editor-preview').getByRole('img')).toBeVisible();
  await expectUsable(page, 'preview with a photo');
});

test('the choice of the main photo is usable, with a problem too', async ({ page }) => {
  await page.goto('/edit/hartwell-feed-and-seed');
  await expect(page.getByRole('radio', { name: /^Three pale grain silos/ })).toBeChecked();
  await expect(visualText(page)).toBeVisible();
  await expectUsable(page, 'editor with a main photo');
  await page.goto('/edit/founders-park');
  const other = page.getByLabel('Another photo');
  await other.fill('the pond');
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(visualText(page)).toBeVisible();
  await expectProblemAt(other, /“Main photo” needs the line or web address/);
  await expectUsable(page, 'editor with a problem with the main photo');
});

test('the pages for deleting an own photo are usable', async ({ page }) => {
  await openThemePage(page, 'new photo');
  await page.getByLabel('What does the photo show?').fill('A green wall');
  await page.getByLabel('I took this photo').check();
  const photo = { name: 'wall.png', mimeType: 'image/png', buffer: png(400, 300) };
  await page.getByLabel('The photo', { exact: true }).setInputFiles(photo);
  await page.getByRole('button', { name: 'Upload photo' }).click();
  await expect(page.getByText('Everyone can see this photo')).toBeVisible();
  const own = page.url();
  await expectUsable(page, 'own photo');
  await page.goto(`${own}/delete`);
  await expectUsable(page, 'question before a deletion');
  await page.goto(`${own}/delete`);
  await page.getByRole('button', { name: 'Delete this photo' }).click();
  await expect(page.getByText('You deleted this photo.')).toBeVisible();
  await expectUsable(page, 'own photo that is deleted');
  await openThemePage(page, 'your photos');
  await expectUsable(page, 'list with a deleted photo');
});

test('a list of proposed tags is usable', async ({ page }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'proposed');
  await page.goto(`/edit/${slug}`);
  await page.getByLabel('Kind of page').selectOption('topic');
  await page.getByLabel('Tags', { exact: true }).fill(`${slug}-stories`);
  await visualText(page).fill('A story.');
  await submit(page, 'Publish');
  await expect(page).toHaveURL(`/${slug}`);
  await page.goto('/admin/vocabulary/tags');
  await expect(
    page.getByRole('link', { name: /^Use another tag instead of/ }).first(),
  ).toBeVisible();
  await expectUsable(page, 'proposed tags');
});

test('lists with a retired entry and with an edit to review are usable', async ({
  page,
}, testInfo) => {
  const retired = `${uniqueSlug(testInfo, 'gone')} museum`;
  const other = `${uniqueSlug(testInfo, 'still')} museum of the history of the river`;
  for (const name of [retired, other]) {
    await page.goto('/admin/vocabulary/new/place-type');
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('Group').selectOption('History and culture');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page).toHaveURL(/#types/);
  }
  await page.getByRole('link', { name: retired, exact: true }).click();
  await page.getByLabel('Replacement').selectOption(other);
  await page.getByRole('button', { name: `Stop using ${retired}` }).click();
  await expect(page.getByRole('main')).toContainText(`replaced by ${other}`);
  await expectUsable(page, 'vocabulary with a retired entry');

  await page.goto('/admin/review');
  // The edits of the seed, which no test approves. Photos have no text to compare.
  const item = page
    .locator('.review-item', { hasText: 'newbie_neighbor', has: page.locator('.diff') })
    .first();
  const path = await item.getByRole('heading').getByRole('link').getAttribute('href');
  await page.goto(`/edit${path}/history`);
  const history = page.locator('.history-list');
  await expect(history).toContainText('Waiting for review');
  await expectUsable(page, 'history with an edit to review');

  // The badge and the longest time share a row on some screens, and a theme can add an inset.
  for (const theme of THEMES) {
    await useTheme(page, theme);
    const styled = page.waitForResponse('**/assets/theme-*.css');
    await page.reload();
    await styled;
    await page.evaluate('document.fonts.ready.then(() => null)');
    await history.locator('time').evaluateAll((times) => {
      for (const time of times)
        time.innerHTML =
          '59 minutes ago <span class="time-exact">(September 24, 2026 at 12:30 PM)</span>';
    });
    for (const width of [321, 360, 390, 415, 417, 430, 480]) {
      await page.setViewportSize({ width, height: 800 });
      await expectWholeWords(page, `history in ${theme}, ${width} pixels`, '.history-list');
      await expectNoOverflow(page, `history in ${theme}, ${width} pixels`);
    }
  }
});

test('the admin pages for accounts are usable in every state', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'person');
  // As long as a name can be.
  const name = `Friend of the river museum ${slug.slice(-8)}`.padEnd(40, 'x');
  const theirs = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const email = `${slug}@anytown.example`;
  await signIn(await theirs.newPage(), email, `/account?for=${slug}`, name);
  await theirs.close();

  const find = async (query: string) => {
    await page.goto('/admin/accounts');
    await page.getByLabel('Find an account').fill(query);
    await page.getByRole('button', { name: 'Find', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Results' })).toBeVisible();
  };
  await find(email);
  const path = await page.getByRole('link', { name }).getAttribute('href');
  await expectUsable(page, 'account found');
  await find('Nobody has this name');
  await expectUsable(page, 'no account found');

  await page.goto(path ?? '');
  const reason = page.getByLabel('Reason');
  await submit(page, 'Change the role');
  await expect(page.getByRole('alert')).toBeFocused();
  await expectProblemAt(page.getByRole('radiogroup', { name: 'New role' }), /has that role/);
  await page.getByRole('link', { name: /has that role/ }).press('Enter');
  await expect(page.getByRole('radio', { checked: true })).toBeFocused();
  await expectProblemAt(reason.first(), /Give a reason/);
  await expect(reason.last()).not.toHaveAttribute('aria-invalid');
  await expectUsable(page, 'account with a problem in the role');

  await page.goto(path ?? '');
  await submit(page, 'Suspend the account');
  await expectProblemAt(reason.last(), /Give a reason/);
  await reason.last().fill('Spam');
  await submit(page, 'Suspend the account');
  await expect(page.locator('.notice')).toContainText('This account is suspended');
  await expectTabOrder(page, 'suspended account');
  await expectUsable(page, 'suspended account');
  await page.goto(`${path ?? ''}/remove`);
  await expectTabOrder(page, 'removal of an account');
  await expectUsable(page, 'removal of an account');

  for (const button of ['Change the role', 'Lift the suspension']) {
    await page.goto(path ?? '');
    const cookies = await page.context().cookies();
    await page.context().clearCookies();
    await submit(page, button);
    await expect(page.getByRole('heading', { name: 'Your change wasn’t saved' })).toBeVisible();
    await expectUsable(page, `signed out, ${button}`);
    await page.context().addCookies(cookies);
  }
});

test('the form that adds an account is usable in every state', async ({ page }, testInfo) => {
  const email = `${uniqueSlug(testInfo, 'far')}@anytown.example`;
  await page.goto('/admin/accounts/new');
  await expectTabOrder(page, 'new account');
  await submit(page, 'Add the account');
  await expect(page.getByRole('alert')).toBeFocused();
  await expectProblemAt(page.getByLabel('Email address'), /Enter a full email address/);
  await expectProblemAt(page.getByRole('radiogroup', { name: 'Role' }), /Choose a role/);
  await expectUsable(page, 'new account with problems');

  await page.goto('/admin/accounts/new');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Trusted editor').check();
  await submit(page, 'Add the account');
  await expect(page.locator('main')).toContainText(email);
  await expectUsable(page, 'accounts with someone who was added');
  // The address of the page led to the new entry, so Tab would start there.
  await page.goto('/admin/accounts');
  await expectTabOrder(page, 'accounts with someone who was added');

  await page.goto('/admin/accounts/new');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('New', { exact: true }).check();
  await submit(page, 'Add the account');
  await expect(page.getByRole('alert')).toContainText('already added this email address');
  await expect(page.getByRole('alert')).toBeFocused();
  await expectUsable(page, 'new account that was added before');
});

test('a protected page is usable for the one who protects it and for an editor', async ({
  page,
  browser,
}) => {
  const path = '/admin/protected/writing-for-the-gazetteer';
  await page.goto(path);
  await submit(page, 'Stop protecting this page');
  await expect(page.getByRole('alert')).toBeFocused();
  await expectProblemAt(page.getByLabel('Reason'), /Give a reason/);
  await expectUsable(page, 'protected page with a problem');
  await page.goto(path);
  await page.context().clearCookies();
  await submit(page, 'Stop protecting this page');
  await expect(page.getByRole('heading', { name: 'Your change wasn’t saved' })).toBeVisible();
  await expectUsable(page, 'signed out, protected page');

  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const editor = await context.newPage();
  await signIn(editor, 'millrat@anytown.example', '/edit/writing-for-the-gazetteer');
  await expect(editor.locator('.notice').first()).toContainText('needs approval');
  await expect(visualText(editor)).toBeVisible();
  await expectUsable(editor, 'editor of a protected page');
  await context.close();
});

test('the account page of someone new is usable, with an edit that waits', async ({
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'mine');
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  page.on('dialog', (dialog) => dialog.accept());
  // As long as a name can be, with no space to break at.
  await signIn(
    page,
    `${slug}@anytown.example`,
    `/account?for=${slug}`,
    slug.slice(-30).padEnd(40, 'x'),
  );
  await expectUsable(page, 'account with no edits');

  await page.goto(`/edit/${slug}`);
  await visualText(page).fill('A new page.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('heading', { name: /waiting for review/ })).toBeVisible();
  await page.goto('/account');
  await expect(page.locator('#edits .history-list')).toContainText('Waiting for review');
  await expectTabOrder(page, 'account with an edit that waits');
  await expectUsable(page, 'account with an edit that waits');
  await page.locator('#edits .history-list a').click();
  await expectUsable(page, 'edit of a page that is not published');

  await page.goto('/account/name');
  await page.getByLabel('Display name').fill('a\u200bb');
  await submit(page, 'Save');
  await expect(page.getByRole('alert')).toBeFocused();
  await expectProblemAt(page.getByLabel('Display name'), /invisible characters/);
  await expectUsable(page, 'name with a problem');
  await context.close();
});

test.describe('signed out', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('signing in is usable, with and without a problem', async ({ page }, testInfo) => {
    await page.goto('/login');
    await expectTabOrder(page, 'sign-in');
    await expectUsable(page, 'sign-in');

    await page.goto('/login');
    await page.getByLabel('Email address').fill('nobody');
    await submit(page, 'Send me a sign-in link');
    await expectProblemAt(page.getByLabel('Email address'), /full email address/);
    await expectUsable(page, 'sign-in with a problem');

    const email = `${uniqueSlug(testInfo, 'usable')}@anytown.example`;
    await requestSignInLink(page, email, '/account');
    await expectUsable(page, 'sign-in link sent');
    await openSignInLink(page, email, '/account');
    await submit(page, 'Create account');
    await expectProblemAt(page.getByLabel('Display name'), /2 to 40 characters/);
    await expectUsable(page, 'new account with a problem');
  });
});

test.describe('passkeys', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('are usable in the offer after a sign-in', async ({ page }, testInfo) => {
    const slug = uniqueSlug(testInfo, 'offer');
    await useSignInLink(page, `${slug}@anytown.example`, `/account?for=${slug}`, slug.slice(-30));
    await expect(page).toHaveURL(new RegExp(PASSKEY_OFFER));
    const offer = page.url();
    await expectTabOrder(page, 'offer of a passkey');
    await expectUsable(page, 'offer of a passkey');

    await page.goto(offer);
    await (await addAuthenticator(page)).agree(false);
    await page.getByRole('button', { name: 'Add a passkey' }).click();
    await expect(page.getByRole('alert')).toContainText('No passkey was added');
    await expectUsable(page, 'offer of a passkey with a message');

    await page.goto(offer);
    // A form from before another sign-in in this browser.
    await page.evaluate(
      "for (const field of document.querySelectorAll('main [name=csrf]')) field.value = 'old'",
    );
    await submit(page, 'No thanks');
    await expect(page.getByRole('alert')).toBeFocused();
    await expect(page.getByRole('alert')).toContainText('Your session changed');
    await expectUsable(page, 'offer of a passkey with a problem');
  });

  test('are usable to add, manage and sign in with', async ({ page, browser }, testInfo) => {
    const slug = uniqueSlug(testInfo, 'keys');
    const email = `${slug}@anytown.example`;
    // `expectUsable` closes a session of the developer tools, and the virtual device goes with it.
    const declining = async () => (await addAuthenticator(page)).agree(false);
    await signIn(page, email, `/account?for=${slug}`, slug.slice(-30));
    const elsewhere = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    await signIn(await elsewhere.newPage(), email, `/account?for=${slug}-elsewhere`);
    await elsewhere.close();

    await page.goto('/account');
    await declining();
    await page.getByRole('button', { name: 'Add a passkey' }).click();
    await expect(page.getByRole('alert')).toContainText('No passkey was added');
    await expectUsable(page, 'account with a message about a passkey');

    await addAuthenticator(page);
    // As long as a name can be.
    const name = 'Laptop at the river museum '.padEnd(40, 'x');
    await addPasskey(page, name);
    // Without the fragment, which would start the Tab key at the new passkey.
    await page.goto('/account');
    await expectTabOrder(page, 'account with a passkey');
    await expectUsable(page, 'account with a passkey');

    await page.goto('/account');
    await page.getByRole('link', { name }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
    const path = page.url();
    await expectTabOrder(page, 'passkey');
    await page.getByLabel('Name').fill('a\u200bb');
    await submit(page, 'Rename');
    await expectProblemAt(page.getByLabel('Name'), /invisible characters/);
    await expectUsable(page, 'passkey with a problem');

    await page.goto(path);
    await page.context().clearCookies();
    await submit(page, 'Remove this passkey');
    await expect(page.getByRole('heading', { name: 'You’re signed out' })).toBeVisible();
    await expectUsable(page, 'signed out, passkey');
    await page.goto(path);
    await expect(page).toHaveURL(/\/login\?next=/);
    await declining();
    await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
    await expect(page.getByRole('alert')).toContainText('No passkey was used');
    await expectUsable(page, 'sign-in with a message about a passkey');
  });
});

test('the skip link is the first stop, and leads to the content', async ({ page }) => {
  await page.goto('/luckys-diner');
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Enter');
  const main = page.getByRole('main');
  await expect(main).toBeFocused();
  // It is as wide as the screen, so a ring around it would be outside.
  await expect(main).toHaveCSS('outline-offset', '-3px');
  await page.keyboard.press('Tab');
  await expect(main.getByRole('link').first()).toBeFocused();
});

test('the Tab key closes a list of suggestions and goes on', async ({ page }) => {
  // So low that the list has to scroll.
  await page.setViewportSize({ width: 390, height: 420 });
  await page.goto('/recent');
  const list = page.locator('.site-search').getByRole('listbox');
  const box = page.getByRole('combobox', { name: 'Search this site' });
  await box.fill('mill');
  await expect(list).toBeVisible();
  await box.press('ArrowUp');
  await expect(list.getByRole('option', { selected: true })).toHaveText('Search for “mill”');
  // A list scrolls by whole pixels, so a part of one can be missing.
  await expect(list.getByRole('option', { selected: true })).toBeInViewport({ ratio: 0.98 });
  await box.press('Tab');
  await expect(list).toBeHidden();
  await expect(page.getByRole('button', { name: 'Search' })).toBeFocused();

  await page.goto('/edit/luckys-diner');
  const tags = page.getByLabel('Tags', { exact: true });
  await tags.fill('hist');
  await expect(page.getByRole('listbox', { name: 'Tags in use' })).toBeVisible();
  await tags.press('Tab');
  await expect(page.getByRole('listbox', { name: 'Tags in use' })).toBeHidden();
  await expect(page.getByLabel('Summary')).toBeFocused();
});

test('the buttons for a draft say what they did, and Tab goes on to the form', async ({ page }) => {
  const text = visualText(page);
  // Each on a page of its own, because the first one leaves a draft.
  for (const [slug, button, answer] of [
    ['courthouse-square', 'Restore my changes', /^Your changes are back in the form/],
    ['luckys-diner', 'Discard changes', /^Your unsaved changes are gone/],
  ] as const) {
    await page.goto(`/edit/${slug}`);
    await text.fill(`Before “${button}”.`);
    await expect
      .poll(() => page.evaluate(`localStorage.getItem('gazetteer:draft:${slug}') ?? ''`))
      .toContain(button);
    await page.reload();
    await page.getByRole('button', { name: button }).press('Enter');
    const banner = page.locator('.editor-draft');
    await expect(banner).toHaveText(answer);
    await expect(banner).toBeFocused();
    // The focus reads the answer already.
    await expect(banner).not.toHaveAttribute('role');
    // The form starts with the link to the writing guide.
    await page.keyboard.press('Tab');
    await expect(
      page.getByRole('link', { name: /^Writing for the Gazetteer \(opens in a new tab\)$/ }),
    ).toBeFocused();
    // Then come the buttons above the text.
    for (const name of ['Visual', 'Markdown', 'Heading']) {
      await page.keyboard.press('Tab');
      await expect(page.getByRole('button', { name, exact: true })).toBeFocused();
    }
    await page.keyboard.press('Tab');
    await expect(text).toBeFocused();
    await expect(banner).toHaveRole('status');
    await expect(banner).not.toHaveAttribute('tabindex');
    // The answer is no longer true for the next change.
    await expect(banner).toBeVisible();
    await page.keyboard.type('More.');
    await expect(banner).toBeHidden();
  }
});

test('the bar about a missing connection never covers the focus', async ({ page }) => {
  // What the service worker does to a page that it kept. It does not run here.
  await page.route('/types', async (route) => {
    const answer = await route.fetch();
    const html = (await answer.text()).replace(
      '<html ',
      `<html ${SAVED_AT_ATTRIBUTE}="2026-01-01T00:00:00Z" `,
    );
    await route.fulfill({ response: answer, body: html });
  });
  await page.setViewportSize(SMALL_PHONE);
  await page.goto('/types');
  const bar = page.locator('.offline-bar');
  await expect(bar).toBeInViewport();
  await page.keyboard.press('Tab');
  while ((await bar.locator(':focus').count()) === 0) {
    await expect
      .poll(async () => {
        const focus = (await page.locator(':focus').boundingBox())!;
        return focus.y + focus.height - (await bar.boundingBox())!.y;
      })
      .toBeLessThanOrEqual(0);
    await page.keyboard.press('Tab');
  }
  await expectUsable(page, 'kept page');
});

test('a wide table and wide code scroll with the keyboard, and the page does not', async ({
  page,
}) => {
  await page.setViewportSize(SMALL_PHONE);
  await chooseMarkdown(page);
  await page.goto('/edit/luckys-diner');
  await textBox(page).fill(WIDE_TEXT);
  await submit(page, 'Preview');
  for (const name of ['Table', 'Code']) {
    const box = page.getByRole('group', { name });
    await box.focus();
    await box.press('ArrowRight');
    await expect.poll(() => box.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
  }
  expect(await page.evaluate('window.scrollX')).toBe(0);
});

test('only a table that scrolls is a stop of the Tab key', async ({ page }) => {
  await page.goto('/great-anytown-pumpkin-weigh-off');
  const table = page.locator('.table-scroll').first();
  await expect(table).not.toHaveAttribute('tabindex');

  await page.setViewportSize(SMALL_PHONE);
  await expect(table).toHaveAttribute('tabindex', '0');
  await table.focus();

  // Wide again: the focus stays where it is, and the stop goes when it leaves.
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect.poll(() => table.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  await nextFrame(page);
  await expect(table).toBeFocused();
  await expect(table).toHaveAttribute('tabindex', '0');
  await table.blur();
  await expect(table).not.toHaveAttribute('tabindex');
});

test('forced colors keep the focus ring and the mark of the current page', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto('/recent');
  // Every other line has the color of the page, which hides it.
  const lines = await page.evaluate(`[...document.querySelectorAll('.site-header nav a')]
    .flatMap((link) => ['Top', 'Bottom']
      .filter((edge) => getComputedStyle(link)['border' + edge + 'Color'] !== getComputedStyle(document.body).backgroundColor)
      .map((edge) => link.textContent + ', ' + edge))`);
  expect(lines).toEqual(['Recent, Bottom']);
  await expectTabOrder(page, 'recent changes, forced colors');
});

test('a diff marks each changed line with a sign that is read as a word', async ({ page }) => {
  await page.goto('/edit/founders-park/history');
  await page.locator('.history-list a').first().click();
  const sign = (kind: string) =>
    page.evaluate(`getComputedStyle(document.querySelector('.diff-${kind}'), '::before').content`);
  await expect(page.locator('.diff-added ins').first()).toBeVisible();
  expect(await sign('added')).toBe('"+" / "Added"');
  await expect(page.locator('.diff-removed del').first()).toBeVisible();
  expect(await sign('removed')).toBe('"−" / "Removed"');
});

test('only a map that moves says how to move it', async ({ page }) => {
  for (const [path, name] of [
    ['/', /arrow keys/],
    ['/courthouse-square', /^Map$/],
  ] as const) {
    await page.goto(path);
    await page.locator('[data-map]').scrollIntoViewIfNeeded();
    await expect(page.locator('[data-map] canvas')).toHaveAccessibleName(name, { timeout: 20_000 });
  }
});

/** Puts one finger on an element, `from` its top as a share of its height, and moves it. */
async function drag(element: Locator, right: number, down: number, from = 0.5) {
  const page = element.page();
  const box = (await element.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height * from];
  const session = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', part?: number) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: part === undefined ? [] : [{ x: x + right * part, y: y + down * part }],
    });
  await touch('touchStart', 0);
  for (const part of [0.25, 0.5, 0.75, 1]) await touch('touchMove', part);
  await touch('touchEnd');
  await session.detach();
}

test.describe('with a finger', () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });

  test('the map scrolls with the page and opens a place', async ({ page }) => {
    await page.goto('/');
    await page.locator('[data-map]').scrollIntoViewIfNeeded();
    await expect(page.locator('[data-map][data-ready]')).toBeVisible({ timeout: 20_000 });
    const map = page.locator('.map-canvas');
    const before = Number(await page.evaluate('window.scrollY'));
    await page.evaluate(`document.addEventListener('scrollend', () => {
      if (window.scrollY > ${before}) window.pageRests = true;
    })`);
    // Not where the place is: soon after a short swipe, a tap there counts as a double tap.
    await drag(map, 0, -100, 0.75);
    await expect.poll(() => page.evaluate('window.scrollY')).toBeGreaterThan(before);
    // The page glides on for a while, and a tap would only stop it.
    await expect.poll(() => page.evaluate('window.pageRests')).toBe(true);

    // The map did not move under the finger, so the first tap finds the group of this place.
    await openOnMap(page, -100.0007, 40.0001, 'tap');
    const card = page.getByRole('group', { name: 'Places here' });
    await expect(card.getByRole('link', { name: 'Courthouse Square' })).toBeInViewport();
    // The swipe showed the message about two fingers. While it fades, its contrast is low.
    const message = page.locator('.maplibregl-cooperative-gesture-screen');
    await expect(message).not.toHaveClass(/maplibregl-show/);
    await expect(message).toHaveCSS('opacity', '0');
    await expectAccessible(page, 'home with a card');
    await expectNoOverflow(page, 'home with a card');
    await card.getByRole('button', { name: 'Close' }).tap();
    await expect(card).toBeHidden();
  });

  test('a tap sets the marker in the editor, and a finger moves it', async ({ page }) => {
    await page.goto('/edit/no-such-page');
    await page.locator('.map-picker').scrollIntoViewIfNeeded();
    await expect(page.locator('[data-picker][data-ready]')).toBeVisible({ timeout: 20_000 });
    const longitude = page.getByLabel('Longitude');
    await expect(longitude).toHaveValue('');
    await page.locator('.map-canvas').tap();
    await expect(longitude).toHaveValue(/^-?\d/);
    const before = await longitude.inputValue();
    await expectAccessible(page, 'editor with a marker');

    const scrolled = await page.evaluate('window.scrollY');
    await drag(page.locator('.map-pin'), 60, -60);
    await expect(longitude).not.toHaveValue(before);
    expect(Number(await longitude.inputValue())).toBeGreaterThan(Number(before));
    expect(await page.evaluate('window.scrollY')).toBe(scrolled);
  });
});
