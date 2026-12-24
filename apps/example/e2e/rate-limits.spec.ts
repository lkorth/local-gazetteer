import { RATE_LIMITS } from '@local-gazetteer/core';
import { expect, test } from '@playwright/test';
import { signIn, uniqueSlug } from './helpers.js';

// These tests run with JavaScript turned off, against the real limits of the local server.

test('an author at the edit limit gets the form back with the text', async ({ page }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'limit');
  await signIn(page, `${slug}@anytown.example`, `/edit/${slug}`, 'E2E Busy Newcomer');
  const csrf = await page.locator('.editor input[name="csrf"]').first().inputValue();
  const origin = new URL(page.url()).origin;
  let status = 200;
  // The hour can end during the test, and then the count starts again.
  for (let i = 0; status === 200 && i <= 2 * RATE_LIMITS.editNew.requests; i++) {
    const response = await page.request.post(`/edit/${slug}-${i}`, {
      headers: { origin },
      form: { csrf, action: 'publish', title: `Busy ${i}`, type: 'topic', body: 'Text.' },
    });
    status = response.status();
  }
  expect(status).toBe(429);

  await page.getByLabel('Title').fill('One more');
  await page.getByLabel('Kind of page').selectOption('topic');
  await page.getByLabel('Text', { exact: true }).fill('A long text that must not get lost.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText(/Your account can make \d+ edits an hour/)).toBeVisible();
  await expect(page.getByLabel('Title')).toHaveValue('One more');
  await expect(page.getByLabel('Text', { exact: true })).toHaveValue(
    'A long text that must not get lost.',
  );
});

test('a reader who searches too often is told to wait, and other readers can search', async ({
  browser,
  page,
}, testInfo) => {
  // The local server believes this header, and Cloudflare replaces it. An address of its own
  // for each project keeps the test from using up the searches of the other tests.
  const client = `203.0.113.${testInfo.project.name.includes('mobile') ? 2 : 1}`;
  const context = await browser.newContext({
    javaScriptEnabled: false,
    extraHTTPHeaders: { 'cf-connecting-ip': client },
  });
  const word = uniqueSlug(testInfo, 'busy');
  let status = 200;
  // The minute can end during the test, and then the count starts again. Two rounds take longer
  // than the usual limit of a test.
  test.slow();
  for (let i = 0; status === 200 && i <= 2 * RATE_LIMITS.search.requests; i++)
    status = (await context.request.get(`/search/suggest?q=${word}-${i}`)).status();
  expect(status).toBe(429);

  const busy = await context.newPage();
  await busy.goto(`/search?q=${word}`);
  await expect(busy.getByText('Too many searches came from your network')).toBeVisible();
  await expect(busy.getByLabel('Words to find')).toHaveValue(word);

  await page.goto(`/search?q=${word}`);
  await expect(page.getByText('No pages match')).toBeVisible();
  await context.close();
});
