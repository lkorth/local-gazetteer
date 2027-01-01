import { expect, test } from '@playwright/test';
import { signIn } from './helpers.js';

test('the preview says which links lead nowhere, and the edit can go live with them', async ({
  page,
}) => {
  await signIn(page, 'dot@anytown.example', '/edit/a-page-with-links');
  await page.getByLabel('Title').fill('A Page with Links');
  await page.getByLabel('Kind of page').selectOption('topic');
  await page
    .getByLabel('Text', { exact: true })
    .fill('From [[Courthouse Sqaure]] to [the depot](/anytown-depot#history) and [[Events]].');
  await page.getByRole('button', { name: 'Preview' }).click();
  const preview = page.locator('.editor-preview');
  await expect(preview.getByText('Did you mean “Courthouse Square”?')).toBeVisible();
  await expect(preview.getByText('/anytown-depot#history')).toBeVisible();
  await expect(preview.getByText('[Events](/events)')).toBeVisible();

  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL('/a-page-with-links');
});
