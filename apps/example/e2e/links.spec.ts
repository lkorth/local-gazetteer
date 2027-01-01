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

test('a trusted editor finds a broken link, and another one that works after all', async ({
  page,
}) => {
  await signIn(page, 'millrat@anytown.example', '/admin/links');
  const menu = page.getByRole('navigation', { name: 'Moderation' });
  await expect(menu.getByRole('link', { name: /^Broken links \(2 waiting/ })).toBeVisible();
  const gone = page.getByRole('listitem').filter({ hasText: 'The site says that this page' });
  const noSite = page.getByRole('listitem').filter({ hasText: 'There’s no site with this name' });
  await expect(gone.getByRole('link', { name: /prairie-timetables\.example/ })).toBeVisible();

  await noSite
    .getByRole('button', { name: /^This link works ?: https:\/\/silent-screens/ })
    .click();
  await expect(page).toHaveURL('/admin/links');
  await expect(noSite).toHaveCount(0);
  await expect(menu.getByRole('link', { name: /^Broken links \(1 waiting/ })).toBeVisible();

  // This one stays in the list, so the usability tests always have an entry to look at.
  await gone.getByRole('link', { name: 'Edit “Anytown Depot”' }).click();
  await expect(page).toHaveURL('/edit/anytown-depot');
  await expect(page.getByLabel('Text', { exact: true })).toHaveValue(/prairie-timetables\.example/);
});
