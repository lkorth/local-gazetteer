import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

/**
 * The checks of usability and accessibility that every page has to pass. They are soft, so one
 * run reports the problems of all pages. Code for the browser is a string, because the types
 * here are not the browser's.
 */

/** The accessibility rules that depend on the stylesheet. The others depend on the markup. */
export const STYLE_RULES = ['color-contrast', 'link-in-text-block', 'target-size'];

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

/** Runs axe with every rule for WCAG 2.2 AA and its best practices, or with some rules only. */
export async function expectAccessible(page: Page, name: string, rules?: string[]) {
  const axe = new AxeBuilder({ page });
  const { violations } = await (rules ? axe.withRules(rules) : axe.withTags(TAGS)).analyze();
  const problems: string[] = [];
  for (const { id, nodes } of violations)
    for (const { target, failureSummary } of nodes) {
      const place = target.join(' ');
      // The cursor scrolls a wide table or code in the visual editor, where the whole text is one
      // field. Axe only looks for something inside the box that takes the focus.
      const isInField =
        id === 'scrollable-region-focusable' &&
        (await page.locator(`.visual-page :is(${place})`).count()) > 0;
      if (!isInField) problems.push(`${id}: ${place}: ${failureSummary}`);
    }
  expect.soft(problems, `${name}: accessibility problems`).toEqual([]);
}

/**
 * Names the elements that stick out, because the number of pixels alone explains nothing. Nobody
 * can scroll to what is past the left edge. The skip link waits there until it has the focus,
 * and the map cuts off what is outside it. The tables of the visual editor
 * are in boxes that scroll both ways by themselves.
 */
const OVERFLOW = `(() => {
  const { scrollWidth, clientWidth } = document.documentElement;
  const names = (test) => {
    const found = [...document.querySelectorAll('body *')]
      .filter((e) => e.checkVisibility() && test(e.getBoundingClientRect(), e))
      .map((e) => [e.tagName.toLowerCase(), ...e.classList].join('.'));
    return [...new Set(found)].slice(0, 8).join(', ');
  };
  const left = names((box, e) => box.left < -0.5 && !e.closest('.skip-link, .map-canvas, .visual-table'));
  const right = names((box, e) => box.right > clientWidth + 0.5 && !e.closest('.table-scroll, .visual-table, pre'));
  const dialog = document.querySelector('dialog[open]');
  return [
    ...(left ? ['past the left edge: ' + left] : []),
    ...(scrollWidth > clientWidth ? [scrollWidth - clientWidth + ' pixels wider than the screen: ' + right] : []),
    ...(dialog && dialog.scrollWidth > dialog.clientWidth ? ['the dialog scrolls sideways'] : []),
  ];
})()`;

/** Nothing makes the page scroll sideways, and nothing is out of reach. */
export async function expectNoOverflow(page: Page, name: string) {
  expect.soft(await page.evaluate(OVERFLOW), `${name}: sideways scrolling`).toEqual([]);
}

/**
 * One main heading, and no level left out on the way down. The headings in the visual editor have the
 * levels that the author gave them. The site lowers them when it shows the page.
 */
const HEADINGS = `(() => {
  const headings = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')]
    .filter((h) => h.checkVisibility() && !h.closest('.visual-page'))
    .map((h) => ({ level: Number(h.tagName[1]), text: h.textContent.trim() }));
  const problems = headings
    .filter((h, i) => h.level > (headings[i - 1]?.level ?? 0) + 1)
    .map((h) => 'h' + h.level + ' skips a level: ' + h.text);
  const main = headings.filter((h) => h.level === 1).length;
  return main === 1 ? problems : [...problems, main + ' main headings'];
})()`;

/** iOS zooms the page when a field with smaller text gets the focus. */
const SMALL_FIELDS = `[...document.querySelectorAll('input, select, textarea')]
  .filter((e) => !['hidden', 'checkbox', 'radio'].includes(e.type))
  .filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16)
  .map((e) => e.id || e.name)`;

/**
 * Short words that break over two lines, because a row squeezed them. A long word may break. A
 * hyphen, a dash or a slash ends a word, because a line can end there. An address and the end of a
 * link, which the source of a page can hold, don't count: a line can end inside them.
 */
const brokenWords = (inside: string) => `(() => {
  const broken = [];
  const range = document.createRange();
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const text = texts.currentNode;
    if (!text.parentElement.checkVisibility() || !text.parentElement.closest('${inside}')) continue;
    const words = text.data.replace(/\\S*(:\\/\\/|\\]\\(|\\]\\])\\S*/g, (address) => ' '.repeat(address.length));
    for (const { 0: word, index } of words.matchAll(/[^\\s/\u2013\u2014-]+/g)) {
      range.setStart(text, index);
      range.setEnd(text, index + word.length);
      const lines = new Set([...range.getClientRects()].map((box) => Math.round(box.top)));
      if (word.length <= 12 && lines.size > 1)
        broken.push(word + ' in ' + [text.parentElement.tagName.toLowerCase(), ...text.parentElement.classList].join('.'));
    }
  }
  return broken;
})()`;

/**
 * Text below the smallest size of decision 0011. The credit of the map can be smaller, because the
 * site has to show it and hardly anyone reads it.
 */
const SMALL_TEXT = `(() => {
  const small = new Set();
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const { data, parentElement: e } = texts.currentNode;
    const smallest = e.closest('.map-credit') ? 12 : 16;
    if (data.trim() && e.checkVisibility() && parseFloat(getComputedStyle(e).fontSize) < smallest)
      small.add([e.tagName.toLowerCase(), ...e.classList].join('.'));
  }
  return [...small];
})()`;

/** Movement that stays although the reader asked for less of it. */
const MOVING = `[...document.querySelectorAll('*')]
  .filter((e) => {
    const { transitionDuration, animationDuration, scrollBehavior } = getComputedStyle(e);
    const times = (transitionDuration + ',' + animationDuration).split(',');
    return times.some((time) => parseFloat(time) > 0) || scrollBehavior === 'smooth';
  })
  .map((e) => e.tagName.toLowerCase() + '.' + [...e.classList].join('.'))`;

/** Text that its box cuts off. The map has its own text. A box of one pixel is for screen readers. */
const CUT_OFF = `[...document.querySelectorAll('body *')]
  .filter((e) => /hidden|clip/.test(getComputedStyle(e).overflowY) && e.checkVisibility())
  .filter((e) => !e.closest('.map-canvas') && e.clientHeight > 1 && e.scrollHeight > e.clientHeight + 1)
  .map((e) => e.tagName.toLowerCase() + '.' + [...e.classList].join('.'))`;

/**
 * Links and buttons that something else lies on, so a click or a tap goes to that. An open list
 * of suggestions may cover what is below it, as may the button that goes with a selected link, and the bar about a missing connection stays at the
 * bottom of the screen. While a dialog is open, nothing outside it can be used.
 */
const COVERED = `(() => {
  const covered = [];
  const dialog = document.querySelector('dialog[open]');
  const boxes = [document.documentElement, ...document.querySelectorAll('.table-scroll, pre, dialog[open]')]
    .map((box) => [box, box.scrollLeft, box.scrollTop]);
  for (const e of (dialog ?? document).querySelectorAll('a[href], button:not(:disabled)')) {
    if (!e.checkVisibility({ visibilityProperty: true }) || e.closest('.skip-link')) continue;
    e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const box = e.getClientRects()[0];
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    if (top && !e.contains(top) && !top.contains(e) && !top.closest('.suggestions, .visual-change, .offline-bar'))
      covered.push(e.textContent.trim() + ' below ' + [top.tagName.toLowerCase(), ...top.classList].join('.'));
  }
  for (const [box, left, top] of boxes) box.scrollTo({ left, top, behavior: 'instant' });
  return covered;
})()`;

/**
 * Puts a long word everywhere that a word from an author, an admin or the configuration can be. A
 * number, also with its unit, and the words of the badges come from the engine.
 */
const LONG_WORDS = `(() => {
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const { data, parentElement: e } = texts.currentNode;
    if (!e.closest('main, .site-name, .site-header nav')) continue;
    const isCount = e.closest('.count') && /^([\\d,]+( pages?| places?| waiting)?|Nothing waiting)$/.test(data);
    if (data.trim() && !isCount && !e.closest('.map-canvas, .badge')) texts.currentNode.data = 'Longword'.repeat(12);
  }
})()`;

const PHONE = { width: 390, height: 800 };
/** The narrowest screen that WCAG asks for (1.4.10, Reflow). */
export const SMALL_PHONE = { width: 320, height: 700 };
export const DESKTOP = { width: 1280, height: 900 };

/** No row squeezes a short word so much that it breaks. */
export async function expectWholeWords(page: Page, name: string, inside = 'body') {
  expect.soft(await page.evaluate(brokenWords(inside)), `${name}: broken words`).toEqual([]);
}

/**
 * What stays whole also where large text leaves no room for the words of a text: what is short,
 * and the name at the start of a row, which can get the whole row. A link in a list of problems
 * is a sentence, and not a name.
 */
const LABELS =
  'button, .button, .count, .badge, .notice-title, nav a, main :is(li:not(.notice li), .entry-row, .type-group h2) > a';

/**
 * How many letters fit in the search field at the top of the page: the one in the header, or the one
 * of the search page. A letter is about half as wide as high.
 */
const SEARCH_LETTERS = `(() => {
  const field = document.querySelector('.site-search input, .search-form input[type=search]');
  const { paddingLeft, paddingRight, fontSize } = getComputedStyle(field);
  // Not clientWidth, which leaves out the padding of a search field.
  const room = field.offsetWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
  return Math.floor(room / parseFloat(fontSize) * 2);
})()`;

/** Changes the size of the screen. A script can move something then, so this waits for a frame. */
async function resize(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await page.evaluate('new Promise((done) => requestAnimationFrame(() => done()))');
}

/** Twice the usual size, as a reader sets it in the browser (WCAG 1.4.4). */
export async function expectRoomForLargeText(page: Page, name: string) {
  const session = await page.context().newCDPSession(page);
  const setSize = async (standard: number) => {
    await session.send('Page.setFontSizes', { fontSizes: { standard } });
    // The map of the editor draws itself again first, which takes seconds without a graphics card.
    await expect
      .poll(() => page.evaluate('getComputedStyle(document.documentElement).fontSize'), {
        timeout: 20_000,
      })
      .toBe(`${standard}px`);
  };
  try {
    await setSize(32);
    for (const size of [SMALL_PHONE, PHONE, DESKTOP]) {
      await resize(page, size);
      const where = `${name}, large text, ${size.width} pixels`;
      expect
        .soft(await page.evaluate(SEARCH_LETTERS), `${where}: letters in the search field`)
        .toBeGreaterThanOrEqual(10);
      // Only the header has to fit here. For the rest, the text is as large as on a tiny screen.
      if (size === SMALL_PHONE) continue;
      await expectNoOverflow(page, where);
      await expectWholeWords(page, where, size === PHONE ? LABELS : 'body');
      expect.soft(await page.evaluate(CUT_OFF), `${where}: cut off`).toEqual([]);
      expect.soft(await page.evaluate(COVERED), `${where}: covered`).toEqual([]);
    }
  } finally {
    await setSize(16);
    await session.detach();
  }
}

/**
 * Everything that does not depend on the theme, on a small phone. It leaves the page full of long
 * words, so it is the last thing to do with a page.
 */
export async function expectUsable(page: Page, name: string) {
  await resize(page, SMALL_PHONE);
  await expectAccessible(page, name);
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await expectAccessible(page, `${name}, dark`, STYLE_RULES);
  expect.soft(await page.evaluate(MOVING), `${name}: movement`).toEqual([]);
  await page.emulateMedia({ colorScheme: null, reducedMotion: null });
  expect.soft(await page.evaluate(HEADINGS), `${name}: headings`).toEqual([]);
  expect.soft(await page.evaluate(SMALL_FIELDS), `${name}: fields below 16px`).toEqual([]);
  expect.soft(await page.evaluate(SMALL_TEXT), `${name}: small text`).toEqual([]);
  await expectNoOverflow(page, name);
  await expectWholeWords(page, name);
  expect.soft(await page.evaluate(COVERED), `${name}: covered`).toEqual([]);
  await expectRoomForLargeText(page, name);
  await expectRoomForLongWords(page, name);
}

/** Leaves the page full of long words. */
export async function expectRoomForLongWords(page: Page, name: string) {
  await page.evaluate(LONG_WORDS);
  for (const size of [SMALL_PHONE, DESKTOP]) {
    await resize(page, size);
    await expectNoOverflow(page, `${name}, long words, ${size.width} pixels`);
  }
}

/**
 * Notes each element that gets the focus, with its place among the elements that should get it,
 * and whether it has a ring. The Tab key goes through a group of radio buttons in one stop.
 */
const RECORD_STOPS = `(() => {
  const name = (e) => e.tagName.toLowerCase() + ' ' +
    (e.getAttribute('aria-label') || e.id || e.getAttribute('aria-labelledby') || e.textContent.trim().slice(0, 40) || e.className);
  const inTabOrder = (e) => {
    if (e.disabled || (e.tabIndex < 0 && e.contentEditable !== 'true') || !e.checkVisibility({ visibilityProperty: true })) return false;
    if (e.type !== 'radio') return true;
    const group = [...document.querySelectorAll('input[type=radio]')].filter((r) => r.name === e.name && r.form === e.form);
    return e === (group.find((r) => r.checked) ?? group[0]);
  };
  const expected = [...document.querySelectorAll(
    'a[href], button, input:not([type=hidden]), select, textarea, summary, [contenteditable="true"], [tabindex]',
  )].filter(inTabOrder);
  window.tabStops = [];
  window.withoutRing = [];
  document.addEventListener('focusin', ({ target }) => {
    window.tabStops.push(name(target));
    const { outlineStyle, outlineWidth } = getComputedStyle(target);
    if (outlineStyle === 'none' || parseFloat(outlineWidth) < 2) window.withoutRing.push(name(target));
  });
  return expected.map(name);
})()`;

/** Waits until the browser has drawn the page, and told the scripts about new sizes. */
export async function nextFrame(page: Page) {
  await page.evaluate('new Promise((done) => requestAnimationFrame(() => setTimeout(done)))');
}

/**
 * Walks through a freshly opened page with the Tab key. Every link, button and field has its
 * turn, in the order of the page, and shows a focus ring. So nothing holds the focus either.
 */
export async function expectTabOrder(page: Page, name: string) {
  // The reader script has set the stops of tables and code by then.
  await nextFrame(page);
  const expected = (await page.evaluate(RECORD_STOPS)) as string[];
  for (let i = 0; i < expected.length; i++) await page.keyboard.press('Tab');
  const stops = (await page.evaluate('window.tabStops')) as string[];
  expect.soft(stops, `${name}: stops of the Tab key`).toEqual(expected);
  expect.soft(await page.evaluate('window.withoutRing'), `${name}: no focus ring`).toEqual([]);
}
