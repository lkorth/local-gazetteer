/**
 * References for people who don't write Markdown (decision 0036): the form for one, and the list
 * of them below the text. The logic that reads and writes the text is in core. This file only
 * shows it, and changes the text box so that the browser can undo each change.
 */
import {
  addReference,
  asOneEdit,
  changeReference,
  listReferences,
  referenceFields,
  referencePlainText,
  removeReference,
  useReference,
  webAddress,
} from '@local-gazetteer/core/writing';
import type { Edit, Reference, ReferenceFields } from '@local-gazetteer/core/writing';
import { askInDialog } from './form-dialog.js';
import { caretInText, replace } from './helpers.js';

/** A pause in typing before the list changes. */
const PAUSE_MS = 800;

const NO_ROOM =
  'There’s no place for it. A block of code or a comment in your text has no end, so close it first.';
const BY_HAND =
  'Change this one in the text, because the form would change other things there too.';
const AT_CURSOR = 'A small number marks it in your text, right where your cursor is.';
const AT_END =
  'A small number marks it at the end of your text. To put it somewhere else, press “Cancel” and put the cursor there first.';

export function addTextTools(form: HTMLFormElement): void {
  const text = form.querySelector<HTMLTextAreaElement>('textarea[name="body"]');
  const field = text?.parentElement;
  if (!text || !field || !('HTMLDialogElement' in window)) return;

  // Where the author was in the text. A field that nobody used reports its start.
  let wasInText = false;
  text.addEventListener('focus', () => (wasInText = true));
  const caret = () => (wasInText ? text.selectionEnd : null);

  const bar = Object.assign(document.createElement('div'), { className: 'text-tools' });
  const referenceButton = newButton('Add a reference', 'button-secondary');
  bar.append(referenceButton);
  text.before(bar);
  // The buttons say what the syntax for a reference said.
  field.querySelector('[data-without-script]')?.remove();

  const status = Object.assign(document.createElement('div'), { className: 'text-status' });
  status.setAttribute('role', 'status');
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
  text.after(status, references);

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
    replace(text, edit, edit.text);
    const after = text.value;
    draw();
    return () => {
      if (text.value !== after) return;
      const end = edit.start + edit.text.length;
      replace(text, { start: edit.start, end }, before.slice(edit.start, edit.end));
      draw();
      say('It’s back.');
    };
  };

  /** The references of the text as it is now. Reading a long text takes a moment. */
  let read: { value: string; references: Reference[] } | null = null;
  const referencesNow = () => {
    const { value } = text;
    if (read?.value !== value) read = { value, references: listReferences(value) };
    return read.references;
  };
  const find = (label: string) => referencesNow().find((one) => one.label === label);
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
    const at = caret();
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
      intro: label === undefined ? (wasInText ? AT_CURSOR : AT_END) : undefined,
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
          placed = addReference(text.value, at, toFields(values));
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
    putMark(added);
    const now = find(added.label);
    if (now)
      say(
        at === null
          ? `You added ${nameOf(now)} at the end of your text.`
          : `You added ${nameOf(now)}.`,
      );
  };

  /** Writes the edits of a new mark, and leaves the cursor after it. */
  const putMark = ({ edits, at, label }: NonNullable<ReturnType<typeof addReference>>) => {
    write(edits);
    const after = at + `[^${label}]`.length;
    text.setSelectionRange(after, after);
  };

  const useAgain = (label: string) => {
    const one = find(label);
    if (!one) return;
    const at = caret();
    if (at === null)
      return say('Put the cursor in your text where the reference goes, then press “Use again”.');
    const placed = useReference(text.value, at, label);
    if (!placed) return say(NO_ROOM);
    putMark(placed);
    say(`You used ${nameOf(one)} again.`);
  };

  const remove = (label: string) => {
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
    const current = one.marks.findIndex(
      ({ start, end }) => start === text.selectionStart && end === text.selectionEnd,
    );
    const next = (current + 1) % one.marks.length;
    const mark = one.marks[next];
    if (!mark) return;
    select(mark.start, mark.end);
    say(
      one.marks.length === 1
        ? `The mark of ${nameOf(one)} is selected in your text.`
        : `Mark ${next + 1} of ${one.marks.length} of ${nameOf(one)} is selected in your text.`,
    );
  };

  /** Selects a part of the text and scrolls to it. Not every browser does that by itself. */
  const select = (start: number, end: number) => {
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

  let timer: number | undefined;
  const draw = () => {
    window.clearTimeout(timer);
    drawReferences(referencesNow());
  };
  const later = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(draw, PAUSE_MS);
  };
  text.addEventListener('input', () => {
    // What a button did is old news, and its "Undo" would no longer fit.
    status.replaceChildren();
    later();
  });
  // A draft that comes back fills the field, and says so with this event.
  text.addEventListener('change', () => {
    // A restored draft is another text, so the message and its button no longer fit.
    if (text.value !== saidFor) status.replaceChildren();
    later();
  });
  draw();

  referenceButton.addEventListener('click', () => void referenceForm());
}

function newButton(label: string, className = ''): HTMLButtonElement {
  return Object.assign(document.createElement('button'), {
    type: 'button',
    className,
    textContent: label,
  });
}
