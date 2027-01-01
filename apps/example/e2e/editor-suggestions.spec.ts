import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseMarkdown, signIn, textBox, uniqueSlug, visualText } from './helpers.js';

// The editor script's suggestions. This file runs only in the projects with JavaScript.

test.beforeEach(({ page }) => {
  // The page warns before it discards unsaved changes.
  page.on('dialog', (dialog) => dialog.accept());
});

async function openEditor(page: Page, slug: string): Promise<string[]> {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) violations.push(message.text());
  });
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  return violations;
}

test('the tags field suggests tags in use, with their pages', async ({ page }, testInfo) => {
  const violations = await openEditor(page, uniqueSlug(testInfo, 'tagged'));
  const field = page.getByLabel('Tags', { exact: true });
  const list = page.getByRole('listbox', { name: 'Tags in use' });
  await field.pressSequentially('hist');
  await expect(list.getByRole('option', { name: /^history \d+ pages$/ })).toBeVisible();
  await field.press('ArrowDown');
  await expect(list.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
  await field.press('ArrowUp');
  await field.press('Escape');
  await expect(list).toBeHidden();
  await field.pressSequentially('o');
  await list.getByRole('option', { name: /^history / }).click();
  await expect(field).toHaveValue('history, ');
  await expect(list).toBeHidden();
  await expect(field).toBeFocused();

  // A tag that the field has is not offered again. A new word stays as it is.
  await field.pressSequentially('histor');
  await expect(list.getByRole('option', { name: /^historic buildings/ })).toBeVisible();
  await expect(list.getByRole('option', { name: /^history / })).toHaveCount(0);
  await field.fill('history, brand-new-word');
  await expect(list).toBeHidden();
  expect(violations).toEqual([]);
});

test('a search word finds a place type, and the menu takes it', async ({ page }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'typed');
  await openEditor(page, slug);
  const search = page.getByRole('combobox', { name: 'Search place types' });
  const list = page.getByRole('listbox', { name: 'Place types' });
  await search.pressSequentially('espresso');
  await expect(list.getByRole('option').first()).toContainText('Café');
  await search.press('Enter');
  await expect(page.getByLabel('Place type', { exact: true })).toHaveValue('cafe');
  await expect(search).toHaveValue('');
  // Enter with no list open does nothing, in place of a preview.
  await search.press('Enter');
  await expect(page.getByRole('heading', { name: 'Preview' })).toHaveCount(0);

  // The other menus fill in turn, and never repeat a type.
  const more = page.getByRole('combobox', { name: 'Search more place types' });
  await more.pressSequentially('bread');
  await more.press('Enter');
  await more.pressSequentially('coffee');
  await expect(list.getByRole('option', { name: /Café/ })).toHaveCount(0);
  await more.fill('');
  await more.pressSequentially('tavern');
  await more.press('Enter');
  await expect(page.getByLabel('Also listed as, choice 1')).toHaveValue('bakery');
  await expect(page.getByLabel('Also listed as, choice 2')).toHaveValue('bar');

  // With every menu in use, the list says so and offers nothing.
  await page.getByLabel('Also listed as, choice 3').selectOption('Shop');
  await more.pressSequentially('park');
  await expect(list).toContainText('All the menus are filled.');
  await expect(list.getByRole('option')).toHaveCount(0);
  await more.press('Enter');
  await expect(page.getByLabel('Also listed as, choice 3')).toHaveValue('shop');
  await page.getByLabel('Also listed as, choice 3').selectOption('None');

  await visualText(page).fill('Drinks.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.locator('.page-meta')).toContainText('Café also Bakery, Bar');
});

test('a wiki link gets the path of an entry', async ({ page }, testInfo) => {
  await chooseMarkdown(page);
  const violations = await openEditor(page, uniqueSlug(testInfo, 'linked'));
  const text = textBox(page);
  const list = page.getByRole('listbox', { name: 'Link suggestions' });
  await text.pressSequentially('First line.\n\nSee [[old t');
  await expect(list.getByRole('option').first()).toContainText('areas/old-town');
  // Screen readers hear the active suggestion.
  await expect(page.getByText(/^Old Town, areas\/old-town, 1 of \d+$/)).toBeAttached();
  // The list opens next to the caret, not below the whole text area.
  const [area, box] = [await text.boundingBox(), await list.boundingBox()];
  expect(box!.y).toBeLessThan(area!.y + area!.height / 2);
  await text.press('Enter');
  await expect(text).toHaveValue(/See \[\[areas\/[a-z-]+\]\]$/);
  await expect(list).toBeHidden();
  await text.press('ControlOrMeta+z');
  await expect(text).not.toHaveValue(/\]\]$/);

  // Enter is a line break again when no link is open.
  await text.fill('Plain');
  await text.press('Enter');
  await expect(text).toHaveValue('Plain\n');
  expect(violations).toEqual([]);
});

test('choices are kept as a draft, and typing in the search box is no change', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'drafted');
  await openEditor(page, slug);
  const draft = () => page.evaluate((key) => localStorage.getItem(key), `gazetteer:draft:${slug}`);
  const search = page.getByRole('combobox', { name: 'Search place types' });
  const list = page.getByRole('listbox', { name: 'Place types' });
  await search.pressSequentially('coffee');
  await expect(list).toBeVisible();
  // Longer than the pause before the script saves a draft.
  await page.waitForTimeout(1300);
  expect(await draft()).toBeNull();
  await search.press('Enter');
  await expect.poll(draft).toContain('"place_type":"cafe"');
});

test('an answer that comes after Escape opens no list, and a failed one is tried again', async ({
  page,
}, testInfo) => {
  let calls = 0;
  await page.route('**/search/entries', async (route) => {
    calls++;
    if (calls === 1) return route.abort();
    await new Promise((resolve) => setTimeout(resolve, 600));
    return route.continue();
  });
  await openEditor(page, uniqueSlug(testInfo, 'late'));
  const field = page.getByLabel('Tags', { exact: true });
  const list = page.getByRole('listbox', { name: 'Tags in use' });
  await field.focus();
  await expect.poll(() => calls).toBe(1);
  await field.pressSequentially('hist');
  await field.press('Escape');
  await page.waitForTimeout(1000);
  await expect(list).toBeHidden();
  await field.press('o');
  await expect(list).toBeVisible();
});
