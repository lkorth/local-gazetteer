import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { signIn, uniqueSlug } from './helpers.js';

// These tests run with JavaScript turned off. Each one makes its own page and questions, because
// all tests share one database.

const publish = (page: Page) => page.getByRole('button', { name: 'Publish', exact: true }).click();

async function newPage(page: Page, slug: string) {
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  await page.getByLabel('Title').fill(`Barn ${slug}`);
  await page.getByLabel('Text', { exact: true }).fill('A red barn.\n\n## The roof\n\nTin.');
  await publish(page);
  await expect(page).toHaveURL(`/${slug}`);
}

async function ask(page: Page, text: string) {
  await page.getByRole('link', { name: 'Ask a question about this page' }).click();
  await page.getByLabel('Your question').fill(text);
  await page.getByLabel('Something is missing').check();
  await page.getByRole('button', { name: 'Ask this question' }).click();
  await expect(page).toHaveURL(/\/account\/questions\/[0-9a-f]{32}$/);
}

test('someone asks about a section, and an edit answers it', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'question');
  const text = `Who built the barn ${slug}?`;
  await newPage(page, slug);
  await page.getByRole('link', { name: 'Ask a question about this page' }).click();
  await page.getByLabel('Your question').fill(text);
  await page.getByLabel('Needs a source').check();
  await page.getByLabel('Part of the page').selectOption('The roof');
  await page.getByRole('button', { name: 'Ask this question' }).click();
  await expect(page.getByText('Everyone can see your question')).toBeVisible();

  const visitors = await browser.newContext({ javaScriptEnabled: false });
  const reader = await visitors.newPage();
  await reader.goto(`/${slug}`);
  await expect(reader.getByRole('heading', { name: 'Open questions' })).toBeVisible();
  await expect(reader.getByText('Needs a source · Section “The roof”')).toBeVisible();
  await reader.goto('/');
  await reader.getByRole('link', { name: 'All open questions' }).click();
  await reader.getByLabel('What it’s about').selectOption('Needs a source');
  await reader.getByRole('button', { name: 'Show questions' }).click();
  await reader.getByRole('link', { name: text }).click();
  const address = reader.url();
  await expect(reader.getByText('Open', { exact: true })).toBeVisible();

  // The reader signs in to answer, and the question is ticked then.
  await reader.getByRole('link', { name: 'Answer by editing the page' }).click();
  const next = new URL(reader.url()).searchParams.get('next') ?? '';
  await signIn(reader, 'ron@anytown.example', next);
  await expect(reader.getByLabel(text)).toBeChecked();
  await reader.getByLabel('Text', { exact: true }).fill('Ann built the red barn.');
  await reader.getByRole('button', { name: 'Preview' }).click();
  await expect(reader.getByLabel(text)).toBeChecked();
  await publish(reader);
  await expect(reader).toHaveURL(`/${slug}`);
  await expect(reader.getByRole('heading', { name: 'Open questions' })).toHaveCount(0);

  await reader.goto(address);
  await expect(reader.getByText('Answered', { exact: true })).toBeVisible();
  await reader.getByRole('link', { name: /^Edit by riverside_ron/ }).click();
  await expect(reader.getByRole('link', { name: text })).toBeVisible();
  await reader.goto(`/edit/${slug}/history`);
  await expect(reader.locator('.history-answers')).toContainText(text);
  await page.reload();
  await expect(page.getByText('Someone answered your question')).toBeVisible();
  await visitors.close();
});

test('the question of a new account waits, and a moderator approves and hides it', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'waiting');
  const text = `How old is it, ${slug}?`;
  await newPage(page, slug);
  const newcomers = await browser.newContext({ javaScriptEnabled: false });
  const newcomer = await newcomers.newPage();
  const start = `/account/questions/new?page=${slug}`;
  await signIn(newcomer, `${slug}@anytown.example`, start, 'E2E Asker');
  await newcomer.goto(`/${slug}`);
  await ask(newcomer, text);
  await expect(newcomer.getByText('Your question is waiting for review.')).toBeVisible();
  const own = new URL(newcomer.url()).pathname;
  const publicPath = own.replace('/account', '');
  await page.goto(`/${slug}`);
  await expect(page.getByText(text)).toHaveCount(0);
  expect((await page.goto(publicPath))?.status()).toBe(404);

  const reviewers = await browser.newContext({ javaScriptEnabled: false });
  const reviewer = await reviewers.newPage();
  await signIn(reviewer, 'dot@anytown.example', `/admin/review?for=${slug}`);
  await reviewer.getByRole('button', { name: `Approve this question (${text})` }).click();
  await expect(reviewer).toHaveURL('/admin/review');
  await page.goto(`/${slug}`);
  await expect(page.getByRole('link', { name: text, exact: true })).toBeVisible();
  await page.goto('/questions');
  await expect(page.getByRole('link', { name: text })).toBeVisible();

  await reviewer.goto(publicPath);
  await reviewer.getByRole('link', { name: 'Moderate this question' }).click();
  await reviewer.getByLabel('Reason').fill('Only a test');
  await reviewer.getByRole('button', { name: 'Hide this question' }).click();
  await expect(reviewer.getByText('This question is hidden.')).toBeVisible();
  for (const path of [`/${slug}`, '/questions']) {
    await page.goto(path);
    await expect(page.getByText(text)).toHaveCount(0);
  }
  expect((await page.goto(publicPath))?.status()).toBe(404);
  await newcomer.goto('/account');
  await expect(newcomer.locator('.question-list')).toContainText('Hidden');
  await newcomers.close();
  await reviewers.close();
});

test('the form keeps the text after a problem, and the author withdraws the question', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'withdrawn');
  await newPage(page, slug);
  await page.getByRole('link', { name: 'Ask a question about this page' }).click();
  // A browser stops a form without a type, so this one has only spaces for a text.
  await page.getByLabel('Your question').fill('   ');
  await page.getByLabel('Looks wrong').check();
  await page.getByRole('button', { name: 'Ask this question' }).click();
  await expect(page.getByRole('link', { name: 'Write your question.' })).toBeVisible();
  await expect(page.getByLabel('Looks wrong')).toBeChecked();
  await page.getByLabel('Your question').fill(`Is it red, ${slug}?`);
  await page.getByRole('button', { name: 'Ask this question' }).click();
  await page.getByRole('button', { name: 'Withdraw this question' }).click();
  await expect(page.getByText('You withdrew this question')).toBeVisible();
  await page.goto(`/${slug}`);
  await expect(page.getByRole('heading', { name: 'Open questions' })).toHaveCount(0);
});
