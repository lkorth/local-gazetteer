import type { Page, TestInfo } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { signIn, uniqueSlug } from './helpers.js';

const pin = (page: Page) => page.locator('.map-pin');
const lat = (page: Page) => page.getByLabel('Latitude');
const lng = (page: Page) => page.getByLabel('Longitude');

/** Opens the editor with a new account, because one address gets only a few sign-in links. */
async function openEditor(page: Page, testInfo: TestInfo, path: string) {
  const name = uniqueSlug(testInfo, `pin-${testInfo.line}`);
  await signIn(page, `${name}@anytown.example`, `${path}?as=${name}`, 'E2E Mapper');
}

/** Scrolls to the map in the editor, which loads only then, and waits until it has drawn. */
async function openPicker(page: Page) {
  await page.locator('.map-picker').scrollIntoViewIfNeeded();
  await expect(page.locator('[data-picker][data-ready]')).toBeVisible({ timeout: 20_000 });
}

/** Presses the map this far from its middle, in pixels. */
async function pressFromMiddle(page: Page, x: number, y: number) {
  const canvas = page.locator('.map-canvas');
  const box = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: box.width / 2 + x, y: box.height / 2 + y } });
}

test('a press on the map sets the location, and the page shows it', async ({ page }, testInfo) => {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (
      ['error', 'warning'].includes(message.type()) &&
      !/GL Driver Message|Service Worker registration blocked by Playwright/.test(message.text())
    )
      problems.push(message.text());
  });
  const slug = uniqueSlug(testInfo, 'picker');
  await signIn(page, 'ron@anytown.example', `/edit/${slug}`);
  await openPicker(page);
  await expect(pin(page)).toHaveCount(0);
  await expect(page.getByText('This page has no location yet.')).toBeVisible();

  // The map starts at 40, -100, so a press to the upper right is north and east of it.
  await pressFromMiddle(page, 60, -40);
  await expect(pin(page)).toBeVisible();
  expect(Number(await lat(page).inputValue())).toBeGreaterThan(40);
  expect(Number(await lat(page).inputValue())).toBeLessThan(40.01);
  expect(Number(await lng(page).inputValue())).toBeGreaterThan(-100);
  expect(await lng(page).inputValue()).toMatch(/^-99\.\d{1,5}$/);

  const chosen = Number(await lat(page).inputValue()).toFixed(5);
  await page.getByLabel('Text', { exact: true }).fill('Here.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  await expect(page.getByRole('link', { name: `Open ${chosen}` })).toBeVisible();
  expect(problems).toEqual([]);
});

test('the marker starts at the location of the page, and dragging it changes the fields', async ({
  page,
}, testInfo) => {
  await openEditor(page, testInfo, '/edit/hartwell-feed-and-seed');
  await openPicker(page);
  await expect(pin(page)).toBeInViewport();
  const box = (await pin(page).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 50, y + 30, { steps: 5 });
  await page.mouse.up();
  await expect(lng(page)).not.toHaveValue('-99.9862');
  expect(Number(await lng(page).inputValue())).toBeLessThan(-99.9862);
  expect(Number(await lat(page).inputValue())).toBeLessThan(40.0035);

  // A press on the marker is not a press on the ground behind it.
  const before = await lat(page).inputValue();
  await pin(page).click();
  await expect(lat(page)).toHaveValue(before);
});

test('the picker works with the keyboard alone', async ({ page }, testInfo) => {
  await openEditor(page, testInfo, '/edit/hartwell-feed-and-seed');
  await openPicker(page);
  await pin(page).focus();
  await page.keyboard.press('Shift+ArrowUp');
  await expect(lat(page)).not.toHaveValue('40.0035');
  expect(Number(await lat(page).inputValue())).toBeGreaterThan(40.0035);
  await expect(pin(page)).toBeFocused();
  await page.keyboard.press('Shift+ArrowRight');
  await expect(lng(page)).not.toHaveValue('-99.9862');
  await expect(pin(page)).toBeFocused();

  await page.getByRole('button', { name: 'Remove the marker' }).press('Enter');
  await expect(pin(page)).toHaveCount(0);
  await expect(lat(page)).toHaveValue('');
  await expect(lng(page)).toHaveValue('');
  const middle = page.getByRole('button', { name: 'Move the marker to the center' });
  await expect(middle).toBeFocused();
  await middle.press('Enter');
  await expect(pin(page)).toBeVisible();
  await expect(lat(page)).not.toHaveValue('');
});

test('the marker follows the fields, and leaves for a point off the map', async ({
  page,
}, testInfo) => {
  await openEditor(page, testInfo, '/edit/hartwell-feed-and-seed');
  await openPicker(page);
  await lat(page).fill('12');
  await expect(pin(page)).toHaveCount(0);
  await expect(page.getByText('aren’t a location on this map')).toBeVisible();
  await lat(page).fill('40.01');
  await lat(page).blur();
  await expect(page.getByText('The marker is at 40.01, -99.9862.')).toBeVisible();
  await expect(pin(page)).toBeInViewport();
});

test('a draft from before the page had an address does not remove the address', async ({
  page,
}, testInfo) => {
  await openEditor(page, testInfo, '/edit/luckys-diner');
  await page.getByLabel('Text', { exact: true }).fill('Changed in an old draft.');
  const key = 'gazetteer:draft:luckys-diner';
  await expect
    .poll(() => page.evaluate(`localStorage.getItem('${key}') ?? ''`))
    .toContain('old draft');
  page.on('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await page.evaluate(`{
    const draft = JSON.parse(localStorage.getItem('${key}'));
    for (const name of Object.keys(draft.fields))
      if (name.startsWith('address_')) delete draft.fields[name];
    localStorage.setItem('${key}', JSON.stringify(draft));
  }`);
  await page.reload();
  await page.getByRole('button', { name: 'Restore my changes' }).click();
  await expect(page.getByLabel('Text', { exact: true })).toHaveValue('Changed in an old draft.');
  await expect(page.getByLabel('Street address')).toHaveValue('112 Hill Street');
});

for (const [label, values] of [
  ['Latitude', { lat: 'north', lng: '-99.9862' }],
  ['Longitude', { lat: '40.0035', lng: 'west' }],
] as const)
  test(`a problem leads to the ${label.toLowerCase()}, also while the map loads`, async ({
    page,
  }, testInfo) => {
    await openEditor(page, testInfo, '/edit/hartwell-feed-and-seed');
    // The map comes only after the link, so it grows above the field that has the focus.
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\/assets\/map-library-/, async (route) => {
      await released;
      await route.continue();
    });
    await lat(page).fill(values.lat);
    await lng(page).fill(values.lng);
    await page.getByRole('button', { name: 'Preview' }).click();
    const field = page.getByLabel(label, { exact: true });
    const name = page.locator('label', { hasText: label });
    await page.getByRole('alert').getByRole('link').press('Enter');
    await expect(field).toBeFocused();
    await expect(name).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.map-picker-actions')).toHaveCount(0);

    release();
    await expect(page.locator('[data-picker][data-ready]')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.map-picker-actions')).toBeVisible();
    await expect(field).toBeFocused();
    await expect(field).toBeInViewport({ ratio: 1 });
    await expect(name).toBeInViewport({ ratio: 1 });
  });

test('a double click does not zoom, because each press moves the marker', async ({
  page,
}, testInfo) => {
  await openEditor(page, testInfo, '/edit/hartwell-feed-and-seed');
  await openPicker(page);
  const canvas = page.locator('.map-canvas');
  const box = (await canvas.boundingBox())!;
  const at = { x: box.width / 2 + 70, y: box.height / 2 + 50 };
  await canvas.dblclick({ position: at });
  await page.waitForTimeout(600);
  // The tip of the pin stands where the press was, so the map did not move under it.
  const marker = (await pin(page).boundingBox())!;
  expect(Math.abs(marker.x + marker.width / 2 - box.x - at.x)).toBeLessThan(4);
});

test('a restored draft moves the marker', async ({ page }, testInfo) => {
  await openEditor(page, testInfo, '/edit/anytown-water-tower');
  await openPicker(page);
  await pressFromMiddle(page, 80, 50);
  const moved = await lat(page).inputValue();
  expect(moved).not.toBe('40.0072');
  await page.getByLabel('Street address').fill('1 Tower Road');
  await expect
    .poll(() => page.evaluate(`localStorage.getItem('gazetteer:draft:anytown-water-tower') ?? ''`))
    .toContain('1 Tower Road');

  page.on('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await expect(lat(page)).toHaveValue('40.0072');
  await openPicker(page);
  await page.getByRole('button', { name: 'Restore my changes' }).click();
  await expect(page.getByLabel('Street address')).toHaveValue('1 Tower Road');
  await expect(page.getByText(`The marker is at ${moved},`)).toBeVisible();
});

test('a browser without WebGL keeps the two fields and shows no empty map', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    const canvas = (globalThis as unknown as { HTMLCanvasElement: { prototype: object } })
      .HTMLCanvasElement;
    Object.assign(canvas.prototype, { getContext: () => null });
  });
  await openEditor(page, testInfo, '/edit/hartwell-feed-and-seed');
  await expect(page.locator('.map-picker')).toBeHidden();
  await expect(lat(page)).toHaveValue('40.0035');
});
