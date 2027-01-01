import { expect, test } from '@playwright/test';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { expectAccessible, expectNoOverflow } from './checks.js';
import { png, signIn, textBox as box, uniqueSlug } from './helpers.js';

// The visual editor (decision 0037). The unit tests check that it changes only the block that its
// author changed. These check the page around it: the text box stays the truth, whoever writes.

const visual = (page: Page) => page.getByRole('textbox', { name: 'Text', exact: true });
const tools = (page: Page) => page.getByRole('toolbar', { name: 'Tools for the text' });
const tool = (page: Page, name: string) => tools(page).getByRole('button', { name, exact: true });
const mode = (page: Page, name: 'Visual' | 'Markdown') =>
  page.getByRole('group', { name: 'How to write' }).getByRole('button', { name });
const dialog = (page: Page) => page.getByRole('dialog');

/** What the functions that run in the browser use. The types of this package are the Worker's. */
interface BrowserElement {
  value: string;
  focus: () => void;
  dispatchEvent: (event: unknown) => void;
  naturalWidth: number;
  getBoundingClientRect: () => { width: number; height: number; top: number };
}
type SetSelection = (start: number, end: number) => void;
interface TextNode {
  textContent: string;
}
interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}
interface ToolbarElement {
  scrollWidth: number;
  clientWidth: number;
  getBoundingClientRect: () => Box;
  querySelectorAll: (path: string) => Iterable<{
    hidden: boolean;
    title: string;
    textContent: string;
    getBoundingClientRect: () => Box;
  }>;
}
interface PhoneWindow {
  innerWidth: number;
  innerHeight: number;
  scrollY: number;
  visualViewport: { height: number; offsetTop: number; dispatchEvent: (event: Event) => void };
  document: {
    querySelector: (path: string) => { getBoundingClientRect: () => Box };
    getSelection: () => {
      getRangeAt: (index: number) => {
        getClientRects: () => Box[];
        startContainer: { getBoundingClientRect?: () => Box };
      };
    };
  };
}
interface Browser {
  document: {
    createTreeWalker: (root: unknown, show: number) => { nextNode: () => TextNode | null };
    getSelection: () => { collapse: (node: TextNode, offset: number) => void };
  };
  DataTransfer: new () => { setData: (type: string, value: string) => void };
  ClipboardEvent: new (type: string, options: object) => unknown;
  ErrorEvent: new (type: string, options: object) => never;
}

/** What goes wrong on the page without anyone seeing it. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(String(error)));
  // The page warns before it discards unsaved changes.
  page.on('dialog', (warning) => void warning.accept());
  return problems;
}

async function openVisual(page: Page, slug: string, markdown = ''): Promise<string[]> {
  const problems = watch(page);
  await signIn(page, 'alum88@anytown.example', `/edit/${slug}`);
  if (markdown) {
    await mode(page, 'Markdown').click();
    await box(page).fill(markdown);
    await mode(page, 'Visual').click();
  }
  await expect(box(page)).toBeHidden();
  await expect(visual(page)).toBeVisible();
  return problems;
}

/** Puts the cursor right after these words, as a click there does. */
async function cursorAfter(page: Page, words: string) {
  await visual(page).evaluate((element, after) => {
    const { document } = globalThis as unknown as Browser;
    const walker = document.createTreeWalker(element, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent.indexOf(after);
      if (at < 0) continue;
      (element as unknown as BrowserElement).focus();
      document.getSelection().collapse(node, at + after.length);
      return;
    }
    throw new Error(`Not in the text: ${after}`);
  }, words);
  // The browser tells the editor about the selection a moment later.
  await page.waitForTimeout(50);
}

/** Pastes as a browser does, with what another program put on the clipboard. */
const paste = (page: Page, data: Record<string, string>) =>
  visual(page).evaluate((element, entries) => {
    const { ClipboardEvent, DataTransfer } = globalThis as unknown as Browser;
    const clipboardData = new DataTransfer();
    for (const [type, value] of Object.entries(entries)) clipboardData.setData(type, value);
    (element as unknown as BrowserElement).dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    );
  }, data);

test('someone writes without Markdown, and the page stays Markdown', async ({ page }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'visual');
  const problems = await openVisual(page, slug);
  await visual(page).click();
  await tool(page, 'Heading').click();
  await expect(tool(page, 'Heading')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.type('The tower');
  await page.keyboard.press('Enter');
  await page.keyboard.type('It is ');
  await tool(page, 'Bold').click();
  await page.keyboard.type('plaid');
  await tool(page, 'Bold').click();
  await page.keyboard.type(' and 5*3 m tall.');
  await page.keyboard.press('Enter');
  await tool(page, 'List').click();
  await page.keyboard.type('Red');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Green');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await tool(page, 'Quote').click();
  await page.keyboard.type('Nobody knows why.');
  const written =
    '## The tower\n\nIt is **plaid** and 5\\*3 m tall.\n\n- Red\n- Green\n\n> Nobody knows why.';
  await expect(box(page)).toHaveValue(written);

  // Undo with the keys goes back to where it started, and redo comes back.
  for (let i = 0; i < 40 && (await box(page).inputValue()) !== ''; i++)
    await page.keyboard.press('ControlOrMeta+z');
  await expect(box(page)).toHaveValue('');
  await expect(tool(page, 'Undo')).toHaveAttribute('aria-disabled', 'true');
  for (let i = 0; i < 40 && (await box(page).inputValue()) !== written; i++)
    await tool(page, 'Redo').click();
  await expect(box(page)).toHaveValue(written);

  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  await expect(page.getByRole('heading', { name: 'The tower', level: 2 })).toBeVisible();
  await expect(page.locator('main strong', { hasText: 'plaid' })).toBeVisible();
  expect(problems).toEqual([]);
});

const MESSY =
  'Title\n===\n\n*   one\n*   two\n\n\n\n|a|b|\n|-|-|\n|1|2|\n\n<!-- for editors -->\n\nThe __end__.  \n';

test('only the changed block changes', async ({ page }, testInfo) => {
  await openVisual(page, uniqueSlug(testInfo, 'switch'), MESSY);
  // Back and forth without a change makes no difference, also not in a space.
  await mode(page, 'Markdown').click();
  await expect(box(page)).toBeVisible();
  await expect(box(page)).toHaveValue(MESSY);
  await mode(page, 'Visual').click();
  await expect(visual(page)).toBeVisible();
  await expect(box(page)).toHaveValue(MESSY);

  await cursorAfter(page, 'two');
  await page.keyboard.type(' more');
  const changed = MESSY.replace('two', 'two more').replace('*   one\n*   two', '* one\n* two');
  await expect(box(page)).toHaveValue(changed);
  // The text box has the cursor where the visual text had it.
  await mode(page, 'Markdown').click();
  await expect(box(page)).toBeFocused();
  await page.keyboard.type('!');
  await expect(box(page)).toHaveValue(changed.replace('two more', 'two more!'));
  await mode(page, 'Visual').click();
  await expect(visual(page)).toBeFocused();
  await page.keyboard.type('?');
  await expect(box(page)).toHaveValue(/two more!\?/);
});

test('the visual editor opens by itself, and a choice of Markdown stays on the device', async ({
  page,
}) => {
  const loaded: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/assets/visual-')) loaded.push(request.url());
  });
  await signIn(page, 'alum88@anytown.example', '/edit/founders-park');
  await expect(box(page)).toBeHidden();
  await expect(visual(page)).toBeVisible();
  await expect(mode(page, 'Visual')).toHaveAttribute('aria-pressed', 'true');
  // It takes no focus and moves nothing.
  await expect(page.locator('body')).toBeFocused();
  expect(await page.evaluate('scrollY')).toBe(0);

  await mode(page, 'Markdown').click();
  await expect(box(page)).toBeVisible();
  loaded.length = 0;
  await page.goto('/edit/pratts-grist-mill');
  await expect(mode(page, 'Markdown')).toHaveAttribute('aria-pressed', 'true');
  await page.waitForLoadState('networkidle');
  await expect(box(page)).toBeVisible();
  expect(loaded).toEqual([]);
  await mode(page, 'Visual').click();
  await expect(visual(page)).toBeVisible();
  await page.reload();
  await expect(box(page)).toBeHidden();
  await expect(visual(page)).toBeVisible();
});

/** Holds the script of the visual editor back, as a slow connection does. */
async function holdScript(page: Page): Promise<() => void> {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/assets/visual-*', async (route) => {
    await held;
    await route.continue();
  });
  return release;
}
const scrollToMiddle = (place: Locator) =>
  place.evaluate((element) =>
    (element as unknown as { scrollIntoView: (options: object) => void }).scrollIntoView({
      block: 'center',
    }),
  );
const topOf = async (field: Locator) => Math.round((await field.boundingBox())?.y ?? NaN);

test('on a slow connection, nobody who already writes is interrupted', async ({
  page,
}, testInfo) => {
  const release = await holdScript(page);
  await signIn(page, 'alum88@anytown.example', `/edit/${uniqueSlug(testInfo, 'slow')}`);
  await box(page).click();
  await page.keyboard.type('First words');
  const before = await topOf(box(page));
  await expect(page.getByText('Opening the visual editor…')).toBeVisible();
  release();
  for (const letter of ' and more words') await page.keyboard.type(letter, { delay: 20 });
  await expect(page.getByText('The visual editor is ready.')).toBeVisible();
  await page.keyboard.type('!');
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue('First words and more words!');
  // The messages above the field don't push it away from the author.
  expect(await topOf(box(page))).toBe(before);

  await mode(page, 'Visual').click();
  await expect(visual(page)).toBeFocused();
  await page.keyboard.type('?');
  await expect(box(page)).toHaveValue('First words and more words!?');
});

test('on a slow connection, the cursor and the page stay where they are', async ({
  page,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'place');
  await openVisual(page, slug, 'One. Two.\n\nThree.\n');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  const release = await holdScript(page);

  // Someone who is only in the text box goes on at the same place of the visual text.
  await page.goto(`/edit/${slug}`);
  await box(page).evaluate((field) => {
    const text = field as unknown as { focus: () => void; setSelectionRange: SetSelection };
    text.focus();
    text.setSelectionRange(4, 4);
  });
  release();
  await expect(visual(page)).toBeFocused();
  await page.keyboard.type('X');
  await expect(box(page)).toHaveValue('One.X Two.\n\nThree.\n');

  // Someone in a field below the text sees it where it was.
  await page.unroute('**/assets/visual-*');
  const releaseAgain = await holdScript(page);
  await page.goto(`/edit/${slug}`);
  const title = page.getByLabel('Title');
  await title.focus();
  await scrollToMiddle(title);
  const before = await topOf(title);
  releaseAgain();
  await expect(box(page)).toBeHidden();
  await expect(title).toBeFocused();
  expect(Math.abs((await topOf(title)) - before)).toBeLessThanOrEqual(1);
});

test('a text that the editor can’t keep stays in Markdown', async ({ page }, testInfo) => {
  watch(page);
  await signIn(page, 'alum88@anytown.example', `/edit/${uniqueSlug(testInfo, 'odd')}`);
  const odd = '| a | b |\n|---|---|\n| 1 | 2 | 3 |\n';
  await mode(page, 'Markdown').click();
  await box(page).fill(odd);
  await mode(page, 'Visual').click();
  await expect(page.getByText(/can’t show something in this text/)).toBeVisible();
  await expect(box(page)).toBeVisible();
  await expect(box(page)).toHaveValue(odd);
  await expect(mode(page, 'Markdown')).toHaveAttribute('aria-pressed', 'true');
});

test('a failure leaves the author with all of the text', async ({ page }, testInfo) => {
  watch(page);
  await page.route('**/assets/visual-*', (route) => route.abort());
  await signIn(page, 'alum88@anytown.example', `/edit/${uniqueSlug(testInfo, 'fail')}`);
  await expect(page.getByText(/The visual editor didn’t load/)).toBeVisible();
  await box(page).fill('My words.');
  await expect(box(page)).toHaveValue('My words.');

  // An error while someone writes.
  await page.unroute('**/assets/visual-*');
  await page.reload();
  await expect(visual(page)).toBeVisible();
  await visual(page).click();
  await page.keyboard.type('More words.');
  await expect(box(page)).toHaveValue('More words.');
  const script = (await page.locator('form.editor').getAttribute('data-visual')) ?? '';
  await page.evaluate((filename) => {
    const { ErrorEvent } = globalThis as unknown as Browser;
    globalThis.dispatchEvent(new ErrorEvent('error', { filename }));
  }, new URL(script, page.url()).href);
  await expect(page.getByText(/The visual editor stopped working/)).toBeVisible();
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue('More words.');
});

test('the text box wins over the visual text', async ({ page }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'wins');
  await openVisual(page, slug, 'One.\n\nTwo.\n');
  await cursorAfter(page, 'Two');
  // Something writes into the field and tells nobody, as a browser does after a reload.
  await box(page).evaluate((field) => {
    (field as unknown as BrowserElement).value = 'New one.\n\nNew two.\n';
  });
  await page.keyboard.type('X');
  await expect(visual(page)).toContainText('New one.');
  await expect(box(page)).toHaveValue(/New one\./);
  await expect(box(page)).toHaveValue(/New two\./);
  await expect(box(page)).not.toHaveValue(/Two\./);
  // No undo leads back to the old text.
  for (let i = 0; i < 5; i++) await page.keyboard.press('ControlOrMeta+z');
  await expect(box(page)).toHaveValue('New one.\n\nNew two.\n');
});

test('a draft comes back into the visual text', async ({ page }, testInfo) => {
  const slug = uniqueSlug(testInfo, 'draft');
  await openVisual(page, slug);
  await page.getByLabel('Title').fill('A draft');
  await visual(page).click();
  await page.keyboard.type('Words that nobody published.');
  await page.waitForTimeout(1300);
  await page.goto(`/edit/${slug}`);
  await page.getByRole('button', { name: 'Restore my changes' }).click();
  await expect(visual(page)).toContainText('Words that nobody published.');
  await expect(box(page)).toHaveValue('Words that nobody published.');
  await cursorAfter(page, 'Words');
  await page.keyboard.type(' here');
  await expect(box(page)).toHaveValue('Words here that nobody published.');

  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.locator('.editor-preview')).toContainText('Words here that nobody published.');
  await expect(visual(page)).toContainText('Words here that nobody published.');
  await expect(box(page)).toHaveValue('Words here that nobody published.');
  await page.getByRole('button', { name: 'Reset changes' }).click();
  await expect(visual(page)).toBeVisible();
  await expect(visual(page)).toHaveText('');
  await expect(box(page)).toHaveValue('');
});

test('an edit of someone else comes together with the visual text', async ({
  page,
  browser,
}, testInfo) => {
  const slug = uniqueSlug(testInfo, 'together');
  await openVisual(page, slug, 'First part.\n\n*   Second part.\n\nThird part.\n');
  await page.getByLabel('Title').fill('Two at once');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(`/${slug}`);
  await page.goto(`/edit/${slug}`);
  await expect(visual(page)).toBeVisible();

  const context: BrowserContext = await browser.newContext({ javaScriptEnabled: false });
  const other = await context.newPage();
  await signIn(other, 'alum88@anytown.example', `/edit/${slug}`);
  await box(other).fill('First part, by someone else.\n\n*   Second part.\n\nThird part.\n');
  await other.getByRole('button', { name: 'Publish' }).click();
  await expect(other).toHaveURL(`/${slug}`);
  await context.close();

  await cursorAfter(page, 'Third part');
  await page.keyboard.type(' by me');
  await page.getByRole('button', { name: 'Publish' }).click();
  const merged = 'First part, by someone else.\n\n*   Second part.\n\nThird part by me.\n';
  // The site puts the two together, and shows the result before it publishes it or right away.
  if (await page.locator('form.editor').count()) {
    await expect(visual(page)).toContainText('First part, by someone else.');
    await expect(box(page)).toHaveValue(merged);
    await page.getByRole('button', { name: 'Publish' }).click();
  }
  await expect(page).toHaveURL(`/${slug}`);
  await expect(page.locator('main')).toContainText('First part, by someone else.');
  await expect(page.locator('main')).toContainText('Third part by me.');
});

test('references work from the tools, the text and the list', async ({ page }, testInfo) => {
  const problems = await openVisual(page, uniqueSlug(testInfo, 'reference'), 'It is plaid. Why?\n');
  await cursorAfter(page, 'plaid.');
  await tool(page, 'Add a reference').click();
  await expect(dialog(page)).toHaveAccessibleDescription(/right where your cursor is/);
  await dialog(page).getByLabel('Where does the fact come from?').fill('Anytown Courier');
  await dialog(page).getByLabel('Date, if you know it').fill('July 1987');
  await dialog(page).getByRole('button', { name: 'Add reference' }).click();
  const added = 'It is plaid.[^1] Why?\n\n[^1]: Anytown Courier, July 1987.\n';
  await expect(box(page)).toHaveValue(added);
  await expect(page.getByText('You added reference 1.')).toBeVisible();
  const mark = visual(page).locator('.visual-reference');
  await expect(mark).toHaveText('[1]');

  // A tap selects the mark and opens nothing. The button next to it opens the form.
  await mark.click();
  await expect(dialog(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Change reference', exact: true }).click();
  await dialog(page).getByLabel('Where does the fact come from?').fill('The Courier');
  await dialog(page).getByRole('button', { name: 'Save reference' }).click();
  await expect(box(page)).toHaveValue(added.replace('Anytown Courier', 'The Courier'));

  await cursorAfter(page, 'Why?');
  await page.getByRole('button', { name: 'Use again: reference 1' }).click();
  await expect(box(page)).toHaveValue(/Why\?\[\^1\]\n/);
  await page.getByRole('button', { name: 'Find in text: reference 1' }).click();
  await expect(page.getByText(/^Mark \d of 2 of reference 1 is selected/)).toBeVisible();

  await page.getByRole('button', { name: 'Remove reference 1' }).click();
  await expect(box(page)).toHaveValue('It is plaid. Why?\n');
  await page.getByRole('button', { name: 'Undo removing reference 1' }).click();
  await expect(mark).toHaveCount(2);

  // Nobody sees the line of the reference, so a selection that holds it must not lose it.
  await page.keyboard.press('ControlOrMeta+End');
  await cursorAfter(page, 'Why');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Delete');
  await expect(box(page)).toHaveValue(/\[\^1\]: The Courier, July 1987\./);
  expect(problems).toEqual([]);
});

test('links to pages and websites are made, changed and removed', async ({ page }, testInfo) => {
  await openVisual(page, uniqueSlug(testInfo, 'link'), 'See the park today.\n');
  await cursorAfter(page, 'See the');
  // Two brackets ask for the page, as the tool does.
  await page.keyboard.type(' [[');
  await dialog(page).getByLabel('Page', { exact: true }).fill('Elm Park');
  await dialog(page).getByLabel('Words in the text').fill('big');
  await dialog(page).getByRole('button', { name: 'Add link' }).click();
  await expect(box(page)).toHaveValue('See the [[Elm Park|big]] park today.\n');
  await expect(visual(page)).toBeFocused();

  const link = visual(page).locator('.visual-wiki-link');
  await link.click();
  await expect(dialog(page)).toHaveCount(0);
  const change = page.getByRole('button', { name: 'Change link', exact: true });
  await change.click();
  await dialog(page).getByLabel('Words in the text').fill('large');
  await dialog(page).getByRole('button', { name: 'Save link' }).click();
  await expect(box(page)).toHaveValue('See the [[Elm Park|large]] park today.\n');
  await link.click();
  await change.click();
  await dialog(page).getByRole('button', { name: 'Remove link' }).click();
  await expect(box(page)).toHaveValue('See the large park today.\n');

  await cursorAfter(page, 'today');
  await page.keyboard.press('ControlOrMeta+Shift+ArrowLeft');
  await tool(page, 'Link to a website').click();
  const address = dialog(page).getByLabel('Web address');
  await address.fill('the park');
  await dialog(page).getByRole('button', { name: 'Add link' }).click();
  await expect(address).toHaveAccessibleDescription(/isn’t a web address/);
  await address.fill('www.park.example/a_b');
  await dialog(page).getByRole('button', { name: 'Add link' }).click();
  await expect(box(page)).toHaveValue(
    'See the large park [today](https://www.park.example/a_b).\n',
  );
  await cursorAfter(page, 'tod');
  await change.click();
  await dialog(page).getByRole('button', { name: 'Remove link' }).click();
  await expect(box(page)).toHaveValue('See the large park today.\n');

  await cursorAfter(page, 'today.');
  await page.keyboard.type(' https://x.example/a_b, and [[Oak');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(box(page)).toHaveValue(/<?https:\/\/x\.example\/a_b>?, and/);
});

test('a photo goes below the paragraph with the cursor', async ({ page }, testInfo) => {
  const problems = await openVisual(page, uniqueSlug(testInfo, 'photo'), 'First.\n\nSecond.\n');
  await cursorAfter(page, 'First.');
  await tool(page, 'Add a photo').click();
  await dialog(page).getByLabel('What does the photo show?').fill('A green wall');
  await dialog(page).getByLabel('I took this photo').check();
  await dialog(page)
    .getByLabel('The photo', { exact: true })
    .setInputFiles({ name: 'wall.png', mimeType: 'image/png', buffer: png(1200, 800) });
  await dialog(page).getByRole('button', { name: 'Upload photo' }).click();
  await expect(box(page)).toHaveValue(
    /^First\.\n\n!\[A green wall\]\(\/media\/[0-9a-f]{32}\)\n\nSecond\.\n$/,
  );
  const photo = visual(page).locator('.visual-photo');
  await expect(photo).toContainText('A green wall');
  await expect
    .poll(() =>
      photo.locator('img').evaluate((image) => (image as unknown as BrowserElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(box(page)).toHaveValue('First.\n\nSecond.\n');
  expect(problems).toEqual([]);
});

test('a table grows and shrinks', async ({ page }, testInfo) => {
  await openVisual(page, uniqueSlug(testInfo, 'table'), 'Hours\n');
  await cursorAfter(page, 'Hours');
  await tool(page, 'Add a table').click();
  await page.keyboard.type('Day');
  await expect(tool(page, 'Add a table')).toBeHidden();
  const rows = visual(page).locator('tr');
  await expect(rows).toHaveCount(3);
  await expect(tool(page, 'Remove row')).toHaveAttribute('aria-disabled', 'true');
  await tool(page, 'Add a row').click();
  await expect(rows).toHaveCount(4);
  await tool(page, 'Add a column').click();
  await expect(rows.first().locator('th')).toHaveCount(3);
  await tool(page, 'Remove column').click();
  await expect(rows.first().locator('th')).toHaveCount(2);
  await rows.nth(1).locator('td').first().click();
  await page.keyboard.type('Monday');
  await expect(box(page)).toHaveValue(/\| Monday +\|/);
  await rows.nth(2).locator('td').first().click();
  await tool(page, 'Remove row').click();
  await expect(rows).toHaveCount(3);
  await expect(box(page)).toHaveValue(/Monday/);
  await tool(page, 'Remove table').click();
  await expect(box(page)).toHaveValue('Hours\n');
});

test('pasted text becomes what the site can show', async ({ page }, testInfo) => {
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  const problems = await openVisual(page, uniqueSlug(testInfo, 'paste'));
  await visual(page).click();
  await paste(page, {
    'text/html': `<b style="font-weight:normal" id="docs-internal-guid-1"><h1>Big</h1><p><span style="font-weight:700">Bold</span><span> and </span><span style="font-style:italic">slanted</span></p><p><a href="https://x.example/">site</a> <a href="/other">here</a> <a href="javascript:alert(1)">bad</a></p><img src="https://elsewhere.example/a.png" onerror="window.pasted=1"><script>window.pasted=1</script><ul><li><p>one</p></li></ul></b>`,
    'text/plain': 'x',
  });
  await expect(box(page)).toHaveValue(
    '## Big\n\n**Bold** and *slanted*\n\n[site](https://x.example/) here bad\n\n- one',
  );
  expect(await page.evaluate(() => 'pasted' in globalThis)).toBe(false);
  expect(requests.filter((url) => url.includes('elsewhere'))).toEqual([]);

  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await expect(box(page)).toHaveValue('');
  await paste(page, { 'text/plain': '## Plan\n\n- [[Elm Park]]\n- **two**\n' });
  await expect(box(page)).toHaveValue('## Plan\n\n- [[Elm Park]]\n- **two**');
  await expect(visual(page).locator('.visual-wiki-link')).toHaveText('Elm Park');
  expect(problems).toEqual([]);
});

test('the keyboard reaches everything and gets out again', async ({ page }, testInfo) => {
  await openVisual(
    page,
    uniqueSlug(testInfo, 'keys'),
    '- one\n\n| a | b |\n|---|---|\n| 1 | 2 |\n',
  );
  await mode(page, 'Markdown').focus();
  await page.keyboard.press('Tab');
  await expect(tool(page, 'Heading')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(tool(page, 'Bold')).toBeFocused();
  await page.keyboard.press('End');
  await expect(tool(page, 'Redo')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(tool(page, 'Heading')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(visual(page)).toBeFocused();
  // Tab leaves a list and a table too.
  for (const words of ['one', '1']) {
    await cursorAfter(page, words);
    await page.keyboard.press('Tab');
    await expect(visual(page)).not.toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(visual(page)).toBeFocused();
  }
});

test('words from an input method arrive once', async ({ page }, testInfo) => {
  await openVisual(page, uniqueSlug(testInfo, 'compose'), 'Start. End.\n');
  await cursorAfter(page, 'Start.');
  const client = await page.context().newCDPSession(page);
  for (const text of ['k', 'か', 'かき'])
    await client.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  await client.send('Input.insertText', { text: '柿' });
  await expect(box(page)).toHaveValue('Start.柿 End.\n');
  await page.waitForTimeout(600);
  await expect(box(page)).toHaveValue('Start.柿 End.\n');
});

const ALL_TOOLS =
  '## A heading\n\nSee [[Elm Park]].[^1]\n\n| a | b |\n|---|---|\n| Flood | 2 |\n\n[^1]: A sign.\n';

for (const [width, rows, isIconOnly] of [
  [320, 3, true],
  [375, 2, true],
  [1280, 3, false],
] as const)
  test(`all tools show at ${width} pixels, also in a table`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 700 });
    await openVisual(page, uniqueSlug(testInfo, `tools-${width}`), ALL_TOOLS);
    const measure = () =>
      tools(page).evaluate((element) => {
        const bar = element as unknown as ToolbarElement;
        const edge = bar.getBoundingClientRect();
        const all = [...bar.querySelectorAll('button')].filter((one) => !one.hidden);
        return {
          height: edge.height,
          rest: bar.scrollWidth - bar.clientWidth,
          buttons: all.map((one) => {
            const { top, left, right, width, height } = one.getBoundingClientRect();
            const isInside = left >= edge.left && right <= edge.right;
            return { name: one.textContent, title: one.title, top, width, height, isInside };
          }),
        };
      });
    const heights: number[] = [];
    for (const [words, first, count] of [
      ['See', 'Heading', 14],
      ['Flood', 'Bold', 13],
    ] as const) {
      await cursorAfter(page, words);
      await expect(tools(page).getByRole('button')).toHaveCount(count);
      const { height, rest, buttons } = await measure();
      heights.push(height);
      expect(rest).toBe(0);
      expect(buttons[0]?.name).toBe(first);
      expect(new Set(buttons.map(({ top }) => top)).size).toBeLessThanOrEqual(rows);
      for (const button of buttons) {
        expect(button.width, button.name).toBeGreaterThanOrEqual(44);
        expect(button.height, button.name).toBeGreaterThanOrEqual(44);
        expect(button.isInside, button.name).toBe(true);
        expect(button.title).toBe(isIconOnly ? button.name : '');
      }
    }
    // The text stays where it is when the cursor goes into the table.
    expect(heights[1]).toBe(heights[0]);
    await visual(page).locator('.visual-wiki-link').click();
    await expect(page.getByRole('button', { name: 'Change link', exact: true })).toBeVisible();
    await expectNoOverflow(page, 'the visual editor');
    await expectAccessible(page, 'the visual editor');
  });

test('a tool that goes away with the table gives the focus to one that stays', async ({
  page,
}, testInfo) => {
  await openVisual(page, uniqueSlug(testInfo, 'focus'), ALL_TOOLS);
  await cursorAfter(page, 'See');
  await tool(page, 'Quote').focus();
  await cursorAfter(page, 'Flood');
  await page.keyboard.press('Shift+Tab');
  await expect(tool(page, 'Bold')).toBeFocused();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 660 }, hasTouch: true, isMobile: true });

  const LINES = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the text.`).join('\n\n');

  /**
   * A phone with a keyboard of this height. Only `visualViewport` knows about it. `offset` is how
   * far an iPhone moves the page behind the screen.
   */
  const openKeyboard = (page: Page, height: number, offset = 0) =>
    page.evaluate(
      ([keyboard, moved]) => {
        const { visualViewport: screen, innerHeight } = globalThis as unknown as PhoneWindow;
        screen.height = innerHeight - keyboard;
        screen.offsetTop = moved;
        for (const type of ['resize', 'scroll']) screen.dispatchEvent(new Event(type));
      },
      [height, offset] as const,
    );

  /** Where the toolbar and the cursor are on the screen, and what of it still shows. */
  const places = (page: Page) =>
    page.evaluate(() => {
      const { document, visualViewport: screen, scrollY } = globalThis as unknown as PhoneWindow;
      const bar = document.querySelector('.visual-toolbar').getBoundingClientRect();
      const range = document.getSelection().getRangeAt(0);
      const line = range.getClientRects()[0] ?? range.startContainer.getBoundingClientRect?.();
      return {
        scrolled: Math.round(scrollY),
        toolbar: Math.round(bar.top - screen.offsetTop),
        belowToolbar: (line?.top ?? NaN) - bar.bottom,
        aboveKeyboard: screen.offsetTop + screen.height - (line?.bottom ?? NaN),
      };
    });
  const expectInView = (page: Page, name: string) =>
    expect
      .poll(async () => {
        const { toolbar, belowToolbar, aboveKeyboard } = await places(page);
        return Math.abs(toolbar) <= 1 && belowToolbar >= 0 && aboveKeyboard >= 0
          ? 'in view'
          : { toolbar, belowToolbar, aboveKeyboard };
      }, name)
      .toBe('in view');
  /** Waits for what the editor does after the screen is at rest. */
  const settled = async (page: Page) => {
    await page.waitForTimeout(1600);
    return places(page);
  };

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      const { innerWidth: width, innerHeight: height } = globalThis as unknown as PhoneWindow;
      const screen = { width, height, offsetTop: 0, offsetLeft: 0, scale: 1 };
      Object.defineProperty(globalThis, 'visualViewport', {
        value: Object.assign(new EventTarget(), screen),
      });
    });
  });

  /** Opens a long text that nobody was in yet, with this line in the middle of the screen. */
  const openAt = async (page: Page, slug: string, line: number, block = 'center') => {
    await openVisual(page, slug, LINES);
    await page.evaluate('document.activeElement.blur()');
    await page.waitForTimeout(100);
    const words = visual(page).getByText(`Line ${line} of the text.`, { exact: true });
    await words.evaluate(
      (element, place) =>
        (element as unknown as { scrollIntoView: (options: object) => void }).scrollIntoView({
          block: place,
        }),
      block,
    );
    return words;
  };

  for (const offset of [0, 90])
    test(`a tap brings the toolbar to the top, with the page moved by ${offset}`, async ({
      page,
    }, testInfo) => {
      const first = await openAt(page, uniqueSlug(testInfo, `tap-${offset}`), 2, 'end');
      await first.tap();
      // Before the keyboard is there, and again after it.
      await expectInView(page, 'early in the text, at once');
      await openKeyboard(page, 300, offset);
      await expectInView(page, 'early in the text');

      await page.evaluate('document.activeElement.blur()');
      await openKeyboard(page, 0);
      const far = visual(page).getByText('Line 40 of the text.', { exact: true });
      await far.evaluate((element) =>
        (element as unknown as { scrollIntoView: (options: object) => void }).scrollIntoView({
          block: 'end',
        }),
      );
      await far.tap();
      await openKeyboard(page, 300, offset);
      await expectInView(page, 'far down');
    });

  test('the cursor stays in view while someone writes', async ({ page }, testInfo) => {
    await (await openAt(page, uniqueSlug(testInfo, 'write'), 30)).tap();
    await openKeyboard(page, 300, 90);
    await settled(page);
    await page.keyboard.press('End');
    for (let i = 0; i < 9; i++) {
      await page.keyboard.press('Enter');
      await page.keyboard.type('More words');
      await expectInView(page, `after Enter ${i + 1}`);
    }
    await page.keyboard.type(' and more words that fill a few lines of the phone'.repeat(4));
    await expectInView(page, 'after a long line');
    for (const key of ['ArrowUp', 'ArrowDown']) {
      for (let i = 0; i < 25; i++) await page.keyboard.press(key);
      await expectInView(page, `after ${key}`);
    }
    await page.keyboard.press('ControlOrMeta+z');
    await expectInView(page, 'after an undo');
    await tool(page, 'Heading').tap();
    await expectInView(page, 'after a tool');
  });

  test('whoever scrolls away stays there', async ({ page }, testInfo) => {
    await (await openAt(page, uniqueSlug(testInfo, 'scroll'), 20)).tap();
    await openKeyboard(page, 300);
    const { scrolled } = await settled(page);
    await page.mouse.move(180, 250);
    await page.mouse.wheel(0, 900);
    await expect.poll(async () => (await places(page)).scrolled).toBeGreaterThan(scrolled + 800);
    const after = await settled(page);
    expect(after.scrolled).toBeGreaterThan(scrolled + 800);
    // The toolbar stays there too.
    expect(after.toolbar).toBe(0);
  });

  test('a form leads back to the same place', async ({ page }, testInfo) => {
    await (await openAt(page, uniqueSlug(testInfo, 'forms'), 30)).tap();
    await openKeyboard(page, 300);
    for (const button of ['Cancel', 'Add reference']) {
      const { scrolled } = await settled(page);
      await tool(page, 'Add a reference').tap();
      await dialog(page).getByLabel('Where does the fact come from?').fill('A sign');
      // As an iPhone does for the field of a form.
      await page.evaluate('window.scrollBy(0, 700)');
      await dialog(page).getByRole('button', { name: button }).tap();
      await expect(dialog(page)).toHaveCount(0);
      await expectInView(page, button);
      const moved = (await settled(page)).scrolled - scrolled;
      // The new mark makes its line a bit taller.
      expect(Math.abs(moved)).toBeLessThanOrEqual(button === 'Cancel' ? 0 : 30);
      // The cursor is in the text again, and not only the focus.
      await page.keyboard.type(`after ${button}`);
      await expect(box(page)).toHaveValue(new RegExp(`after ${button}`));
    }
  });

  test('the page jumps for whoever asked for less motion', async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const first = await openAt(page, uniqueSlug(testInfo, 'motion'), 2, 'end');
    await page.evaluate(`{
      const scrollBy = window.scrollBy.bind(window);
      window.motions = [];
      window.scrollBy = (options) => { window.motions.push(options.behavior); scrollBy(options); };
    }`);
    await first.tap();
    await expectInView(page, 'after a tap');
    expect(await page.evaluate('[...new Set(window.motions)]')).toEqual(['instant']);
  });

  test('the toolbar makes room if the screen has too little', async ({ page }, testInfo) => {
    await (await openAt(page, uniqueSlug(testInfo, 'room'), 30)).tap();
    await openKeyboard(page, 520);
    const { toolbar, belowToolbar, aboveKeyboard } = await settled(page);
    expect(toolbar).toBeLessThan(-100);
    expect(belowToolbar).toBeGreaterThan(0);
    expect(aboveKeyboard).toBeGreaterThan(0);
  });
});

test('a click on a wide screen moves nothing', async ({ page }, testInfo) => {
  await openVisual(page, uniqueSlug(testInfo, 'wide'), 'One.\n\nTwo.\n');
  await page.evaluate('document.activeElement.blur()');
  const words = visual(page).getByText('One.');
  // With the toolbar in the middle of the screen, there would be something to scroll.
  await scrollToMiddle(words);
  const before = await page.evaluate('scrollY');
  await words.click();
  await page.waitForTimeout(400);
  expect(await page.evaluate('scrollY')).toBe(before);
});

// What can go wrong between the visual editor and the rest of the page.

/** Presses these in one go, faster than the editor opens. */
const pressFast = (page: Page, names: string[]) =>
  page.evaluate((all) => {
    const { document } = globalThis as unknown as {
      document: {
        querySelectorAll: (path: string) => { textContent: string; click: () => void }[];
      };
    };
    for (const name of all)
      for (const button of document.querySelectorAll('.text-modes button'))
        if (button.textContent === name) button.click();
  }, names);

test('fast presses on the switch leave one editor, or none', async ({ page }, testInfo) => {
  watch(page);
  await signIn(page, 'alum88@anytown.example', `/edit/${uniqueSlug(testInfo, 'fast')}`);
  await mode(page, 'Markdown').click();
  await box(page).fill('My [[words.\n');
  for (const names of [
    ['Visual', 'Visual'],
    ['Visual', 'Markdown', 'Visual'],
    ['Visual', 'Visual', 'Markdown', 'Visual', 'Visual'],
  ]) {
    await pressFast(page, names);
    await page.waitForTimeout(500);
    await expect(visual(page)).toHaveCount(1);
    await expect(tools(page)).toHaveCount(1);
    await visual(page).click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('x');
    await expect(box(page)).toHaveValue(/words\.x/);
    await mode(page, 'Markdown').click();
    await expect(visual(page)).toHaveCount(1);
    await expect(box(page)).toBeVisible();
    await box(page).fill('My [[words.\n');
  }
  // Someone who goes back to Markdown while it opens writes there, and nothing changes the text.
  await pressFast(page, ['Visual', 'Markdown']);
  await box(page).fill('Odd [[Elm Park]] text  \n* a\n');
  await page.waitForTimeout(500);
  await expect(box(page)).toBeVisible();
  await expect(page.locator('.visual-page')).toHaveCount(0);
  await expect(box(page)).toHaveValue('Odd [[Elm Park]] text  \n* a\n');
});

test('the keyboard changes a link to a page', async ({ page }, testInfo) => {
  await openVisual(page, uniqueSlug(testInfo, 'keylink'), 'See [[Elm Park|the park]] today.\n');
  const change = page.getByRole('button', { name: 'Change link', exact: true });
  for (const key of ['ArrowRight', 'Shift+ArrowRight']) {
    await cursorAfter(page, 'See ');
    await page.keyboard.press(key);
    await expect(change, key).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(dialog(page).getByLabel('Page', { exact: true })).toHaveValue('Elm Park');
    await expect(dialog(page).getByLabel('Words in the text')).toHaveValue('the park');
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(box(page)).toHaveValue('See [[Elm Park|the park]] today.\n');
  }
  await cursorAfter(page, 'See ');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Tab');
  await expect(change).toBeFocused();
  await page.keyboard.press('Enter');
  await dialog(page).getByRole('button', { name: 'Remove link' }).click();
  await expect(box(page)).toHaveValue('See the park today.\n');
});

test('a selection that ends in code loses nothing', async ({ page }, testInfo) => {
  const text = 'Words\n\n```\ncode\n```\n\nSome `inline code` here.\n';
  await openVisual(page, uniqueSlug(testInfo, 'code'), text);
  await cursorAfter(page, 'Wor');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(tool(page, 'Link to a page')).toHaveAttribute('aria-disabled', 'true');
  await expect(tool(page, 'Link to a website')).toHaveAttribute('aria-disabled', 'true');
  await tool(page, 'Add a reference').click();
  await dialog(page).getByLabel('Where does the fact come from?').fill('A sign');
  await dialog(page).getByRole('button', { name: 'Add reference' }).click();
  await expect(visual(page)).toBeVisible();
  await expect(box(page)).toHaveValue(`${text.trim()}[^1]\n\n[^1]: A sign.\n`);

  // In code of a line, two brackets and an address are words, and a mark goes after it.
  await cursorAfter(page, 'inline');
  await page.keyboard.type('[[ https://x.example ');
  await expect(dialog(page)).toHaveCount(0);
  await expect(box(page)).toHaveValue(/`inline\[\[ https:\/\/x\.example {2}code` here/);
  await page.getByRole('button', { name: 'Use again: reference 1' }).click();
  await expect(box(page)).toHaveValue(/`inline\[\[ https:\/\/x\.example {2}code`\[\^1\] here/);
});

test('a form changes nothing if the text changed behind it', async ({ page }, testInfo) => {
  await openVisual(page, uniqueSlug(testInfo, 'stale'), 'See [[Elm Park]] today.\n');
  const change = page.getByRole('button', { name: 'Change link', exact: true });
  for (const button of ['Save link', 'Remove link']) {
    await visual(page).locator('.visual-wiki-link').click();
    await change.click();
    await dialog(page).getByLabel('Words in the text').fill('the park');
    const other = `Another [[Elm Park]] text for ${button}.\n`;
    await box(page).evaluate((field, value) => {
      (field as unknown as BrowserElement).value = value;
    }, other);
    await dialog(page).getByRole('button', { name: button }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(visual(page)).toContainText('Another Elm Park text');
    await expect(box(page)).toHaveValue(other);
    await expect(page.getByText(/Your text changed while the form was open/)).toBeVisible();
  }
});

test('references work on an empty page, and with any spelling of a label', async ({
  page,
}, testInfo) => {
  await openVisual(page, uniqueSlug(testInfo, 'labels'));
  await tool(page, 'Add a reference').click();
  await expect(dialog(page)).toHaveAccessibleDescription(/at the end of your text/);
  await dialog(page).getByLabel('Where does the fact come from?').fill('A sign');
  await dialog(page).getByRole('button', { name: 'Add reference' }).click();
  await expect(box(page)).toHaveValue('[^1]\n\n[^1]: A sign.');

  await mode(page, 'Markdown').click();
  await mode(page, 'Markdown').click();
  await box(page).fill('One.[^Note] Two.[^note]\n\n[^note]: The Courier.\n\nThree. Four.\n');
  await mode(page, 'Visual').click();
  await visual(page).locator('.visual-reference').last().click();
  await page.getByRole('button', { name: 'Change reference', exact: true }).click();
  await expect(dialog(page)).toHaveAccessibleName('Change reference 1');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();

  // The references stand above the cursor, and it stays after the new mark.
  await cursorAfter(page, 'Three.');
  await tool(page, 'Add a reference').click();
  await dialog(page).getByLabel('Where does the fact come from?').fill('A sign');
  await dialog(page).getByRole('button', { name: 'Add reference' }).click();
  await expect(box(page)).toHaveValue(/Three\.\[\^1\] Four\./);
  await page.keyboard.type('x');
  await expect(box(page)).toHaveValue(/Three\.\[\^1\]x Four\./);
});

test('a message stays when the editor tidies the text', async ({ page }, testInfo) => {
  const text = '- a\n\nx\n\n- b\n\nA fact.[^1]\n\n[^1]: A sign.\n';
  await openVisual(page, uniqueSlug(testInfo, 'message'), text);
  // Without the line between them, the two lists would become one on the page.
  await cursorAfter(page, 'x');
  await page.keyboard.press('Backspace');
  await page.getByRole('button', { name: 'Remove reference 1' }).click();
  await page.waitForTimeout(700);
  const undo = page.getByRole('button', { name: /^Undo removing/ });
  await expect(undo).toBeVisible();
  await expect(undo).toBeFocused();
  await expect(box(page)).not.toHaveValue(/A sign/);
  await undo.click();
  await expect(box(page)).toHaveValue(/- a\s+\* b\n\nA fact\.\[\^1\]\n\n\[\^1\]: A sign\.\n$/);
  await expect(visual(page).getByRole('list')).toHaveCount(2);

  await paste(page, { 'text/html': '<p>Words <img src="https://x.example/a.png"></p>' });
  await page.waitForTimeout(700);
  await expect(page.getByText(/^Pictures can’t be pasted/)).toBeVisible();
});

test('an address becomes the link that readers see', async ({ page }, testInfo) => {
  await openVisual(page, uniqueSlug(testInfo, 'address'), 'Start\n');
  await cursorAfter(page, 'Start');
  await page.keyboard.type(' me@x.example');
  await expect(box(page)).toHaveValue('Start me@x.example\n');
  await expect(visual(page).locator('a')).toHaveAttribute('href', 'mailto:me@x.example');
  // Nothing stands in the way of someone who still writes.
  await expect(page.locator('.visual-change')).toBeHidden();
  await page.keyboard.type(' or www.x.exa');
  await page.waitForTimeout(600);
  await page.keyboard.type('mple.');
  await page.waitForTimeout(600);
  await expect(box(page)).toHaveValue('Start me@x.example or www.x.example.\n');
  await expect(visual(page).locator('a').last()).toHaveAttribute('href', 'http://www.x.example');
  await expect(page.getByText(/can look different on the page/)).toHaveCount(0);

  // An input method writes it in pieces.
  const client = await page.context().newCDPSession(page);
  await page.keyboard.type(' https://x.');
  for (const text of ['e', 'exam', 'example'])
    await client.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  await client.send('Input.insertText', { text: 'example' });
  await expect(visual(page).locator('a').last()).toHaveAttribute('href', 'https://x.example');
  await expect(box(page)).toHaveValue(/www\.x\.example\. https:\/\/x\.example\n$/);

  // A link to a page can't be a link to a website too, so it becomes its words.
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('See ');
  await paste(page, { 'text/plain': '[[Elm Park|the park]] now' });
  await page.keyboard.press('ControlOrMeta+a');
  await tool(page, 'Link to a website').click();
  await dialog(page).getByLabel('Web address').fill('https://x.example');
  await dialog(page).getByRole('button', { name: 'Add link' }).click();
  await expect(box(page)).toHaveValue('[See the park now](https://x.example)\n');
  await page.keyboard.press('ControlOrMeta+a');
  await tool(page, 'Bold').click();
  await expect(box(page)).toHaveValue('**[See the park now](https://x.example)**\n');
});
