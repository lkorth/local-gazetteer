import type { Page, TestInfo } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { openSignInLink, requestSignInLink, signIn, uniqueSlug } from './helpers.js';

// These tests run with JavaScript turned off: the form for the title is a plain form.

/** A name of two words that no other test uses, so that no other page has a similar title. */
function uniqueTitle(testInfo: TestInfo, word: string): string {
  const letters = uniqueSlug(testInfo, word).replace(/[^a-z0-9]/g, '');
  return `${word}${letters} Kiosk${letters}`;
}

const slugOf = (title: string) => title.toLowerCase().replace(' ', '-');

async function continueWith(page: Page, title: string) {
  await page.getByLabel('Title').fill(title);
  await page.getByRole('button', { name: 'Continue' }).click();
}

/** The link in the footer, or the one in the text of the page. */
const addLink = (page: Page, where: 'contentinfo' | 'main' = 'contentinfo') =>
  page.getByRole(where).getByRole('link', { name: 'Add a page' });

test('an editor adds a page from the link in the footer', async ({ page }, testInfo) => {
  const title = uniqueTitle(testInfo, 'Footer');
  await signIn(page, 'dot@anytown.example', `/account?for=${slugOf(title)}`);
  await page.goto('/');
  await addLink(page).click();
  await expect(page).toHaveURL('/edit');

  await continueWith(page, title);
  await expect(page).toHaveURL(new RegExp(`/edit/${slugOf(title)}\\?title=`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Create “${title}”`);
  await expect(page.getByLabel('Title')).toHaveValue(title);
  await page.getByLabel('Kind of page').selectOption('topic');
  await page.getByLabel('Text', { exact: true }).fill('Sells newspapers.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slugOf(title)}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);

  // The same title again leads to the page that exists now.
  await addLink(page).click();
  await continueWith(page, title.toUpperCase());
  const answer = page.getByRole('alert');
  await expect(answer).toContainText(`The page “${title}” already exists`);
  await expect(page.getByLabel('Title')).toHaveValue(title.toUpperCase());
  await answer.getByRole('link', { name: 'Edit the page' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Edit “${title}”`);
});

test('the lists of places and areas and the search results lead to the form', async ({
  page,
}, testInfo) => {
  await signIn(page, 'dot@anytown.example', `/edit?for=${uniqueSlug(testInfo, 'places')}`);
  for (const [path, title] of [
    ['/types', ''],
    ['/types/history-and-culture', ''],
    ['/types/school', ''],
    ['/neighborhoods', ''],
    ['/neighborhoods/old-town', ''],
    // The search passes its words on, also with a filter.
    ['/search?q=Grist+Mill', 'Grist Mill'],
    ['/search?q=Grist+Mill&type=place', 'Grist Mill'],
  ] as const) {
    await page.goto(path);
    await addLink(page, 'main').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Add a page');
    await expect(page.getByLabel('Title')).toHaveValue(title);
  }
  await expect(page.getByRole('heading', { name: 'Is it one of these?' })).toBeVisible();
});

test('a search with no result leads through the sign-in to the editor, with its words', async ({
  page,
}, testInfo) => {
  const title = uniqueTitle(testInfo, 'Search');
  await page.goto(`/search?q=${encodeURIComponent(title)}`);
  await page.getByRole('link', { name: `Create a page called ${title}` }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
  const next = new URL(page.url()).searchParams.get('next') ?? '';
  await requestSignInLink(page, 'ron@anytown.example', next);
  await openSignInLink(page, 'ron@anytown.example', next);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Create “${title}”`);
});

test('similar pages come first, and the author can go on', async ({ page }, testInfo) => {
  await signIn(page, 'dot@anytown.example', `/edit?for=${uniqueSlug(testInfo, 'similar')}`);
  await continueWith(page, 'Grist Mill');
  await expect(page.getByRole('heading', { name: 'Is it one of these?' })).toBeFocused();
  await expect(page.locator('.search-results')).toContainText("Pratt's Grist Mill");
  await page.getByRole('link', { name: 'No, create a page called Grist Mill' }).click();
  await expect(page).toHaveURL('/edit/grist-mill?title=Grist%20Mill');
  await expect(page.getByLabel('Title')).toHaveValue('Grist Mill');
});

test('a title that gives no address stays in the form, with the reason', async ({
  page,
}, testInfo) => {
  await signIn(page, 'dot@anytown.example', `/edit?for=${uniqueSlug(testInfo, 'reasons')}`);
  for (const [title, problem] of [
    ['Пекарня', /^This title needs at least one letter from a to z/],
    ['Events', /^This title would give the page the web address “\/events”/],
  ] as const) {
    await continueWith(page, title);
    await expect(page.getByRole('alert')).toBeFocused();
    await page.getByRole('link', { name: problem }).press('Enter');
    await expect(page.getByLabel('Title')).toBeFocused();
    await expect(page.getByLabel('Title')).toHaveValue(title);
    await expect(page.getByLabel('Title')).toHaveAccessibleDescription(
      new RegExp(problem.source.slice(1)),
    );
  }
});
