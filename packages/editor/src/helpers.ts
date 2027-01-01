/**
 * The editor's suggestions (decision 0010): tags in the tags field, a search for place types
 * next to their menus, and the paths of entries in wiki links. The menus and the text fields
 * hold the values, as they do without the script.
 */
import type { Entry, Part } from './entries.js';
import {
  findEntries,
  findLinks,
  linkAt,
  linkText,
  otherTags,
  parseEntries,
  slugOf,
  tagAt,
  tagEnd,
  tagText,
} from './entries.js';
import { OTHER_PLACE_TYPE_PREFIX } from './drafts.js';
import { addSuggestList, isComposing } from './suggest-list.js';

/** Suggestions in one list. */
const LIMIT = 8;

export function addSuggestions(form: HTMLFormElement): void {
  let entries: Entry[] = [];
  let loading: Promise<boolean> | null = null;
  /** Loads the entries once, when a field first needs them. After a failure it tries again. */
  const ready = () =>
    (loading ??= fetch('/search/entries')
      .then(async (response) => {
        if (response.ok) entries = parseEntries(await response.json());
        return response.ok;
      })
      .catch(() => false)
      .then((ok) => {
        if (!ok) loading = null;
        return ok;
      }));

  const tags = form.querySelector<HTMLInputElement>('input[name="tags"]');
  if (tags) suggestTags(tags, () => entries, ready);
  const main = form.querySelector<HTMLSelectElement>('select[name="place_type"]');
  const others = [
    ...form.querySelectorAll<HTMLSelectElement>(`select[name^="${OTHER_PLACE_TYPE_PREFIX}"]`),
  ];
  if (main) {
    searchPlaceTypes([main], [main, ...others], 'Search place types', () => entries, ready);
    if (others.length)
      searchPlaceTypes(others, [main, ...others], 'Search more place types', () => entries, ready);
  }
  const body = form.querySelector<HTMLTextAreaElement>('textarea[name="body"]');
  if (body) suggestLinks(body, () => entries, ready);
}

type Entries = () => readonly Entry[];
type Ready = () => Promise<boolean>;

function suggestTags(field: HTMLInputElement, entries: Entries, ready: Ready): void {
  const here = () => tagAt(field.value, field.selectionStart ?? field.value.length);
  addSuggestList<Entry>(field, {
    label: 'Tags in use',
    ready,
    find: () => {
      const part = here();
      if (!part) return [];
      const used = new Set(otherTags(field.value, part));
      const free = entries().filter((e) => e.path.startsWith('tags/') && !used.has(slugOf(e)));
      return findEntries(free, part.query, LIMIT);
    },
    draw: ({ name, pages = 0 }) => ({
      title: name,
      detail: pages === 1 ? '1 page' : `${pages} pages`,
    }),
    choose: (entry) => {
      const part = here();
      if (!part) return;
      const text = tagText(field.value, part, slugOf(entry));
      replace(field, { ...part, end: tagEnd(field.value, part) }, text);
    },
  });
}

/**
 * A search box after a menu, or after a set of menus. A choice goes to the first empty menu,
 * or to the only one. `all` are the menus that together must not repeat a type.
 */
function searchPlaceTypes(
  menus: readonly HTMLSelectElement[],
  all: readonly HTMLSelectElement[],
  label: string,
  entries: Entries,
  ready: Ready,
): void {
  const last = menus.at(-1);
  if (!last) return;
  const holder = document.createElement('div');
  holder.className = 'field-search';
  const box = document.createElement('input');
  // No name, so the form never sends it.
  box.type = 'text';
  box.placeholder = `${label}, like “coffee”`;
  box.setAttribute('aria-label', label);
  holder.append(box);
  last.after(holder);
  const free = () => (menus.length === 1 ? last : menus.find((menu) => menu.value === ''));

  // The box is not part of the page: typing in it is no change to save.
  box.addEventListener('input', (event) => event.stopPropagation());
  // Enter picks a type. It never submits the form.
  box.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !isComposing(event)) event.preventDefault();
  });
  addSuggestList<Entry>(box, {
    label: 'Place types',
    preselect: true,
    ready,
    find: () => {
      if (!box.value.trim()) return [];
      const menu = free();
      if (!menu) return 'All the menus are filled. Set one to “None” first.';
      const used = new Set(all.filter((m) => m !== menu).map((m) => m.value));
      const offered = new Set([...menu.options].map((o) => o.value));
      const types = entries().filter((e) => {
        const slug = slugOf(e);
        return e.path.startsWith('types/') && offered.has(slug) && !used.has(slug);
      });
      return findEntries(types, box.value, LIMIT);
    },
    draw: ({ name, group = '' }) => ({ title: name, detail: group }),
    choose: (entry) => {
      const menu = free();
      if (!menu) return;
      menu.value = slugOf(entry);
      menu.dispatchEvent(new Event('input', { bubbles: true }));
      menu.dispatchEvent(new Event('change', { bubbles: true }));
      box.value = '';
    },
  });
}

function suggestLinks(field: HTMLTextAreaElement, entries: Entries, ready: Ready): void {
  // The visual editor writes into the field while it's hidden, and has a form for links.
  const here = () =>
    !field.hidden && field.selectionStart === field.selectionEnd
      ? linkAt(field.value, field.selectionStart)
      : null;
  addSuggestList<Entry>(field, {
    label: 'Link suggestions',
    preselect: true,
    // Loading waits until the author starts a link. Most edits have none.
    ready: async () => (here() ? ready() : true),
    find: () => {
      const part = here();
      return part ? findLinks(entries(), part.query, LIMIT) : [];
    },
    draw: ({ name, path }) => ({ title: name, detail: path }),
    choose: (entry) => {
      const part = here();
      if (part) replace(field, part, linkText(field.value, part, entry));
    },
    position: () => caretPosition(field),
  });
}

/** Replaces a part of the field and puts the caret after it. The browser can undo it. */
export function replace(
  field: HTMLInputElement | HTMLTextAreaElement,
  part: Pick<Part, 'start' | 'end'>,
  text: string,
): void {
  field.focus();
  field.setSelectionRange(part.start, part.end);
  // The old command is still the only way to change a field that keeps its undo history.
  if (document.execCommand('insertText', false, text)) return;
  field.setRangeText(text, part.start, part.end, 'end');
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Styles that decide where the lines of a text area break. Not every browser reads shorthands. */
const TEXT_STYLES = [
  ...['top', 'right', 'bottom', 'left'].flatMap((side) => [
    `padding-${side}`,
    `border-${side}-width`,
    `border-${side}-style`,
  ]),
  ...['family', 'size', 'style', 'variant', 'weight', 'stretch'].map((part) => `font-${part}`),
  'letter-spacing',
  'line-height',
  'tab-size',
  'text-indent',
  'word-spacing',
];

/**
 * The place right below the caret, from the parent of the text area. Browsers do not tell
 * where a caret is, so a hidden copy of the text shows it.
 */
function caretPosition(field: HTMLTextAreaElement): { top: number; left: number } {
  const { top: below, left } = caretInText(field, field.selectionStart);
  const inside = Math.min(Math.max(below - field.scrollTop, 0), field.offsetHeight);
  return { top: field.offsetTop + inside + 4, left: field.offsetLeft + left };
}

/** Where the line of a place in the text ends, from the top left of all the text. */
export function caretInText(
  field: HTMLTextAreaElement,
  position: number,
): { top: number; left: number } {
  const copy = document.createElement('div');
  const style = getComputedStyle(field);
  for (const name of TEXT_STYLES) copy.style.setProperty(name, style.getPropertyValue(name));
  copy.style.boxSizing = 'border-box';
  copy.style.position = 'absolute';
  copy.style.top = '0';
  copy.style.left = '0';
  copy.style.visibility = 'hidden';
  copy.style.whiteSpace = 'pre-wrap';
  copy.style.overflowWrap = 'break-word';
  // The scroll bar takes room from the text.
  const borders = parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
  copy.style.width = `${field.clientWidth + borders}px`;
  copy.textContent = field.value.slice(0, position);
  const caret = document.createElement('span');
  caret.textContent = '\u200b';
  copy.append(caret);
  field.after(copy);
  const found = { top: caret.offsetTop + caret.offsetHeight, left: caret.offsetLeft };
  copy.remove();
  return found;
}
