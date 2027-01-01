/**
 * A list of suggestions below a text field, in the ARIA listbox pattern. Arrow keys move
 * through the list, Enter takes the active suggestion, and Escape closes the list. It
 * builds elements with DOM methods and text, never from HTML strings.
 */

type TextField = HTMLInputElement | HTMLTextAreaElement;

export interface SuggestListOptions<T> {
  /** The accessible name of the list. */
  label: string;
  /**
   * True if Enter takes the first suggestion without an arrow key. For a field where the
   * author can also mean a new word, leave it out.
   */
  preselect?: boolean;
  /** Gets ready for `find`, for example by loading data. False if there is no help. */
  ready: () => Promise<boolean>;
  /** The suggestions for the text and caret right now, or a message in place of them. */
  find: () => T[] | string;
  draw: (item: T) => { title: string; detail: string };
  choose: (item: T) => void;
  /** Where the list opens, in pixels from the parent of the field. Below the field if unset. */
  position?: () => { top: number; left: number };
}

/** The option an arrow key makes active. -1 is none: the keys go to the text again. */
function step(current: number, by: 1 | -1, count: number): number {
  const next = current === -1 && by === -1 ? count - 1 : current + by;
  return next >= count ? -1 : next;
}

/**
 * True while an input method composes a character: the keys belong to it. Safari sends the
 * Enter that ends the composition after its end, with this old key code.
 */
export function isComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

let lists = 0;

export function addSuggestList<T>(field: TextField, options: SuggestListOptions<T>): void {
  const holder = field.parentElement;
  if (!holder) return;
  const id = `editor-suggestions-${++lists}`;
  const list = document.createElement('ul');
  list.id = id;
  list.className = 'suggestions';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', options.label);
  list.hidden = true;
  const status = document.createElement('p');
  status.className = 'visually-hidden';
  status.setAttribute('role', 'status');
  holder.classList.add('has-suggestions');
  holder.append(list, status);

  field.setAttribute('autocomplete', 'off');
  field.setAttribute('aria-autocomplete', 'list');
  field.setAttribute('aria-controls', id);
  // A textarea must keep its own role, and that role has no expanded state.
  const isInput = field instanceof HTMLInputElement;
  if (isInput) {
    field.setAttribute('role', 'combobox');
    field.setAttribute('aria-expanded', 'false');
  }

  let items: T[] = [];
  let titles: string[] = [];
  let active = -1;
  /** Goes up with each change, so a slow first load never opens the list for old text. */
  let turn = 0;

  function setActive(index: number): void {
    active = index;
    [...list.children].forEach((option, i) =>
      option.setAttribute('aria-selected', String(i === index)),
    );
    const option = list.children[index];
    if (option) {
      field.setAttribute('aria-activedescendant', option.id);
      option.scrollIntoView({ block: 'nearest' });
      // Screen readers do not follow the active option of a text area, so say it.
      if (!isInput) status.textContent = `${titles[index]}, ${index + 1} of ${items.length}`;
    } else field.removeAttribute('aria-activedescendant');
  }

  function close(): void {
    turn++;
    if (list.hidden) return;
    list.hidden = true;
    status.textContent = '';
    if (isInput) field.setAttribute('aria-expanded', 'false');
    setActive(-1);
  }

  function open(): void {
    const drawn = items.map(options.draw);
    titles = drawn.map(({ title, detail }) => `${title}, ${detail}`);
    list.replaceChildren(
      ...drawn.map(({ title, detail }, i) => {
        const li = document.createElement('li');
        li.id = `${id}-${i}`;
        li.setAttribute('role', 'option');
        const name = document.createElement('span');
        name.className = 'suggestion-title';
        name.textContent = title;
        const more = document.createElement('span');
        more.className = 'suggestion-kind';
        more.textContent = detail;
        li.append(name, ' ', more);
        return li;
      }),
    );
    show(items.length === 1 ? 'One suggestion' : `${items.length} suggestions`);
    setActive(options.preselect ? 0 : -1);
  }

  /** A line of text in the list that nobody can choose. */
  function openMessage(text: string): void {
    items = [];
    const li = document.createElement('li');
    li.className = 'suggestion-message';
    li.setAttribute('role', 'presentation');
    li.textContent = text;
    list.replaceChildren(li);
    show(text);
    active = -1;
    field.removeAttribute('aria-activedescendant');
  }

  function show(message: string): void {
    list.hidden = false;
    place();
    if (isInput) field.setAttribute('aria-expanded', 'true');
    status.textContent = message;
  }

  function place(): void {
    const at = options.position?.();
    const top = at?.top ?? field.offsetTop + field.offsetHeight + 4;
    list.style.top = `${top}px`;
    if (at) {
      list.style.right = 'auto';
      const room = (holder?.clientWidth ?? 0) - list.offsetWidth;
      list.style.left = `${Math.max(0, Math.min(at.left, room))}px`;
    }
  }

  async function update(): Promise<void> {
    const mine = ++turn;
    if (!(await options.ready()) || mine !== turn) return;
    if (document.activeElement !== field) return close();
    const found = options.find();
    if (typeof found === 'string') return openMessage(found);
    items = found;
    if (items.length) open();
    else close();
  }

  function take(index: number): void {
    const item = items[index];
    close();
    if (item === undefined) return;
    options.choose(item);
    // The choice changes the text, which looks like typing. It is done, so stay closed.
    close();
  }

  field.addEventListener('focus', () => void options.ready());
  // While an input method composes a character, the text is not ready.
  field.addEventListener('input', (event) => {
    if (!(event as InputEvent).isComposing) void update();
  });
  field.addEventListener('compositionend', () => void update());
  field.addEventListener('keydown', (event) => {
    if (!(event instanceof KeyboardEvent) || isComposing(event)) return;
    // Also stops a list that still waits for its data.
    if (event.key === 'Escape') {
      if (!list.hidden) event.preventDefault();
      return close();
    }
    if (list.hidden) return;
    if (items.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      setActive(step(active, event.key === 'ArrowDown' ? 1 : -1, items.length));
    } else if (event.key === 'Enter' && active >= 0) {
      event.preventDefault();
      take(active);
    } else if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key))
      close();
  });
  // The caret can now be in another word.
  field.addEventListener('click', close);
  field.addEventListener('blur', close);
  // Typing can scroll a text area, so the list moves along with the caret. The caret also moves
  // when someone turns their phone.
  const follow = () => {
    // A form that is closed takes its field with it.
    if (!field.isConnected) return window.removeEventListener('resize', follow);
    if (!list.hidden) place();
  };
  field.addEventListener('scroll', follow);
  window.addEventListener('resize', follow);
  // Keep the focus in the field, so blur does not close the list before the click arrives.
  list.addEventListener('mousedown', (event) => {
    if ((event.target as Element).closest('[role="option"]')) event.preventDefault();
  });
  list.addEventListener('click', (event) => {
    const option = (event.target as Element).closest('[role="option"]');
    if (option) take([...list.children].indexOf(option));
  });
}
