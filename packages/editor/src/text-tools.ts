/**
 * Help with the text of a page (decision 0036). Below it are the list of its references and hints
 * about likely mistakes. In the text box, a list goes on after a line break. The forms for a
 * reference and for a link to a page open from the visual editor, and the one for a reference also
 * from the list. The logic that reads and writes the text is in core. This file only shows it, and
 * changes the text box so that the browser can undo each change.
 */
import {
  addReference,
  applyEdits,
  asOneEdit,
  changeReference,
  linkTargetProblem,
  listLineBreak,
  readText,
  pageTarget,
  referenceFields,
  referencePlainText,
  referenceText,
  removeReference,
  useReference,
  webAddress,
} from '@local-gazetteer/core/writing';
import type { Edit, Reference, ReferenceFields, TextHint } from '@local-gazetteer/core/writing';
import type { Entry } from './entries.js';
import { findLinks, parseEntries } from './entries.js';
import { askInDialog } from './form-dialog.js';
import { caretInText, replace } from './helpers.js';
import { TIDYING, sameLabel } from './shared.js';
import { addSuggestList } from './suggest-list.js';
import type { Surface } from './surface.js';
import type { PageLink, VisualForms } from './visual-text.js';

/** A pause in typing before the list and the hints change. */
const PAUSE_MS = 800;
/** More hints than these would push the rest of the form far down. */
const MAX_HINTS = 5;

const NO_ROOM =
  'There’s no place for it. A block of code or a comment in your text has no end, so close it first.';
const BY_HAND =
  'Change this one in the text, because the form would change other things there too.';
const AT_CURSOR = 'A small number marks it in your text, right where your cursor is.';
const AT_END =
  'A small number marks it at the end of your text. To put it somewhere else, press “Cancel” and put the cursor there first.';

/** Returns the forms for the visual editor. Null in a browser without dialogs. */
export function addTextTools(form: HTMLFormElement, surface: Surface): VisualForms | null {
  const text = form.querySelector<HTMLTextAreaElement>('textarea[name="body"]');
  if (!text || !('HTMLDialogElement' in window)) return null;

  const status = Object.assign(document.createElement('div'), { className: 'text-status' });
  status.setAttribute('role', 'status');
  const hints = Object.assign(document.createElement('ul'), { className: 'text-hints' });
  hints.setAttribute('aria-live', 'polite');
  hints.setAttribute('aria-label', 'Things to check in your text');
  const more = Object.assign(document.createElement('p'), { className: 'hint', hidden: true });
  const references = Object.assign(document.createElement('section'), {
    className: 'text-references',
    hidden: true,
  });
  references.setAttribute('aria-labelledby', 'text-references-title');
  const title = Object.assign(document.createElement('h2'), {
    id: 'text-references-title',
    textContent: 'References in your text',
  });
  const list = document.createElement('ol');
  references.append(title, list);
  text.after(status, hints, more, references);

  /** The text that the last message is about. */
  let saidFor = '';

  /** Says what happened. With `undo`, a button takes it back, and `done` names what it undoes. */
  const say = (message: string, undo?: () => void, done = '') => {
    saidFor = text.value;
    const words = Object.assign(document.createElement('p'), { textContent: message });
    status.replaceChildren(words);
    if (!undo) return;
    const button = newButton('Undo');
    button.setAttribute('aria-label', `Undo ${done}`);
    button.addEventListener('click', undo);
    words.append(' ', button);
    button.focus();
  };

  /** Writes edits as one, which Ctrl+Z takes back. Returns how to take it back with a button. */
  const write = (edits: readonly Edit[]) => {
    const before = text.value;
    const edit = asOneEdit(before, edits);
    if (surface.visual) surface.visual.setText(applyEdits(before, edits));
    else replace(text, edit, edit.text);
    const after = text.value;
    const wasVisual = surface.visual !== null;
    draw();
    return () => {
      if (text.value !== after) return;
      if (surface.visual) {
        surface.visual.setText(before);
        surface.visual.focus();
      } else {
        // The visual editor can have written more than the edit says.
        const end = edit.start + edit.text.length;
        const part = wasVisual ? { start: 0, end: after.length } : { start: edit.start, end };
        replace(text, part, wasVisual ? before : before.slice(edit.start, edit.end));
      }
      draw();
      say('It’s back.');
    };
  };

  /** What the text has now. Reading a long text takes a moment, so it's kept until it changes. */
  let read: (ReturnType<typeof readText> & { value: string }) | null = null;
  const readNow = () => {
    const { value } = text;
    if (read?.value !== value) read = { value, ...readText(value) };
    return read;
  };
  const find = (label: string) =>
    readNow().references.find((one) => sameLabel(one.label) === sameLabel(label));
  const nameOf = (one: Reference) =>
    one.number === null ? `the reference “${one.label}”` : `reference ${one.number}`;
  const buttonFor = (action: string, label: string) =>
    [...list.querySelectorAll('button')].find(
      (button) => button.dataset.action === action && button.dataset.label === label,
    );

  /** Shows the form for a new reference, or for the one with this label. */
  const referenceForm = async (label?: string) => {
    const one = label === undefined ? undefined : find(label);
    const old: ReferenceFields = one?.text
      ? referenceFields(one.text)
      : { source: '', address: '', date: '' };
    const source = {
      name: 'source' as const,
      label: old.asWritten ? 'The reference' : 'Where does the fact come from?',
      hint: old.asWritten
        ? 'Someone wrote this one by hand, so you see it as it is in the text.'
        : 'A newspaper, a book, a sign, a website or the person who told you.',
      value: old.source,
      lines: old.asWritten ? 4 : 2,
    };
    const isAtCursor = surface.visual?.isMarkAtCursor();
    let placed: ReturnType<typeof addReference> = null;
    let changed: Edit[] | null = null;
    const toFields = (values: Record<'source' | 'address' | 'date', string>): ReferenceFields => ({
      source: values.source,
      address: values.address ?? '',
      date: values.date ?? '',
      ...(old.asWritten && { asWritten: true }),
    });
    const answer = await askInDialog<'source' | 'address' | 'date'>({
      title: one ? `Change ${nameOf(one)}` : 'Add a reference',
      intro: label === undefined ? (isAtCursor ? AT_CURSOR : AT_END) : undefined,
      submit: one ? 'Save reference' : 'Add reference',
      fields: old.asWritten
        ? [source]
        : [
            source,
            {
              name: 'address',
              label: 'Web address, if it has one',
              value: old.address,
              inputMode: 'url',
            },
            {
              name: 'date',
              label: 'Date, if you know it',
              hint: 'For example: July 4, 1921, or spring 1951.',
              value: old.date,
            },
          ],
      check: (values) => {
        if (!values.source.trim()) return { source: 'Say where the fact comes from.' };
        if (!old.asWritten && webAddress(values.address) === null)
          return { address: 'This isn’t a web address. Check it, or leave it empty.' };
        if (label === undefined) {
          placed = addReference(text.value, null, toFields(values));
          return placed ? null : { source: NO_ROOM };
        }
        changed = changeReference(text.value, label, toFields(values));
        return changed ? null : { source: BY_HAND };
      },
    });
    if (!answer) return;
    if (label !== undefined) {
      // The same words again are no change.
      const isNew = !one?.text || JSON.stringify(toFields(answer)) !== JSON.stringify(old);
      if (changed && isNew) write(changed);
      const now = find(label);
      buttonFor('change', label)?.focus();
      if (now && isNew) say(`You changed ${nameOf(now)}.`);
      return;
    }
    // `check` filled it in, which the compiler can't see.
    const added = placed as ReturnType<typeof addReference>;
    if (!added) return;
    let where: 'cursor' | 'end' | null = 'end';
    if (surface.visual) {
      where = surface.visual.addMark(added.label, referenceText(toFields(answer)));
      draw();
    }
    // The visual editor can stop while the form is open, and what the author wrote must not go.
    else write(added.edits);
    if (!where) return say(NO_ROOM);
    const now = find(added.label);
    if (now)
      say(
        where === 'end'
          ? `You added ${nameOf(now)} at the end of your text.`
          : `You added ${nameOf(now)}.`,
      );
  };

  const useAgain = (label: string) => {
    const one = find(label);
    if (!one) return;
    if (surface.visual) {
      const where = surface.visual.addMark(one.label);
      draw();
      return say(where ? `You used ${nameOf(one)} again.` : NO_ROOM);
    }
    if (!surface.wasInText)
      return say('Put the cursor in your text where the reference goes, then press “Use again”.');
    const placed = useReference(text.value, text.selectionEnd, label);
    if (!placed) return say(NO_ROOM);
    write(placed.edits);
    const after = placed.at + `[^${placed.label}]`.length;
    text.setSelectionRange(after, after);
    say(`You used ${nameOf(one)} again.`);
  };

  const remove = (label: string) => {
    surface.visual?.finish();
    const one = find(label);
    if (!one) return;
    const edits = removeReference(text.value, label);
    if (!edits) return say(BY_HAND);
    const name = nameOf(one);
    const scrolled = text.scrollTop;
    const undo = write(edits);
    text.scrollTop = scrolled;
    say(`You removed ${name}.`, undo, `removing ${name}`);
  };

  /** Selects a mark, and the next one if that one is selected already. */
  const show = (label: string) => {
    const one = find(label);
    if (!one?.marks.length) return;
    const tell = (index: number) =>
      say(
        one.marks.length === 1
          ? `The mark of ${nameOf(one)} is selected in your text.`
          : `Mark ${index + 1} of ${one.marks.length} of ${nameOf(one)} is selected in your text.`,
      );
    if (surface.visual) {
      const index = surface.visual.selectMark(one.label);
      if (index !== null) tell(index);
      return;
    }
    const current = one.marks.findIndex(
      ({ start, end }) => start === text.selectionStart && end === text.selectionEnd,
    );
    const next = (current + 1) % one.marks.length;
    const mark = one.marks[next];
    if (!mark) return;
    select(mark.start, mark.end);
    tell(next);
  };

  /** Selects a part of the text and scrolls to it. Not every browser does that by itself. */
  const select = (start: number, end: number) => {
    if (surface.visual) {
      if (surface.visual.select(start)) return;
      // The visual text doesn't show what a reference says, but the list does.
      const one = readNow().references.find(({ definitions }) =>
        definitions.some((place) => place.start <= start && start <= place.end),
      );
      if (one) buttonFor('change', one.label)?.focus();
      return;
    }
    text.focus();
    text.setSelectionRange(start, end);
    text.scrollTop = Math.max(0, caretInText(text, start).top - text.clientHeight / 2);
  };

  let drawn = '';
  const drawReferences = (all: readonly Reference[]) => {
    const now = JSON.stringify(
      all.map((one) => [one.label, one.number, one.text, one.marks.length]),
    );
    // A list that is drawn again loses the focus inside it.
    if (now === drawn) return;
    drawn = now;
    references.hidden = !all.length;
    list.replaceChildren(
      ...all.map((one) => {
        const item = document.createElement('li');
        if (one.number === null) item.className = 'text-reference--unused';
        else item.value = one.number;
        const words = document.createElement('p');
        words.textContent = one.text
          ? referencePlainText(one.text)
          : 'It doesn’t say where the fact comes from yet.';
        if (!one.marks.length) words.append(' (Nothing in the text points to it.)');
        const actions = document.createElement('div');
        actions.className = 'text-reference-actions';
        const name = nameOf(one);
        const action = (kind: string, visible: string, full: string, run: () => void) => {
          const button = newButton(visible);
          button.setAttribute('aria-label', full);
          button.dataset.action = kind;
          button.dataset.label = one.label;
          button.addEventListener('click', run);
          actions.append(button);
        };
        if (one.marks.length)
          action('find', 'Find in text', `Find in text: ${name}`, () => show(one.label));
        if (one.text) action('use', 'Use again', `Use again: ${name}`, () => useAgain(one.label));
        action('change', 'Change', `Change ${name}`, () => void referenceForm(one.label));
        action('remove', 'Remove', `Remove ${name}`, () => remove(one.label));
        item.append(words, actions);
        return item;
      }),
    );
  };

  /**
   * The hints that show, by their words and how many came before with the same ones, so a screen
   * reader reads only the new ones.
   */
  const shown = new Map<string, { item: HTMLLIElement; hint: TextHint }>();
  const drawHints = (all: readonly TextHint[]) => {
    // Something unfinished on the line that the author types is no mistake yet.
    const typing = document.activeElement === text ? text.selectionStart : -1;
    const lineOf = (at: number) => text.value.lastIndexOf('\n', at - 1);
    const isWritingAt = (start: number) =>
      surface.visual
        ? surface.visual.isWritingAt(start)
        : typing >= 0 && lineOf(start) === lineOf(typing);
    const due = all.filter((hint) => !(hint.isUnfinished && isWritingAt(hint.start)));
    const now = new Map(
      due.slice(0, MAX_HINTS).map((hint, i) => {
        const earlier = due.slice(0, i).filter((other) => other.words === hint.words).length;
        return [`${earlier} ${hint.words}`, hint];
      }),
    );
    for (const [key, { item }] of shown)
      if (!now.has(key)) {
        item.remove();
        shown.delete(key);
      }
    for (const [key, hint] of now) {
      const { words } = hint;
      const old = shown.get(key);
      if (old) {
        old.hint = hint;
        continue;
      }
      const item = document.createElement('li');
      const button = newButton(hint.fix === undefined ? 'Show me' : 'Fix it');
      button.setAttribute('aria-label', `${button.textContent}: ${words}`);
      const entry = { item, hint };
      button.addEventListener('click', () => {
        surface.visual?.finish();
        const { start, end, fix } = entry.hint;
        // The text can have changed since the hints were drawn.
        const current = readNow().hints.some(
          (one) => one.words === words && one.start === start && one.fix === fix,
        );
        if (!current) return draw();
        if (fix === undefined) return select(start, end);
        say('Fixed.', write([{ start, end, text: fix }]));
      });
      item.append(Object.assign(document.createElement('span'), { textContent: words }), button);
      hints.append(item);
      shown.set(key, entry);
    }
    const rest = due.length - now.size;
    more.hidden = rest <= 0;
    more.textContent = rest > 0 ? `And ${rest} more.` : '';
  };

  let timer: number | undefined;
  const draw = () => {
    window.clearTimeout(timer);
    const { references, hints } = readNow();
    drawReferences(references);
    drawHints(hints);
  };
  const later = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(draw, PAUSE_MS);
  };
  text.addEventListener('input', (event) => {
    // What a button did is old news, and its "Undo" would no longer fit.
    if (!(event instanceof InputEvent && event.inputType === TIDYING)) status.replaceChildren();
    later();
  });
  // A draft that comes back fills the field, and says so with this event.
  text.addEventListener('change', () => {
    // A restored draft is another text, so the message and its button no longer fit.
    if (text.value !== saidFor) status.replaceChildren();
    later();
  });
  text.addEventListener('blur', later);
  draw();

  // A line break, and not a key, because the keyboard of a phone often reports no key. Shift
  // counts only if its own key went down: an iPhone can report it with Return while it writes
  // capital letters by itself.
  let isShift = false;
  text.addEventListener('keydown', (event) => {
    if (event.key === 'Shift') isShift = true;
    else if (!event.shiftKey) isShift = false;
  });
  text.addEventListener('keyup', (event) => {
    if (event.key === 'Shift') isShift = false;
  });
  text.addEventListener('blur', () => (isShift = false));
  text.addEventListener('beforeinput', (event) => {
    if (event.inputType !== 'insertLineBreak' || event.isComposing || isShift) return;
    if (text.selectionStart !== text.selectionEnd) return;
    const edit = listLineBreak(text.value, text.selectionStart);
    if (!edit) return;
    event.preventDefault();
    if (edit.text) return replace(text, edit, edit.text);
    // Not every browser inserts nothing, so the empty item goes with the delete command.
    text.setSelectionRange(edit.start, edit.end);
    if (document.execCommand('delete')) return;
    text.value = applyEdits(text.value, [edit]);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });

  const photoButton = form.querySelector<HTMLButtonElement>('[data-add-photo] button');
  return {
    addReference: () => void referenceForm(),
    changeReference: (label) => void referenceForm(find(label)?.label),
    askForPage: linkForm,
    ask: askInDialog,
    addPhoto: photoButton && (() => photoButton.click()),
    say,
  };
}

/**
 * Asks which page a link leads to. `old` is the link to change, and `remove` takes it away. Null if
 * the author closed the form.
 */
async function linkForm(
  selected: string,
  old?: PageLink,
  remove?: () => void,
): Promise<PageLink | null> {
  const words = selected.replace(/\s+/g, ' ').trim();
  /** The suggestion that filled the field, until the author changes the field again. */
  let chosen: FoundPage | null = null;
  const targetOf = (value: string) => (chosen?.title === value ? chosen.target : value);
  const answer = await askInDialog<'page' | 'words'>({
    title: old ? 'Change the link' : 'Link to a page',
    submit: old ? 'Save link' : 'Add link',
    fields: [
      {
        name: 'page',
        label: 'Page',
        hint: 'Type a few letters and choose a page. You can also name a page that nobody has written yet.',
        value: old?.target ?? words,
        setUp: (field) => suggestPages(field, (found) => (chosen = found)),
      },
      {
        name: 'words',
        label: 'Words in the text, if not its name',
        value: old?.words ?? words,
      },
    ],
    ...(remove && { remove: { label: 'Remove link', run: remove } }),
    check: ({ page }) => {
      const problem = linkTargetProblem(targetOf(page));
      return problem ? { page: problem } : null;
    },
  });
  if (!answer) return null;
  const picked = chosen as FoundPage | null;
  const isPicked = picked?.title === answer.page;
  return {
    target: isPicked ? picked.target : answer.page,
    words: answer.words.trim() || (isPicked ? picked.words : ''),
  };
}

interface FoundPage {
  title: string;
  detail: string;
  target: string;
  words: string;
}

/** Pages from the search of the site, and then the entries that the text box suggests too. */
function suggestPages(
  field: HTMLInputElement | HTMLTextAreaElement,
  choose: (page: FoundPage) => void,
): void {
  let entries: Entry[] | null = null;
  let found: FoundPage[] = [];
  let request = 0;
  const load = async (address: string): Promise<unknown> => {
    const response = await fetch(address);
    if (!response.ok) throw new Error(`${response.status}`);
    return response.json();
  };
  addSuggestList<FoundPage>(field, {
    label: 'Pages',
    ready: async () => {
      const mine = ++request;
      const query = field.value.trim();
      found = [];
      if (query.length < 2) return true;
      // A pause in typing, so each letter is no search of its own.
      await new Promise((resolve) => window.setTimeout(resolve, 200));
      if (mine !== request) return false;
      try {
        entries ??= parseEntries(await load('/search/entries'));
        const body = await load(`/search/suggest?q=${encodeURIComponent(query)}`);
        // A later search can answer first.
        if (mine !== request) return false;
        const { results = [] } = body as {
          results?: { title: string; path: string; kind: string }[];
        };
        const pages = results
          // Description pages have the names of their entries, which come below.
          .filter(({ path }) => /^\/[a-z0-9-]+$/.test(path))
          .slice(0, 6)
          .map(({ title, path, kind }) => ({
            title,
            detail: kind,
            ...pageTarget(title, path.slice(1)),
          }));
        const names = findLinks(entries, query, 4).map(({ name, path }) => ({
          title: name,
          detail: path,
          target: path,
          words: '',
        }));
        found = [...pages, ...names];
        return true;
      } catch {
        return false;
      }
    },
    find: () => found,
    draw: ({ title, detail }) => ({ title, detail }),
    choose: (page) => {
      field.value = page.title;
      choose(page);
    },
  });
}

function newButton(label: string): HTMLButtonElement {
  return Object.assign(document.createElement('button'), {
    type: 'button',
    textContent: label,
  });
}
