import { isReservedSectionId } from '@local-gazetteer/core';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { chooseMarkdown, signIn, textBox, uniqueSlug } from './helpers.js';

/** True if the heading is the first thing below the top edge of the screen. */
async function expectAtTop(heading: Locator) {
  await expect(heading).toBeInViewport({ ratio: 1 });
  const top = (await heading.boundingBox())?.y ?? -1;
  expect(top).toBeGreaterThan(4);
  expect(top).toBeLessThan(60);
}

const LONG = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of a long text.`).join(
  '\n\n',
);

test('a link leads to a section of another page, also without JavaScript @phone', async ({
  page,
}) => {
  await page.goto('/anytown#history-in-one-paragraph');
  // The end of the page comes too soon for this one to reach the top.
  await expect(page.getByRole('heading', { name: 'History in one paragraph' })).toBeInViewport();

  await page.goto('/writing-for-the-gazetteer');
  await page.getByRole('link', { name: 'keep private details out' }).click();
  await expect(page).toHaveURL('/writing-for-the-gazetteer#neighbors-and-privacy');
  await expectAtTop(page.getByRole('heading', { name: 'Neighbors and privacy' }));
  // The keyboard goes on from the heading.
  await page.keyboard.press('Tab');
  await expect(
    page.getByRole('link', { name: 'Great Anytown Pumpkin Weigh-Off' }).first(),
  ).toBeFocused();
});

test('an author writes links to sections, tries them in the preview and publishes them', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'sections');
  await chooseMarkdown(page);
  await signIn(page, 'dot@anytown.example', `/edit/${slug}`);
  await page.getByLabel('Title').fill('A page with sections');
  await page.getByLabel('Kind of page').selectOption('topic');
  const links =
    '[[#Main]], [[#Food|what to eat]], [[Anytown#History in one paragraph]], [[Anytown#Hystery]]';
  await textBox(page).fill(
    `${links}\n\n${LONG}\n\n## Main\n\nIt.\n\n${LONG}\n\n## Food\n\nPie.\n\n${LONG}`,
  );
  await page.getByRole('button', { name: 'Preview' }).click();
  const preview = page.locator('.editor-preview');
  await expect(preview.getByRole('listitem')).toHaveText([
    '/anytown#hystery: The page has no section with this name. Check the words of the heading.',
  ]);
  await preview.getByRole('link', { name: 'what to eat' }).click();
  await expectAtTop(preview.getByRole('heading', { name: 'Food' }));

  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(new RegExp(`/${slug}(#|$)`));
  await page.goto(`/${slug}`);
  await page.getByRole('link', { name: 'Main', exact: true }).click();
  await expect(page).toHaveURL(`/${slug}#section-main`);
  await expectAtTop(page.getByRole('heading', { name: 'Main', exact: true }));
  await page.getByRole('link', { name: 'Anytown: History in one paragraph' }).click();
  await expect(page).toHaveURL('/anytown#history-in-one-paragraph');
  // The test runs in two projects, so another page has the same title.
  await expect(page.locator(`.backlinks a[href="/${slug}"]`)).toBeAttached();
});

/** Opens the suggestions of the search and waits for the map, so that the scripts add all they have. */
async function startScripts(page: Page) {
  await expect(page.locator('[data-map][data-ready]')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('combobox', { name: 'Search this site' }).fill('mill');
  await expect(page.locator('.suggestions [role=option]').first()).toBeVisible();
}

/** The ids of a page, without the ones in its text. */
const idsOutsideText = (page: Page) =>
  page
    .locator('[id]')
    .evaluateAll((all) =>
      all.filter((element) => !element.closest('.page-body')).map((element) => element.id),
    );

test('no heading takes an id or a name that a script uses', async ({
  page,
  javaScriptEnabled,
}, testInfo) => {
  test.skip(!javaScriptEnabled, 'The scripts add these ids.');
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  const slug = uniqueSlug(testInfo, 'ids');
  await chooseMarkdown(page);
  const headings = [
    ...['Main', 'Site search', 'Site search suggestions', 'Map layers label', 'F body'],
    ...['Process', 'Worker', 'Module', 'Exports', 'Caches', '1920s'],
  ];
  await signIn(page, 'ron@anytown.example', `/edit/${slug}`);
  await page.getByLabel('Latitude').fill('40.0012');
  await page.getByLabel('Longitude').fill('-100.0037');
  const links = headings.map((name) => `[[#${name}]]`).join(', ');
  const text = headings.map((name) => `## ${name}\n\nWords.`).join('\n\n');
  await textBox(page).fill(`${links}\n\n${text}`);
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);

  await startScripts(page);
  const outside = await idsOutsideText(page);
  expect(outside).toContain('site-search-suggestions-all');
  expect(outside.filter((id) => !isReservedSectionId(id))).toEqual([]);
  const all = await page.locator('[id]').evaluateAll((found) => found.map(({ id }) => id));
  expect(all.filter((id, i) => all.indexOf(id) !== i)).toEqual([]);
  // The style of the text field in the editor has the same id.
  const heading = await page.getByRole('heading', { name: 'F body' }).boundingBox();
  expect(heading?.height).toBeLessThan(100);
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'Site search suggestions' }).click();
  await expect(page).toHaveURL(`/${slug}#section-site-search-suggestions`);
  await expect(page.getByRole('heading', { name: 'Site search suggestions' })).toBeInViewport();
  expect(problems).toEqual([]);

  // The map there has the choice of layers too.
  await page.goto('/');
  await startScripts(page);
  const home = await idsOutsideText(page);
  expect(home).toContain('map-layers-label');
  expect(home.filter((id) => !isReservedSectionId(id))).toEqual([]);
});
