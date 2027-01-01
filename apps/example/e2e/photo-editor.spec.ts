import type { Page, Route } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { chooseMarkdown, png, signIn, textBox as text, uniqueSlug } from './helpers.js';

// "Add a photo" inside the editor, with its script (decision 0025). photos.spec.ts has the way
// without it, and visual-editor.spec.ts the place of a photo in the visual editor. Here the text is
// in the text box, which shows what the photo changed in it.

test.beforeEach(({ page }) => chooseMarkdown(page));

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Add a photo' });
const add = (page: Page) => page.getByRole('button', { name: 'Add a photo' });
const send = (page: Page) => dialog(page).getByRole('button', { name: 'Upload photo' }).click();

async function fill(page: Page, description: string, buffer = png(1200, 800)) {
  await dialog(page).getByLabel('What does the photo show?').fill(description);
  await dialog(page).getByLabel('I took this photo').check();
  await dialog(page)
    .getByLabel('The photo', { exact: true })
    .setInputFiles({ name: 'wall.png', mimeType: 'image/png', buffer });
}

/** Puts the caret right after these words in the text. */
const caretAfter = (page: Page, words: string) =>
  text(page).evaluate((element, after) => {
    const field = element as unknown as {
      value: string;
      focus: () => void;
      setSelectionRange: (start: number, end: number) => void;
    };
    const at = field.value.indexOf(after) + after.length;
    field.focus();
    field.setSelectionRange(at, at);
  }, words);

const LINE = /!\[A green wall\]\(\/media\/[0-9a-f]{32}\)/;

test('a photo goes into the text at the cursor, and then onto the page', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'photo');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  await text(page).fill('First.\n\nSecond.');
  await caretAfter(page, 'First.');
  await add(page).click();
  await expect(dialog(page).getByLabel('What does the photo show?')).toBeFocused();
  await fill(page, 'A green wall');
  await send(page);
  await expect(dialog(page)).toBeHidden();
  await expect(text(page)).toBeFocused();
  await expect(text(page)).toHaveValue(new RegExp(`^First\\.\n\n${LINE.source}\n\nSecond\\.$`));
  await expect(page.getByText('The photo is in your text now.')).toBeVisible();
  // The browser can undo it, like something that the author typed.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(text(page)).toHaveValue('First.\n\nSecond.');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(text(page)).toHaveValue(LINE);

  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  const photo = page.getByRole('img', { name: 'A green wall' });
  await photo.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      photo.evaluate((image) => (image as unknown as { naturalWidth: number }).naturalWidth),
    )
    .toBeGreaterThan(0);
  await page.getByRole('link', { name: /^Photo by / }).click();
  await expect(page.getByRole('heading', { name: 'Pages with this photo' })).toBeVisible();
  await expect(page.locator(`main a[href="/${slug}"]`)).toBeVisible();
});

test('the form in the editor keeps everything after a problem, and after it was closed', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'problem');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  await text(page).fill('Words.');
  await add(page).click();
  await fill(page, 'A green wall', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
  await dialog(page).getByLabel('Someone else made it').check();
  await dialog(page).getByLabel('Maker’s name').fill('Quill & Crane');
  await dialog(page).getByLabel('License or permission').fill('Public domain');
  const original = dialog(page).getByLabel('Where is the original?');
  await original.fill('maps.example.org/4');
  await send(page);
  const alert = dialog(page).getByRole('alert');
  await expect(alert).toContainText('Enter the full web address of the original');
  await expect(original).toHaveValue('maps.example.org/4');
  // The server looks at the file only after the text is right.
  await original.fill('https://maps.example.org/4');
  await send(page);
  await expect(alert).toContainText('This site can’t use that file');
  await expect(alert).toBeFocused();
  await expect(original).toHaveValue('https://maps.example.org/4');
  await expect(dialog(page).getByLabel('What does the photo show?')).toHaveValue('A green wall');
  await expect(dialog(page).getByText('Choose the photo again')).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(text(page)).toHaveValue('Words.');
  await add(page).click();
  await expect(dialog(page).getByLabel('What does the photo show?')).toHaveValue('A green wall');
  // An own photo has no original somewhere else, so a wrong address doesn't matter anymore.
  await original.fill('maps');
  await fill(page, 'A green wall');
  await expect(original).toBeHidden();
  await send(page);
  await expect(text(page)).toHaveValue(new RegExp(`^Words\\.\n\n${LINE.source}$`));

  await add(page).click();
  await fill(page, 'A map');
  await dialog(page).getByLabel('Someone else made it').check();
  await dialog(page).getByLabel('Maker’s name').fill('Quill & Crane');
  await dialog(page).getByLabel('License or permission').fill('Public domain');
  await original.fill('https://maps.example.org/4');
  await send(page);
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  await page.getByRole('link', { name: 'By Quill & Crane' }).click();
  await expect(
    page.getByRole('link', { name: 'View the original on maps.example.org' }),
  ).toBeVisible();
});

test('nothing is lost without a connection or a session', async ({ page, context }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'offline');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  await text(page).fill('Words.');
  await context.setOffline(true);
  await add(page).click();
  await expect(page.getByText('The photo form didn’t load.')).toBeVisible();
  await context.setOffline(false);

  await add(page).click();
  await fill(page, 'A green wall');
  await context.setOffline(true);
  await send(page);
  await expect(dialog(page).getByRole('alert')).toContainText('your photo might not be saved');
  await expect(dialog(page).getByLabel('What does the photo show?')).toHaveValue('A green wall');
  await expect(dialog(page).getByRole('alert')).toBeFocused();
  // It opens again at the warning.
  await page.keyboard.press('Escape');
  await add(page).click();
  await expect(dialog(page).getByRole('alert')).toBeFocused();
  await context.setOffline(false);

  const cookies = await context.cookies();
  await context.clearCookies();
  await send(page);
  await expect(dialog(page).getByRole('alert')).toContainText('You’re signed out');
  await expect(dialog(page).getByLabel('What does the photo show?')).toHaveValue('A green wall');
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await expect(text(page)).toHaveValue('Words.');

  // Signed in again. The first press only refreshes the form, and the file is still there.
  await context.addCookies(cookies);
  await add(page).click();
  await send(page);
  await expect(dialog(page).getByRole('alert')).toContainText('Your session changed');
  await send(page);
  await expect(text(page)).toHaveValue(new RegExp(`^Words\\.\n\n${LINE.source}$`));
});

test('a lost connection takes the place of the problem before it', async ({
  page,
  context,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'both');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  await add(page).click();
  await fill(page, 'A green wall', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
  await send(page);
  await expect(dialog(page).getByRole('alert')).toContainText('This site can’t use that file');
  await fill(page, 'A green wall');
  await context.setOffline(true);
  await send(page);
  const alert = dialog(page).getByRole('alert');
  await expect(alert).toHaveCount(1);
  await expect(alert).toContainText('your photo might not be saved');
  await expect(alert).toBeFocused();
  const file = dialog(page).getByLabel('The photo', { exact: true });
  await expect(file).not.toHaveAttribute('aria-invalid');
  await context.setOffline(false);
  await send(page);
  await expect(text(page)).toHaveValue(LINE);
});

/** Holds every upload. The function that this returns waits for the next one and gives it out. */
async function holdUploads(page: Page): Promise<() => Promise<Route>> {
  const held: Route[] = [];
  await page.route('**/account/photos/new', async (route) => {
    if (route.request().method() === 'POST') held.push(route);
    else await route.continue();
  });
  return async () => {
    await expect.poll(() => held.length).toBeGreaterThan(0);
    return held.shift() as Route;
  };
}

test('the dialog says what went wrong after it was closed', async ({ page }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'lost');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  const next = await holdUploads(page);
  await add(page).click();
  await fill(page, 'A green wall');
  await send(page);
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await (await next()).abort();
  const outside = page.getByText('Your photo isn’t in your text yet.');
  await expect(outside).toBeVisible();
  await add(page).click();
  await expect(dialog(page).getByRole('alert')).toBeFocused();
  await expect(outside).toHaveCount(0);
});

test('a photo that arrives after the form was closed waits for a button', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'later');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  const next = await holdUploads(page);
  await add(page).click();
  await fill(page, 'A green wall');
  await send(page);
  await expect(dialog(page).getByText('Uploading your photo.')).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await text(page).fill('I write on.');
  await (await next()).continue();
  const put = page.getByRole('button', { name: 'Add photo to text' });
  await expect(put).toBeVisible();
  await expect(text(page)).toHaveValue('I write on.');
  await put.click();
  await expect(text(page)).toHaveValue(new RegExp(`^I write on\\.\n\n${LINE.source}$`));
  await expect(put).toHaveCount(0);

  // Two more wait, and the form can open without taking them away.
  for (const [count, description] of ['A red wall', 'A blue wall'].entries()) {
    await add(page).click();
    await fill(page, description);
    await send(page);
    await dialog(page).getByRole('button', { name: 'Close' }).click();
    await (await next()).continue();
    await expect(put).toHaveCount(count + 1);
  }
  await add(page).click();
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await expect(put).toHaveCount(2);
  await expect(put.last()).toHaveAccessibleDescription('Your photo “A blue wall” is saved.');
  await put.last().click();
  await expect(text(page)).toHaveValue(/!\[A blue wall\]\(\/media\/[0-9a-f]{32}\)$/);
  await expect(put).toHaveAccessibleDescription('Your photo “A red wall” is saved.');
});

const mainDialog = (page: Page) => page.getByRole('dialog', { name: 'Add a main photo' });
const option = (page: Page, name: string) => page.getByRole('radio', { name });

/** Fills in the form, wherever it goes. */
async function fillMain(page: Page, description: string) {
  await page.getByRole('button', { name: 'Add a main photo' }).click();
  await mainDialog(page).getByLabel('What does the photo show?').fill(description);
  await mainDialog(page).getByLabel('I took this photo').check();
  await mainDialog(page)
    .getByLabel('The photo', { exact: true })
    .setInputFiles({ name: 'wall.png', mimeType: 'image/png', buffer: png(800, 1200) });
}

test('a new main photo goes to the top of the page, and the text stays', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'main');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  await text(page).fill('Words.');
  await expect(option(page, 'No main photo')).toBeChecked();
  await fillMain(page, 'A green wall');
  await mainDialog(page).getByRole('button', { name: 'Upload photo' }).click();
  await expect(page.getByText('This is the main photo now.')).toBeVisible();
  await expect(option(page, 'A green wall')).toBeChecked();
  await expect(text(page)).toHaveValue('Words.');

  // The draft has it too, and the published page has no such choice.
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), `gazetteer:draft:${slug}`))
    .toContain('"main_photo":"/media/');
  page.on('dialog', (question) => question.accept());
  await page.reload();
  await page.getByRole('button', { name: 'Restore my changes' }).click();
  // The server doesn't know what the draft has, so the script adds the option again.
  await expect(option(page, 'The photo at /media/')).toBeChecked();
  await expect(page.getByLabel('Another photo')).toHaveValue('');

  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  await expect(
    page.locator('.main-photo').getByRole('img', { name: 'A green wall' }),
  ).toBeVisible();

  // The draft means the same page as the published one, so there is nothing to offer.
  await page.goto(`/edit/${slug}`);
  await expect(option(page, 'A green wall')).toBeChecked();
  await expect(page.getByRole('button', { name: 'Restore my changes' })).toHaveCount(0);
});

test('a photo in the text can become the main photo, and shows once', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'both');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  await text(page).fill('Words.');
  await page.getByLabel('Another photo').fill('the mill');
  await add(page).click();
  await fill(page, 'A green wall');
  await send(page);
  await expect(option(page, 'A green wall')).not.toBeChecked();
  await option(page, 'A green wall').check();
  // The field would win over the choice.
  await expect(page.getByLabel('Another photo')).toHaveValue('');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  await expect(page.getByRole('img', { name: 'A green wall' })).toHaveCount(1);
  await expect(page.locator('.main-photo')).toBeVisible();
});

test('a main photo that arrives after the form was closed waits for a button', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'main-later');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  const next = await holdUploads(page);
  await fillMain(page, 'A green wall');
  await mainDialog(page).getByRole('button', { name: 'Upload photo' }).click();
  await mainDialog(page).getByRole('button', { name: 'Close' }).click();
  await (await next()).continue();
  const use = page.getByRole('button', { name: 'Use as main photo' });
  await expect(use).toHaveAccessibleDescription('Your photo “A green wall” is saved.');
  await expect(option(page, 'No main photo')).toBeChecked();
  await use.click();
  await expect(option(page, 'A green wall')).toBeChecked();
  await expect(use).toHaveCount(0);
});

test('a press on a main photo empties the field below, also if it was chosen already', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'press');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  const other = page.getByLabel('Another photo');
  const none = option(page, 'No main photo');
  const draft = () =>
    page.evaluate((key) => localStorage.getItem(key) ?? '', `gazetteer:draft:${slug}`);
  await text(page).fill('Words.');
  await other.fill('the mill');
  await expect.poll(draft).toContain('the mill');
  await none.click();
  await expect(other).toHaveValue('');
  await expect.poll(draft).not.toContain('the mill');
  await other.fill('the mill');
  await none.focus();
  await page.keyboard.press('Space');
  await expect(other).toHaveValue('');

  // After a problem too. The arrow keys choose, and what they choose counts.
  await fillMain(page, 'A green wall');
  await mainDialog(page).getByRole('button', { name: 'Upload photo' }).click();
  await expect(option(page, 'A green wall')).toBeChecked();
  await other.fill('the mill');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('alert')).toContainText('“Main photo” needs the line');
  await expect(option(page, 'A green wall')).toBeChecked();
  await expect(other).toHaveValue('the mill');
  await option(page, 'A green wall').focus();
  await page.keyboard.press('ArrowUp');
  await expect(none).toBeChecked();
  await expect(other).toHaveValue('');
  await other.fill('the mill');
  await option(page, 'A green wall').click();
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  await expect(page.locator('.main-photo')).toBeVisible();
});

test('a draft with another main photo does not leave the published one chosen', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'draft');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  await text(page).fill('Words.');
  await fillMain(page, 'A green wall');
  await mainDialog(page).getByRole('button', { name: 'Upload photo' }).click();
  await expect(option(page, 'A green wall')).toBeChecked();
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);

  await page.goto(`/edit/${slug}`);
  await fillMain(page, 'A red wall');
  await mainDialog(page).getByRole('button', { name: 'Upload photo' }).click();
  await expect(option(page, 'A red wall')).toBeChecked();
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), `gazetteer:draft:${slug}`))
    .toContain('"main_photo":"/media/');
  page.on('dialog', (question) => question.accept());
  await page.reload();
  await expect(option(page, 'A green wall')).toBeChecked();
  await page.getByRole('button', { name: 'Restore my changes' }).click();
  await expect(option(page, 'A green wall')).not.toBeChecked();
  await expect(option(page, 'The photo at /media/')).toBeChecked();
  await option(page, 'A green wall').check();
  await text(page).fill('Other words.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  await expect(page.locator('.main-photo img')).toHaveAttribute('alt', 'A green wall');
});

test('a photo goes where it was sent from, whichever button is pressed next', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'turn');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  await text(page).fill('Words.');
  const next = await holdUploads(page);
  await fillMain(page, 'A green wall');
  await mainDialog(page).getByRole('button', { name: 'Upload photo' }).click();
  await mainDialog(page).getByRole('button', { name: 'Close' }).click();
  // The dialog shows the photo that is on its way, with the title of its own button.
  await add(page).click();
  await expect(mainDialog(page).getByText('Uploading your photo.')).toBeVisible();
  await (await next()).continue();
  await expect(option(page, 'A green wall')).toBeChecked();
  await expect(text(page)).toHaveValue('Words.');

  // The other way round, with the dialog closed.
  await add(page).click();
  await fill(page, 'A red wall');
  await send(page);
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Add a main photo' }).click();
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await (await next()).continue();
  await page.getByRole('button', { name: 'Add photo to text' }).click();
  await expect(text(page)).toHaveValue(/^Words\.\n\n!\[A red wall\]/);
  await expect(option(page, 'A green wall')).toBeChecked();
});

test('two presses while the form loads open it once', async ({ page }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'twice');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  const problems: Error[] = [];
  page.on('pageerror', (problem) => problems.push(problem));
  const held: Route[] = [];
  await page.route('**/account/photos/new', (route) => void held.push(route));
  await add(page).click();
  await expect.poll(() => held.length).toBe(1);
  // Playwright waits for a button that is turned off, and a person doesn't.
  await page.getByRole('button', { name: 'Add a main photo' }).click({ force: true });
  await held[0]?.continue();
  await expect(dialog(page).getByLabel('What does the photo show?')).toBeVisible();
  expect(held).toHaveLength(1);
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Add a main photo' }).click();
  await expect(mainDialog(page)).toBeVisible();
  expect(held).toHaveLength(1);
  expect(problems).toEqual([]);
});
