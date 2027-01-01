import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { expectAccessible, expectNoOverflow } from './checks.js';
import { signIn, uniqueSlug } from './helpers.js';

// The form for a reference and the list of references (decision 0036). This file runs only in the
// projects with JavaScript.

const text = (page: Page) => page.getByLabel('Text', { exact: true });
const addReference = (page: Page) => page.getByRole('button', { name: 'Add a reference' });
const dialog = (page: Page) => page.getByRole('dialog');
const source = (page: Page) => dialog(page).getByLabel('Where does the fact come from?');
const list = (page: Page) => page.getByRole('region', { name: 'References in your text' });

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

for (const width of [390, 320]) {
  test(`the forms and the list fit a screen of ${width} pixels`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 700 });
    await openEditor(page, uniqueSlug(testInfo, `narrow-${width}`));
    const long = `https://courier.example/${'a-very-long-address-'.repeat(8)}`;
    await text(page).fill(`A fact.[^1]\n\n[^1]: <${long}>, 1951.\n[^2]: Unused.\n`);
    await expect(list(page).getByRole('listitem')).toHaveCount(2);
    await expectNoOverflow(page, 'editor with references');
    const buttons = await page.locator('.text-tools, .text-references').getByRole('button').all();
    for (const button of buttons) {
      const box = await button.boundingBox();
      expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);
    }
    await expectAccessible(page, 'editor with references');

    await page.getByRole('button', { name: 'Change reference 1' }).click();
    await expectNoOverflow(page, 'the form for a reference');
    await expectAccessible(page, 'the form for a reference');
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  });
}
