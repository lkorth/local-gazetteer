import type { Page, Route } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { png, signIn, uniqueSlug } from './helpers.js';

// "Add a photo" inside the editor, with its script (decision 0025). photos.spec.ts has the way
// without it.

const text = (page: Page) => page.getByLabel('Text', { exact: true });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Add a photo' });
const add = (page: Page) => page.getByRole('button', { name: 'Add a photo' });
const send = (page: Page) => dialog(page).getByRole('button', { name: 'Send the photo' }).click();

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
  await send(page);
  const alert = dialog(page).getByRole('alert');
  await expect(alert).toContainText('the file is not a photo');
  await expect(alert).toBeFocused();
  await expect(dialog(page).getByLabel('What does the photo show?')).toHaveValue('A green wall');
  await expect(dialog(page).getByText('Choose the photo again')).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(text(page)).toHaveValue('Words.');
  await add(page).click();
  await expect(dialog(page).getByLabel('What does the photo show?')).toHaveValue('A green wall');
  await fill(page, 'A green wall');
  await send(page);
  await expect(text(page)).toHaveValue(new RegExp(`^Words\\.\n\n${LINE.source}$`));
});

test('nothing is lost without a connection or a session', async ({ page, context }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'offline');
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  await text(page).fill('Words.');
  await context.setOffline(true);
  await add(page).click();
  await expect(page.getByText('The form for photos did not load.')).toBeVisible();
  await context.setOffline(false);

  await add(page).click();
  await fill(page, 'A green wall');
  await context.setOffline(true);
  await send(page);
  await expect(dialog(page).getByRole('alert')).toContainText('your photo may not be saved');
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
  await expect(dialog(page).getByRole('alert')).toContainText('you are signed out');
  await expect(dialog(page).getByLabel('What does the photo show?')).toHaveValue('A green wall');
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await expect(text(page)).toHaveValue('Words.');

  // Signed in again. The first press only refreshes the form, and the file is still there.
  await context.addCookies(cookies);
  await add(page).click();
  await send(page);
  await expect(dialog(page).getByRole('alert')).toContainText('your session changed');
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
  await expect(dialog(page).getByRole('alert')).toContainText('the file is not a photo');
  await fill(page, 'A green wall');
  await context.setOffline(true);
  await send(page);
  const alert = dialog(page).getByRole('alert');
  await expect(alert).toHaveCount(1);
  await expect(alert).toContainText('your photo may not be saved');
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
  const outside = page.getByText('Your photo is not in your text yet.');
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
  await expect(dialog(page).getByText('Sending your photo.')).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await text(page).fill('I write on.');
  await (await next()).continue();
  const put = page.getByRole('button', { name: 'Put it in the text' });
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
