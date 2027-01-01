/**
 * Makes pasted HTML into what the site can show. It works on a document that isn't on the page, so
 * nothing in it runs or loads. What readers wouldn't see goes here, or it would look as if they did.
 */

/** The links that the sanitizer of the site keeps. A path of another site leads nowhere here. */
const LINK = /^(?:https?:\/\/|mailto:)/i;

const HEADING = /^H[1-6]$/;
const BLOCK = 'p, div, ul, ol, table, pre, blockquote, figure, h1, h2, h3, h4, h5, h6, hr';

/** Says on copied HTML which site it's from, because every ProseMirror editor marks it alike. */
export const COPIED_FROM = 'data-gazetteer-copy';

/** A picture of this size only counts who reads a mail. */
const isTiny = (picture: Element) =>
  ['width', 'height'].some((side) => /^[0-2](?:px)?$/.test(picture.getAttribute(side) ?? ''));

/**
 * `ownPhoto` gives the address of a photo of this site as the text has it, or null for any other
 * picture. `onLost` hears of each picture that goes.
 */
export function cleanHtml(
  html: string,
  ownPhoto: (address: string) => string | null,
  onLost: () => void = () => undefined,
): string {
  // The policy of the page keeps browsers from reading styles, and says so in the console.
  const page = new DOMParser().parseFromString(
    html.replace(/(<[^>]*?)\sstyle\s*=/gi, '$1 data-style='),
    'text/html',
  );
  const { body } = page;
  // The editor's own pieces, which it copied.
  const isOwn = body.querySelector(`[${COPIED_FROM}="${window.location.origin}"]`) !== null;
  if (!isOwn)
    for (const node of body.querySelectorAll('[data-pm-slice]'))
      node.removeAttribute('data-pm-slice');
  for (const node of body.querySelectorAll(
    'script, style, template, noscript, iframe, object, embed, svg, math, video, audio, canvas, form, button, input, select, textarea, title, meta, link',
  )) {
    if (!(isOwn && node.matches('meta'))) node.remove();
  }
  for (const source of body.querySelectorAll('source')) source.remove();
  for (const holder of body.querySelectorAll('picture')) holder.replaceWith(...holder.childNodes);
  for (const picture of body.querySelectorAll('img')) {
    const address = ownPhoto(picture.getAttribute('src') ?? '');
    if (address) {
      picture.setAttribute('src', address);
      continue;
    }
    if (!isTiny(picture)) onLost();
    picture.remove();
  }
  wordLists(page);
  stylesAsTags(page);
  for (const link of body.querySelectorAll('a')) {
    const address = link.getAttribute('href') ?? '';
    if (!LINK.test(address) && !(isOwn && /^\/(?![/\\])/.test(address)))
      link.replaceWith(...link.childNodes);
  }
  if (!isOwn) {
    // The title of a page is its only main heading.
    for (const heading of body.querySelectorAll('h1')) rename(heading, 'h2');
    for (const table of body.querySelectorAll('table')) plainTable(table);
  }
  return body.innerHTML;
}

function rename(node: Element, name: string): Element {
  const other = node.ownerDocument.createElement(name);
  other.append(...node.childNodes);
  node.replaceWith(other);
  return other;
}

const styleOf = (node: Element) => node.getAttribute('data-style') ?? '';

/** Google Docs and others say with styles what is bold. */
function stylesAsTags(page: Document): void {
  for (const node of page.body.querySelectorAll('[data-style]')) {
    const style = styleOf(node);
    node.removeAttribute('data-style');
    // The wrapper around everything that Google Docs copies.
    if (/^(?:B|STRONG)$/.test(node.tagName) && /font-weight:\s*(?:normal|[1-5]00)/i.test(style)) {
      node.replaceWith(...node.childNodes);
      continue;
    }
    if (HEADING.test(node.tagName) || node.closest('h1, h2, h3, h4, h5, h6')) continue;
    if (!node.textContent?.trim() || node.querySelector('p, div, li, table, h1, h2, h3')) continue;
    for (const [pattern, name] of [
      [/font-weight:\s*(?:bold|[6-9]00)/i, 'strong'],
      [/font-style:\s*italic/i, 'em'],
      [/text-decoration[^;]*:[^;]*line-through/i, 'del'],
    ] as const) {
      if (!pattern.test(style) || node.closest(name)) continue;
      const mark = page.createElement(name);
      mark.append(...node.childNodes);
      node.append(mark);
    }
  }
}

/** Word writes a list as paragraphs with a sign in front. Its styles say how deep each one is. */
function wordLists(page: Document): void {
  let lists: Element[] = [];
  let last: Element | null = null;
  for (const line of page.body.querySelectorAll(
    'p[data-style*="mso-list"], li[data-style*="mso-list"]',
  )) {
    const level = Number(/mso-list:[^;]*?level(\d)/i.exec(styleOf(line))?.[1] ?? 0);
    if (!level || line.tagName === 'LI') continue;
    const sign = [...line.querySelectorAll('[data-style*="mso-list"]')].find((node) =>
      /mso-list:\s*ignore/i.test(styleOf(node)),
    );
    const isNumbered = /^\s*\(?(?:\d+|[a-z]{1,4})[.)]/i.test(sign?.textContent ?? '');
    sign?.remove();
    const isNext = last !== null && nextElement(last) === line;
    if (!isNext) lists = [];
    lists.length = Math.min(lists.length, level);
    // A list of the other kind is one of its own.
    if (lists.length === level && lists.at(-1)?.matches('ol') !== isNumbered) lists.pop();
    while (lists.length < level) {
      const list = page.createElement(isNumbered ? 'ol' : 'ul');
      const parent = lists.at(-1);
      if (parent)
        (parent.lastElementChild ?? parent.appendChild(page.createElement('li'))).append(list);
      else line.before(list);
      lists.push(list);
    }
    const item = page.createElement('li');
    item.append(...line.childNodes);
    lists.at(-1)?.append(item);
    line.remove();
    last = lists[0] ?? null;
  }
}

/** The element after this one, if only space stands between them. */
function nextElement(node: Element): Element | null {
  let next = node.nextSibling;
  while (next && next.nodeType !== 1 && !next.textContent?.trim()) next = next.nextSibling;
  return next?.nodeType === 1 ? (next as Element) : null;
}

/** More than this is no table that someone reads, and the numbers can be anything. */
const MAX_COLUMNS = 50;

/** A table as Markdown can hold it: one line of words in a cell, no merged cells, a first row. */
function plainTable(table: HTMLTableElement): void {
  // A table inside a cell was there for the layout.
  if (table.parentElement?.closest('td, th')) {
    for (const cell of table.querySelectorAll('td, th, caption')) cell.append(' ');
    table.replaceWith(table.textContent ?? '');
    return;
  }
  const { ownerDocument: page } = table;
  const rows = [...table.querySelectorAll('tr')].filter((row) => row.closest('table') === table);
  const cellsOf = (row: Element) =>
    [...row.children].filter((cell) => cell.matches('td, th')) as HTMLTableCellElement[];
  const caption = table.querySelector('caption');
  if (caption?.textContent?.trim()) table.before(rename(caption, 'p'));
  else caption?.remove();
  if (!rows.some((row) => cellsOf(row).length > 1)) {
    // One column is a box around some text.
    table.replaceWith(
      ...rows.flatMap(cellsOf).map((cell) => rename(cell, cell.querySelector(BLOCK) ? 'div' : 'p')),
    );
    return;
  }
  /** How many more rows a cell from above reaches into, by column. */
  const reach: number[] = [];
  const grid = rows.map((row) => {
    const cells: Element[] = [];
    const given = cellsOf(row);
    for (
      let column = 0;
      column < MAX_COLUMNS && (given.length || column < reach.length);
      column++
    ) {
      if ((reach[column] ?? 0) > 0) {
        reach[column] = (reach[column] ?? 0) - 1;
        cells.push(page.createElement('td'));
        continue;
      }
      const cell = given.shift();
      if (!cell) break;
      const [across, down] = [cell.colSpan || 1, cell.rowSpan || 1];
      cells.push(cell);
      reach[column] = down - 1;
      for (let more = 1; more < across && column + 1 < MAX_COLUMNS; more++) {
        cells.push(page.createElement('td'));
        reach[++column] = down - 1;
      }
    }
    return cells;
  });
  const columns = Math.max(...grid.map((cells) => cells.length));
  const clean = page.createElement('table');
  grid.forEach((cells, i) => {
    const row = clean.appendChild(page.createElement('tr'));
    for (let column = 0; column < columns; column++) {
      const cell = page.createElement(i ? 'td' : 'th');
      const from = cells[column];
      if (from) {
        // Words of two lines stay apart.
        for (const block of from.querySelectorAll('p, div, li, br, h1, h2, h3, h4, h5, h6'))
          block.after(' ');
        for (const block of [
          ...from.querySelectorAll('p, div, ul, ol, li, br, h1, h2, h3, h4, h5, h6, hr'),
        ])
          block.replaceWith(...block.childNodes);
        cell.append(...from.childNodes);
      }
      row.append(cell);
    }
  });
  if (grid.length === 1) clean.append(emptyRow(page, columns));
  table.replaceWith(clean);
}

function emptyRow(page: Document, columns: number): Element {
  const row = page.createElement('tr');
  for (let column = 0; column < columns; column++) row.append(page.createElement('td'));
  return row;
}
