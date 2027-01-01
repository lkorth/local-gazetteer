/**
 * The reader script. Every page loads it as a module, and every page works without it
 * (decision 0009). It builds elements with DOM methods and text, never from HTML strings.
 *
 * Search suggestions: each `input[data-suggest]` becomes a combobox in the ARIA pattern.
 * While the reader types, the script asks the server for matches and lists them below the
 * box. Arrow keys move through the list, Enter opens the active match, and Escape closes
 * the list. With no match chosen, Enter submits the form to the full search page, as it
 * does without the script.
 *
 * Map links: `a[data-maps-link]` leads to a map on the web. The script points it at the map app
 * of the device where that works.
 *
 * Relative times: `time[data-relative]` gets words such as "5 minutes ago" in front of its date
 * while it is less than seven days old (`times.ts`).
 *
 * Tables and code: one that doesn't scroll sideways is no stop of the Tab key (`scroll-stops.ts`).
 *
 * Reading offline: the script starts the service worker of `@local-gazetteer/offline`, which
 * keeps the pages that the reader opens (`offline.ts`).
 */
import { mapsUrl } from './maps-link.js';
import { startOffline } from './offline.js';
import { updateScrollStop } from './scroll-stops.js';
import { moveActive, parseSuggestions, suggestUrl } from './suggest.js';
import type { Suggestion } from './suggest.js';
import { showRelativeTimes } from './times.js';

/** The pause in typing before the script asks the server. */
const TYPING_PAUSE_MS = 150;

for (const link of document.querySelectorAll<HTMLAnchorElement>('a[data-maps-link]')) {
  const { lat = '', lng = '', title = '' } = link.dataset;
  const url = mapsUrl({ lat, lng, title }, navigator.userAgent);
  if (url === null) continue;
  link.href = url;
  // On a computer from Apple, some browsers open the address as a website, so the tab stays.
  if (navigator.userAgent.includes('Macintosh')) continue;
  // An app opens, so a new tab would stay behind empty. The link no longer promises one either.
  link.removeAttribute('target');
  link.classList.remove('external-link');
  link.querySelector('.visually-hidden')?.remove();
}

showRelativeTimes();
startOffline();

for (const box of document.querySelectorAll<HTMLElement>('.table-scroll, pre[tabindex]')) {
  const update = () => updateScrollStop(box, box === document.activeElement);
  // It reports once at the start too. A wider table changes its own size, and not the box.
  const sizes = new ResizeObserver(update);
  for (const element of [box, ...box.children]) sizes.observe(element);
  // A font that arrives late can widen code and leave each size as it is.
  document.fonts.addEventListener('loadingdone', update);
  box.addEventListener('blur', update);
}

for (const input of document.querySelectorAll<HTMLInputElement>('input[data-suggest]')) {
  enhance(input);
}

function enhance(input: HTMLInputElement): void {
  const form = input.form;
  // The list opens right below the box: in the element that holds the box and its label.
  const holder = input.parentElement;
  if (!form || !holder) return;
  // Headings have ids from the words of an author, and none starts like the one of this box.
  const id = `${input.id}-suggestions`;

  const list = document.createElement('ul');
  list.id = id;
  list.className = 'suggestions';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Suggestions');
  list.hidden = true;
  const status = document.createElement('p');
  status.className = 'visually-hidden';
  status.setAttribute('role', 'status');
  holder.classList.add('has-suggestions');
  holder.append(list, status);

  // The script's list replaces the browser's own list of earlier searches.
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', id);
  input.setAttribute('aria-expanded', 'false');

  let items: Suggestion[] = [];
  let active = -1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let request: AbortController | null = null;

  const options = () => list.querySelectorAll<HTMLElement>('[role="option"]');

  /** Stops the wait for a typing pause and any request, so no late answer opens the list. */
  function cancel(): void {
    clearTimeout(timer);
    request?.abort();
    request = null;
  }

  function close(): void {
    cancel();
    list.hidden = true;
    status.textContent = '';
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  }

  function setActive(index: number): void {
    active = index;
    options().forEach((option, i) => option.setAttribute('aria-selected', String(i === index)));
    const option = index >= 0 ? options()[index] : undefined;
    if (option) {
      input.setAttribute('aria-activedescendant', option.id);
      option.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function show(query: string): void {
    const children = items.map((item, i) => suggestionOption(`${id}-${i}`, item));
    // The last option runs the full search, like pressing Enter without a choice.
    const all = document.createElement('li');
    all.id = `${id}-all`;
    all.className = 'suggestion-all';
    all.setAttribute('role', 'option');
    all.textContent = `Search for “${query}”`;
    list.replaceChildren(...children, all);
    setActive(-1);
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    status.textContent =
      items.length === 0
        ? 'No suggestions'
        : items.length === 1
          ? 'One suggestion'
          : `${items.length} suggestions`;
  }

  function choose(index: number): void {
    const item = items[index];
    if (item) window.location.assign(item.path);
    else form?.requestSubmit();
  }

  async function load(): Promise<void> {
    const url = suggestUrl(input.value);
    if (!url) return close();
    const query = input.value.trim();
    const controller = (request = new AbortController());
    try {
      const response = await fetch(url, { signal: controller.signal });
      const found = response.ok ? parseSuggestions(await response.json()) : null;
      // A keystroke, Escape or a move away from the box cancelled this request meanwhile.
      if (request !== controller) return;
      if (!found || document.activeElement !== input) return close();
      items = found;
      show(query);
    } catch {
      // Cancelled by a newer request, or offline. The form still works without suggestions.
      if (request === controller) close();
    }
  }

  input.addEventListener('input', () => {
    // The shown matches are for the old text: Enter now searches for the new text.
    cancel();
    setActive(-1);
    if (!suggestUrl(input.value)) return close();
    timer = setTimeout(() => void load(), TYPING_PAUSE_MS);
  });

  input.addEventListener('keydown', (event) => {
    // While an input method composes a character, the keys belong to it.
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (list.hidden) return;
      event.preventDefault();
      setActive(moveActive(active, event.key === 'ArrowDown' ? 1 : -1, options().length));
    } else if (event.key === 'Enter') {
      if (list.hidden || active < 0) return;
      event.preventDefault();
      choose(active);
    } else if (event.key === 'Escape') {
      if (list.hidden) return;
      event.preventDefault();
      close();
    }
  });

  input.addEventListener('blur', close);
  // Keep the focus in the text box when the mouse presses an option, so blur does not close
  // the list before the click arrives. Only on options: the scroll bar keeps working.
  list.addEventListener('mousedown', (event) => {
    if ((event.target as Element).closest('[role="option"]')) event.preventDefault();
  });
  list.addEventListener('click', (event) => {
    const option = (event.target as Element).closest('[role="option"]');
    if (option) choose([...options()].indexOf(option as HTMLElement));
  });
}

function suggestionOption(id: string, item: Suggestion): HTMLLIElement {
  const li = document.createElement('li');
  li.id = id;
  li.setAttribute('role', 'option');
  li.setAttribute('aria-selected', 'false');
  const title = document.createElement('span');
  title.className = 'suggestion-title';
  title.textContent = item.title;
  const kind = document.createElement('span');
  kind.className = 'suggestion-kind';
  kind.textContent = item.kind;
  li.append(title, ' ', kind);
  if (item.excerpt.length) {
    const excerpt = document.createElement('span');
    excerpt.className = 'suggestion-excerpt';
    for (const [text, marked] of item.excerpt) {
      if (!marked) {
        excerpt.append(text);
        continue;
      }
      const mark = document.createElement('mark');
      mark.textContent = text;
      excerpt.append(mark);
    }
    li.append(excerpt);
  }
  return li;
}
