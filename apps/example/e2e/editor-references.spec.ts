import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { expectAccessible, expectNoOverflow } from './checks.js';
import { signIn, uniqueSlug } from './helpers.js';

// The forms for references and page links, the list of references, lists and hints (decision 0036).
// This file runs only in the projects with JavaScript. The preview shows the hints without it.

const text = (page: Page) => page.getByLabel('Text', { exact: true });
const addReference = (page: Page) => page.getByRole('button', { name: 'Add a reference' });
const dialog = (page: Page) => page.getByRole('dialog');
const source = (page: Page) => dialog(page).getByLabel('Where does the fact come from?');
const list = (page: Page) => page.getByRole('region', { name: 'References in your text' });
const hints = (page: Page) => page.getByRole('list', { name: 'Things to check in your text' });

async function openEditor(page: Page, slug: string): Promise<string[]> {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) violations.push(message.text());
  });
  // The page warns before it discards unsaved changes.
  page.on('dialog', (warning) => warning.accept());
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  return violations;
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

const COURIER = '[^1]: [Anytown Courier](https://courier.example/a%20b), July 4, 1987.';

test('a reference is added, used again, changed, removed and published', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'reference');
  const violations = await openEditor(page, slug);
  await text(page).fill('The tower is plaid. Nobody knows why.');
  await caretAfter(page, 'plaid.');

  await addReference(page).click();
  await expect(source(page)).toBeFocused();
  await expect(dialog(page)).toHaveAccessibleDescription(/right where your cursor is/);
  await dialog(page).getByRole('button', { name: 'Add reference' }).click();
  await expect(source(page)).toHaveAccessibleDescription(/Say where the fact comes from/);
  await source(page).fill('Anytown Courier');
  const address = dialog(page).getByLabel('Web address, if it has one');
  await address.fill('the library');
  await dialog(page).getByRole('button', { name: 'Add reference' }).click();
  await expect(address).toBeFocused();
  await expect(address).toHaveAccessibleDescription(/isn’t a web address/);
  // Escape closes the form and changes nothing.
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(addReference(page)).toBeFocused();
  await expect(text(page)).toHaveValue('The tower is plaid. Nobody knows why.');

  await addReference(page).press('Enter');
  await source(page).fill('Anytown Courier');
  await address.fill('courier.example/a b');
  await dialog(page).getByLabel('Date, if you know it').fill('July 4, 1987');
  await dialog(page).getByLabel('Date, if you know it').press('Enter');
  const added = `The tower is plaid.[^1] Nobody knows why.\n\n${COURIER}\n`;
  await expect(text(page)).toHaveValue(added);
  await expect(text(page)).toBeFocused();
  await expect(
    page.getByRole('status').filter({ hasText: 'You added reference 1.' }),
  ).toBeVisible();
  await expect(list(page).getByRole('listitem')).toContainText(
    'Anytown Courier (https://courier.example/a%20b), July 4, 1987.',
  );
  // The browser takes it back and brings it again, like something that the author typed.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(text(page)).toHaveValue('The tower is plaid. Nobody knows why.');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(text(page)).toHaveValue(added);

  await caretAfter(page, 'knows why.');
  await page.getByRole('button', { name: 'Use again: reference 1' }).click();
  await expect(text(page)).toHaveValue(/knows why\.\[\^1\]\n/);
  const find = page.getByRole('button', { name: 'Find in text: reference 1' });
  await find.click();
  await expect(page.getByText(/Mark \d of 2 of reference 1 is selected/)).toBeVisible();
  await expect(text(page)).toBeFocused();

  // The draft of the browser has what the forms wrote.
  await page.reload();
  await page.getByRole('button', { name: 'Restore my changes' }).click();
  await expect(text(page)).toHaveValue(/knows why\.\[\^1\]/);
  await expect(list(page).getByRole('listitem')).toHaveCount(1);

  await page.getByRole('button', { name: 'Change reference 1' }).click();
  await expect(source(page)).toHaveValue('Anytown Courier');
  await expect(address).toHaveValue('https://courier.example/a%20b');
  await dialog(page).getByLabel('Date, if you know it').fill('spring 1988');
  await dialog(page).getByRole('button', { name: 'Save reference' }).click();
  await expect(text(page)).toHaveValue(/a%20b\), spring 1988\./);
  await expect(page.getByRole('button', { name: 'Change reference 1' })).toBeFocused();

  const before = await text(page).inputValue();
  await page.getByRole('button', { name: 'Remove reference 1' }).click();
  await expect(text(page)).toHaveValue('The tower is plaid. Nobody knows why.\n');
  await expect(list(page)).toBeHidden();
  await expect(page.getByText('You removed reference 1.')).toBeVisible();
  await page.getByRole('button', { name: 'Undo removing reference 1' }).click();
  await expect(text(page)).toHaveValue(before);

  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  const references = page.locator('[data-footnotes] li');
  await expect(references).toContainText('Anytown Courier');
  await expect(references).toContainText('spring 1988.');
  // From the reference back to the second place in the text.
  const back = page.getByRole('link', { name: 'Back to reference 1-2' });
  const box = await back.boundingBox();
  expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);
  await back.click();
  await expect(page.locator('#user-content-fnref-1-2')).toBeInViewport();
  expect(violations).toEqual([]);
});

test('a form says what is wrong, and a change of nothing says nothing', async ({
  page,
}, testInfo) => {
  await openEditor(page, uniqueSlug(testInfo, 'reference-form'));
  await addReference(page).click();
  // Nobody was in the text yet.
  await expect(dialog(page)).toHaveAccessibleDescription(/at the end of your text/);
  // The focus is on the field already, so only an alert is read.
  await source(page).fill('The sign at the gate');
  const address = dialog(page).getByLabel('Web address, if it has one');
  await address.fill('the gate');
  await address.press('Enter');
  await expect(address).toHaveAccessibleDescription(/isn’t a web address/);
  await address.press('Enter');
  await expect(dialog(page).getByRole('alert')).toContainText('isn’t a web address');
  await address.fill('');
  await dialog(page).getByRole('button', { name: 'Add reference' }).click();
  await page.getByRole('button', { name: 'Change reference 1' }).click();
  // A change moves nothing.
  await expect(dialog(page)).toHaveAccessibleDescription('');
  await dialog(page).getByRole('button', { name: 'Save reference' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByText('You changed reference 1.')).toBeHidden();
});

test('a restored draft takes the Undo button away', async ({ page }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'reference-undo');
  await openEditor(page, slug);
  await text(page).fill('Old words.');
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), `gazetteer:draft:${slug}`))
    .toContain('Old words.');
  await page.reload();
  await text(page).fill('New.[^1]\n\n[^1]: Sign.\n');
  await page.getByRole('button', { name: 'Remove reference 1' }).click();
  const undo = page.getByRole('button', { name: 'Undo removing reference 1' });
  await expect(undo).toBeVisible();
  await page.getByRole('button', { name: 'Restore my changes' }).click();
  await expect(text(page)).toHaveValue('Old words.');
  await expect(undo).toBeHidden();
});

test('a link to a page, a list that goes on and a hint with a repair', async ({
  page,
}, testInfo) => {
  const violations = await openEditor(page, uniqueSlug(testInfo, 'linked'));
  await text(page).fill('Meet at the park.');
  await text(page).evaluate((element) => {
    const field = element as unknown as {
      focus: () => void;
      setSelectionRange: (start: number, end: number) => void;
    };
    field.focus();
    field.setSelectionRange(8, 16);
  });
  await page.getByRole('button', { name: 'Link to a page' }).click();
  const pageField = dialog(page).getByLabel('Page', { exact: true });
  await expect(pageField).toHaveValue('the park');
  await pageField.fill('Founders');
  const option = dialog(page).getByRole('option', { name: /^Founders Park/ });
  await expect(option).toBeVisible();
  await pageField.press('ArrowDown');
  await pageField.press('Enter');
  await expect(pageField).toHaveValue('Founders Park');
  await dialog(page).getByRole('button', { name: 'Add link' }).click();
  await expect(text(page)).toHaveValue('Meet at [[Founders Park|the park]].');
  await expect(text(page)).toBeFocused();

  await text(page).fill('- one');
  await text(page).press('End');
  await text(page).press('Enter');
  await text(page).pressSequentially('two');
  await text(page).press('Enter');
  await text(page).press('Enter');
  await text(page).pressSequentially('After.');
  await expect(text(page)).toHaveValue('- one\n- two\n\nAfter.');

  await text(page).fill('##Colors\n\nSee [[Elm Park');
  // No hint for what the author still types.
  await expect(hints(page).getByRole('listitem')).toHaveCount(1);
  await page.getByLabel('Describe your change').focus();
  await expect(hints(page).getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: /^Show me: The link that starts/ }).click();
  await expect(text(page)).toBeFocused();
  await page.getByRole('button', { name: /^Fix it: “##Colors”/ }).click();
  await expect(text(page)).toHaveValue('## Colors\n\nSee [[Elm Park');
  await expect(page.getByRole('button', { name: /^Fix it/ })).toHaveCount(0);
  expect(violations).toEqual([]);
});

for (const width of [390, 320]) {
  test(`the forms and the list fit a screen of ${width} pixels`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 700 });
    await openEditor(page, uniqueSlug(testInfo, `narrow-${width}`));
    const long = `https://courier.example/${'a-very-long-address-'.repeat(8)}`;
    await text(page).fill(`A fact.[^1]\n\n##Colors\n\n[^1]: <${long}>, 1951.\n[^2]: Unused.\n`);
    await expect(list(page).getByRole('listitem')).toHaveCount(2);
    await expectNoOverflow(page, 'editor with references and hints');
    const buttons = await page
      .locator('.text-tools, .text-hints, .text-references')
      .getByRole('button')
      .all();
    for (const button of buttons) {
      const box = await button.boundingBox();
      expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);
    }
    await expectAccessible(page, 'editor with references and hints');

    await page.getByRole('button', { name: 'Change reference 1' }).click();
    await expectNoOverflow(page, 'the form for a reference');
    await expectAccessible(page, 'the form for a reference');
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Link to a page' }).click();
    await dialog(page).getByLabel('Page', { exact: true }).fill('park');
    await expect(dialog(page).getByRole('option').first()).toBeVisible();
    await expectNoOverflow(page, 'the form for a link');
    await expectAccessible(page, 'the form for a link');
  });
}

const linkDialog = async (page: Page) => {
  await page.getByRole('button', { name: 'Link to a page' }).click();
  return dialog(page).getByLabel('Page', { exact: true });
};

test('a list goes on when a phone says that Shift is down', async ({ page }, testInfo) => {
  await openEditor(page, uniqueSlug(testInfo, 'list-keys'));
  await text(page).fill('- one');
  await text(page).press('End');
  // The key itself makes a plain line break.
  await text(page).press('Shift+Enter');
  await expect(text(page)).toHaveValue('- one\n');
  await text(page).fill('- one');
  await text(page).press('End');
  // With capital letters on by itself, an iPhone reports Shift with Return, and no key for Shift.
  await text(page).evaluate((element) => {
    type Make = new (type: string, init: object) => unknown;
    const { KeyboardEvent, InputEvent } = globalThis as unknown as Record<string, Make>;
    const field = element as unknown as { dispatchEvent: (event: unknown) => void };
    field.dispatchEvent(new KeyboardEvent!('keydown', { key: 'Enter', shiftKey: true }));
    field.dispatchEvent(
      new InputEvent!('beforeinput', { inputType: 'insertLineBreak', cancelable: true }),
    );
  });
  await expect(text(page)).toHaveValue('- one\n- ');
});

test('two hints with the same words both show', async ({ page }, testInfo) => {
  await openEditor(page, uniqueSlug(testInfo, 'twice'));
  await text(page).fill('[[ ]] one.\n\n[[ ]] two.\n\nEnd.');
  await page.getByLabel('Describe your change').focus();
  await expect(hints(page).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByText(/And \d+ more\./)).toBeHidden();
});

test('Escape closes the suggestions first, and a slow answer changes nothing', async ({
  page,
}, testInfo) => {
  // The listeners for a new size of the window that are still there.
  await page.addInitScript(`{
    const live = new Set();
    const add = window.addEventListener.bind(window);
    const remove = window.removeEventListener.bind(window);
    window.addEventListener = (type, run) => {
      if (type === 'resize') live.add(run);
      add(type, run);
    };
    window.removeEventListener = (type, run) => {
      if (type === 'resize') live.delete(run);
      remove(type, run);
    };
    window.resizeListeners = () => live.size;
  }`);
  const listeners = () => page.evaluate<number>('window.resizeListeners()');
  // The answer for the first letters comes after the one for all of them.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/search/suggest?q=Fo', async (route) => {
    await held;
    await route.fulfill({
      json: { results: [{ title: 'A late answer', path: '/late', kind: 'Page' }] },
    });
  });
  await openEditor(page, uniqueSlug(testInfo, 'escape'));
  const before = await listeners();

  const field = await linkDialog(page);
  const slow = page.waitForRequest('**/search/suggest?q=Fo');
  await field.fill('Fo');
  await slow;
  await field.fill('Founders');
  const option = dialog(page).getByRole('option', { name: /^Founders Park/ });
  await expect(option).toBeVisible();
  const late = page.waitForResponse('**/search/suggest?q=Fo');
  release();
  await (await late).finished();
  await field.press('ArrowDown');
  await expect(dialog(page).getByRole('option', { name: /^A late answer/ })).toHaveCount(0);

  await field.press('Escape');
  await expect(option).toBeHidden();
  await expect(field).toBeFocused();
  await field.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await page.setViewportSize({ width: 800, height: 600 });
  await expect.poll(listeners).toBe(before);
});
