import { PAGE_TYPES } from '@local-gazetteer/core';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { signIn, uniqueSlug } from './helpers.js';

// These tests run with JavaScript turned off and turned on: the stylesheet hides the fields.

const PLACE_FIELDS = ['Place type', 'Also listed as, choice 1', 'Street address', 'ZIP code'];
const EVENT_FIELDS = ['Event category, choice 1'];
const COMMON_FIELDS = ['Title', 'Neighborhood', 'Tags', 'Summary', 'Latitude', 'Longitude', 'Text'];

const OWN_FIELDS: Record<string, string[]> = {
  place: PLACE_FIELDS,
  event: EVENT_FIELDS,
  'event-series': EVENT_FIELDS,
};

/** One checkbox, with words for the kind of page. By its role, so hidden words don't count. */
const FORMER: Record<string, string> = {
  place: 'This place has closed or is gone',
  'event-series': 'This event no longer takes place',
};

/** By its role for the text, because the visual editor and the text box have the same label. */
const field = (page: Page, label: string) =>
  label === 'Text'
    ? page.getByRole('textbox', { name: label, exact: true })
    : page.getByLabel(label, { exact: true });
const former = (page: Page, type: string) =>
  page.getByRole('checkbox', { name: FORMER[type], exact: true });
const kind = (page: Page) => page.getByLabel('Kind of page');

async function expectFields(page: Page, type: string) {
  const own = OWN_FIELDS[type] ?? [];
  for (const label of [...COMMON_FIELDS, ...own]) await expect(field(page, label)).toBeVisible();
  for (const label of [...PLACE_FIELDS, ...EVENT_FIELDS].filter((other) => !own.includes(other)))
    await expect(field(page, label)).toBeHidden();
  await expect(page.locator('.editor').getByRole('checkbox')).toHaveCount(type in FORMER ? 1 : 0);
  if (type in FORMER) await expect(former(page, type)).toBeVisible();
}

async function openSource(page: Page, slug: string): Promise<string> {
  const answer = (await (await page.request.get(`/api/pages/${slug}`)).json()) as {
    source: string;
  };
  return answer.source;
}

test('each kind of page shows its own fields, and the menu stays where it is @phone', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'kinds');
  await signIn(page, 'dot@anytown.example', `/edit/${slug}`);
  await expectFields(page, 'place');
  const place = await kind(page).boundingBox();
  for (const type of PAGE_TYPES.filter((offered) => offered !== 'description')) {
    await kind(page).selectOption(type);
    await expectFields(page, type);
    expect(await kind(page).boundingBox()).toEqual(place);
  }
  // The hint says it only where the field stays although it does not apply.
  await expect(page.locator('.kind-hint', { hasText: 'Only for places' })).toHaveCount(4);
  for (const hint of await page.locator('.kind-hint').all()) await expect(hint).toBeHidden();
});

test('a new page keeps the hidden values until it is published, and stores none of them', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'switch');
  await signIn(page, 'dot@anytown.example', `/edit/${slug}`);
  await field(page, 'Place type').selectOption('Park');
  await field(page, 'Street address').fill('14 Depot Street');
  await former(page, 'place').check();
  await kind(page).selectOption('event');
  await field(page, 'Event category, choice 1').selectOption({ index: 1 });
  await kind(page).selectOption('place');
  await expect(field(page, 'Street address')).toHaveValue('14 Depot Street');

  await kind(page).selectOption('event');
  await field(page, 'Text').fill('Once a year.');
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByRole('heading', { name: 'Preview' })).toBeVisible();
  await expectFields(page, 'event');

  // A problem elsewhere gives the form back too.
  await field(page, 'Latitude').fill('40');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('alert').getByRole('listitem')).toHaveText([/^Fill in both/]);
  await kind(page).selectOption('place');
  await expect(field(page, 'Place type')).toHaveValue('park');
  await expect(field(page, 'Street address')).toHaveValue('14 Depot Street');
  await expect(former(page, 'place')).toBeChecked();

  await kind(page).selectOption('event');
  await field(page, 'Latitude').fill('');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  const source = await openSource(page, slug);
  expect(source).toContain('type: event\nevent_categories:');
  expect(source).not.toMatch(/place_type|former|address/);

  // The browser has no draft to offer, although it kept the hidden values.
  await page.goto(`/edit/${slug}`);
  await expectFields(page, 'event');
  await expect(page.locator('.editor-draft')).toBeHidden();
});

test('a page that exists says what another kind removes, and publishing removes it', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'removes');
  await signIn(page, 'dot@anytown.example', `/edit/${slug}`);
  await field(page, 'Place type').selectOption('Park');
  await field(page, 'Street address').fill('14 Depot Street');
  await field(page, 'Text').fill('Trees.');
  const note = page.locator('.kind-note');
  await expect(note).toHaveCount(0);
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);

  await page.goto(`/edit/${slug}`);
  await expect(note).toBeHidden();
  await kind(page).selectOption('topic');
  await expect(note).toBeVisible();
  await expect(note).toContainText('Place type, Street address.');
  await expectFields(page, 'topic');
  await kind(page).selectOption('place');
  await expect(note).toBeHidden();
  await expect(field(page, 'Street address')).toHaveValue('14 Depot Street');

  await kind(page).selectOption('topic');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  await expect(page.locator('.page-location')).toHaveCount(0);
  const source = await openSource(page, slug);
  expect(source).toContain('type: topic');
  expect(source).not.toMatch(/place_type|address/);
  // The history has the old version.
  await page.goto(`/edit/${slug}/history`);
  await page.locator('.history-list a').first().click();
  await expect(page.locator('.diff-removed').first()).toBeVisible();
});

test('a place and an event series share the mark for the past, each in its own words', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'ended');
  await signIn(page, 'dot@anytown.example', `/edit/${slug}`);
  await kind(page).selectOption('event-series');
  const hint = page.locator('#f-former-hint');
  await expect(hint).toContainText('Lists then show it last');
  await expect(hint.getByText('a building that’s still standing')).toBeHidden();
  await expect(hint.getByText('the event only takes a break')).toBeVisible();
  await former(page, 'event-series').check();
  await field(page, 'Text').fill('Every July, until the river ran dry.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  await expect(page.locator('.page-meta')).toContainText('Ended');

  await page.goto(`/edit/${slug}`);
  await expect(former(page, 'event-series')).toBeChecked();
  const note = page.locator('.kind-note');
  await kind(page).selectOption('event');
  await expect(note).toBeVisible();
  await expect(note).toContainText('removes them: “This event no longer takes place”.');
  await kind(page).selectOption('place');
  await expect(note).toBeHidden();
  await expect(former(page, 'place')).toBeChecked();
  await expect(hint.getByText('a building that’s still standing')).toBeVisible();
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  await expect(page.locator('.page-meta')).toContainText('Former');
  expect(await openSource(page, slug)).toContain('type: place\nformer: true');
});
