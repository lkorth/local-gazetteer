/**
 * "Add a photo" without leaving the editor (decision 0025). The form comes from the page that sends
 * a photo without the script, and so do its problems and the line for the text. A photo that is on
 * its way never touches the text of the page, and nothing here throws away what someone typed.
 *
 * The same dialog adds a main photo (decision 0026). Each of the two buttons has its own messages.
 */
import { replace } from './helpers.js';
import type { MainPhotoChoice } from './main-photo.js';
import { addressInLine, placePhoto } from './photo-place.js';
import { PhotoTurn } from './photo-turn.js';

const FORM_FAILED = 'The form for photos did not load. Try again in a moment.';
const SIGNED_OUT =
  'You are signed out. Sign in from another tab or window, then come back and press this button again.';
const UNCERTAIN =
  'The answer of the site did not arrive, so your photo may not be saved. Everything is still here. Before you send it again, look if it is among';
const IS_IN = 'The photo is in your text now.';
const IS_MAIN = 'This is the main photo now.';
const WAITS = 'Readers see it after someone approved it.';

type Answer =
  | { kind: 'saved'; line: string; waits: boolean }
  /** The form again, with its problems. */
  | { kind: 'form'; parts: HTMLElement }
  | { kind: 'signed-out' }
  | { kind: 'unknown' };

/** A button that opens the dialog, and what happens with the photo that comes out of it. */
interface Opener {
  button: HTMLButtonElement;
  link: HTMLAnchorElement;
  /** Shows a message next to the button. It can have a link after its words. */
  say: (words: string, ...more: Node[]) => void;
  /** Uses the photo right away, and says so. */
  use: (photo: SavedPhoto) => void;
  /** For an author who does something else by now, so the form stays as it is until they press. */
  offer: (photo: SavedPhoto) => void;
  /** What to say about a photo that has a problem while the dialog is closed. */
  notYet: string;
}

interface SavedPhoto {
  line: string;
  description: string;
  waits: boolean;
}

export function addPhotoDialog(editor: HTMLFormElement, choice: MainPhotoChoice | null): void {
  const text = editor.querySelector<HTMLTextAreaElement>('textarea[name="body"]');
  // A browser without dialogs keeps the links, which work too.
  if (!text || !('HTMLDialogElement' in window)) return;

  // Where the author was in the text. A field that nobody used reports its start.
  let wasInText = false;
  text.addEventListener('focus', () => (wasInText = true));
  const intoText = opener(editor.querySelector('[data-add-photo]'), {
    label: 'Add a photo',
    useLabel: 'Put it in the text',
    notYet: 'Your photo is not in your text yet. Press “Add a photo” to see why.',
    use: ({ line, description }) => {
      const { at, insert } = placePhoto(text.value, wasInText ? text.selectionEnd : null, line);
      replace(text, { start: at, end: at }, insert);
      choice?.offer(addressInLine(line) ?? '', description);
      return IS_IN;
    },
  });
  const asMain =
    choice &&
    opener(editor.querySelector('[data-add-main-photo]'), {
      label: 'Add a main photo',
      useLabel: 'Use as main photo',
      notYet: 'Your main photo is not here yet. Press “Add a main photo” to see why.',
      use: ({ line, description }) => {
        const address = addressInLine(line) ?? '';
        choice.offer(address, description);
        choice.use(address);
        return IS_MAIN;
      },
    });
  const openers = [intoText, asMain].filter((one) => one !== null);
  const [first] = openers;
  if (!first) return;
  const address = first.link.href;
  const turn = new PhotoTurn<Opener>(first);

  // Next to the form of the editor, because a form cannot be inside another one.
  const dialog = document.createElement('dialog');
  dialog.className = 'photo-dialog';
  dialog.setAttribute('aria-labelledby', 'photo-dialog-title');
  const title = Object.assign(document.createElement('h2'), { id: 'photo-dialog-title' });
  const content = document.createElement('div');
  dialog.append(title, content);
  document.body.append(dialog);

  let form: HTMLFormElement | null = null;
  let isSending = false;
  const show = (parts: HTMLElement) => {
    // The editor can have problems of its own with the same ids.
    for (const part of parts.querySelectorAll('[id^="problem-"]')) part.id = `photo-${part.id}`;
    for (const field of parts.querySelectorAll('[aria-describedby]'))
      field.setAttribute(
        'aria-describedby',
        (field.getAttribute('aria-describedby') ?? '').replace(/\bproblem-/g, 'photo-problem-'),
      );
    const old = form;
    form = parts.querySelector('form');
    content.replaceChildren(parts);
    if (!form) return;
    const actions = form.querySelector('.form-actions');
    const close = newButton('Close');
    close.addEventListener('click', () => dialog.close());
    // Its link leaves the editor.
    actions?.querySelector('a')?.remove();
    actions?.append(close);
    const [before, now] = [old, form].map((one) =>
      one?.querySelector<HTMLInputElement>('input[type="file"]'),
    );
    if (before?.files?.length && now) {
      now.files = before.files;
      form.querySelector('[data-choose-again]')?.remove();
    }
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void turn.run(send);
    });
  };

  const open = async (from: Opener) => {
    // A photo that is on its way keeps its button and its title, whichever button opens the dialog.
    const { button, link, say } = turn.press(from);
    title.textContent = button.textContent;
    if (form) {
      say('');
      return dialog.showModal();
    }
    await turn.run(async () => {
      for (const one of openers) one.button.setAttribute('aria-disabled', 'true');
      say('Opening the form for photos…');
      const answer = await ask(address);
      for (const one of openers) one.button.removeAttribute('aria-disabled');
      if (answer.kind !== 'form')
        return say(answer.kind === 'signed-out' ? SIGNED_OUT : FORM_FAILED, link);
      say('');
      show(answer.parts);
      dialog.showModal();
    });
  };
  for (const one of openers) one.button.addEventListener('click', () => void open(one));

  /** Above the form, for what the page itself has to say. */
  const notice = document.createElement('div');
  notice.tabIndex = -1;
  // So it also has the focus when the dialog opens again.
  notice.autofocus = true;
  const send = async (from: Opener) => {
    if (!form) return;
    isSending = true;
    const sent = new FormData(form);
    forgetProblems(content);
    notice.className = 'notice';
    notice.setAttribute('role', 'status');
    notice.replaceChildren(
      Object.assign(document.createElement('p'), {
        textContent: 'Sending your photo. This can take a minute.',
      }),
    );
    content.before(notice);
    notice.focus();
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (submit) submit.disabled = true;
    const answer = await ask(address, sent);
    isSending = false;
    if (submit) submit.disabled = false;
    notice.remove();
    if (answer.kind === 'saved') {
      form = null;
      content.replaceChildren();
      const description = sent.get('description');
      const photo = {
        line: answer.line,
        description: typeof description === 'string' ? description : '',
        waits: answer.waits,
      };
      if (!dialog.open) return from.offer(photo);
      dialog.close();
      return from.use(photo);
    }
    if (answer.kind === 'form') show(answer.parts);
    else {
      const photos = Object.assign(document.createElement('a'), {
        href: address.replace(/\/new$/, ''),
        target: '_blank',
        textContent: 'your photos (opens in a new tab)',
      });
      const words = document.createElement('p');
      words.append(`${UNCERTAIN} `, photos, '.');
      notice.className = 'notice notice--warning';
      notice.setAttribute('role', 'alert');
      notice.replaceChildren(words);
      content.before(notice);
    }
    if (dialog.open) (dialog.querySelector<HTMLElement>('[autofocus]') ?? notice).focus();
    else from.say(from.notYet);
  };

  // The browser asks before it throws away a photo, unless the author closed the form and went on.
  let isLeaving = false;
  editor.addEventListener('submit', () => (isLeaving = true));
  window.addEventListener('pageshow', () => (isLeaving = false));
  window.addEventListener('beforeunload', (event) => {
    if (isSending || (!isLeaving && form && isFilled(form))) event.preventDefault();
  });
}

/** Puts a button in place of the link in `holder`, with room for messages. */
function opener(
  holder: HTMLElement | null,
  words: {
    label: string;
    /** The button for a photo that arrived after the dialog was closed. */
    useLabel: string;
    notYet: string;
    /** Returns what to say. */
    use: (photo: SavedPhoto) => string;
  },
): Opener | null {
  const link = holder?.querySelector('a');
  if (!holder || !link) return null;
  // The hint goes away with the first use.
  link.removeAttribute('aria-describedby');
  const button = newButton(words.label, 'button-secondary');
  const status = document.createElement('div');
  status.className = 'photo-status';
  status.setAttribute('role', 'status');
  // Photos that arrived after the dialog was closed. Only their own buttons take them away.
  const saved = document.createElement('div');
  saved.className = 'photo-status';
  saved.setAttribute('role', 'status');
  holder.replaceChildren(button, status, saved);
  const say: Opener['say'] = (message, ...more) => {
    const paragraph = document.createElement('p');
    paragraph.append(message, ...more.flatMap((node) => [' ', node]));
    status.replaceChildren(...(message ? [paragraph] : []));
  };
  const use: Opener['use'] = (photo) => {
    const done = words.use(photo);
    say(photo.waits ? `${done} ${WAITS}` : done);
  };
  return {
    button,
    link,
    say,
    use,
    notYet: words.notYet,
    offer: (photo) => {
      const item = document.createElement('p');
      const what = Object.assign(document.createElement('span'), {
        id: `saved-photo-${++offers}`,
        textContent: `Your photo “${photo.description}” is saved.`,
      });
      const put = newButton(words.useLabel);
      put.setAttribute('aria-describedby', what.id);
      put.addEventListener('click', () => {
        item.remove();
        use(photo);
      });
      item.append(what, ' ', put);
      saved.append(item);
    },
  };
}
let offers = 0;

/** Takes away what the site said about the last attempt. */
function forgetProblems(content: Element): void {
  content.querySelector('.notice--error')?.remove();
  for (const field of content.querySelectorAll('[aria-invalid]')) {
    field.removeAttribute('aria-invalid');
    const hints = (field.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .filter((id) => !id.startsWith('photo-problem-'));
    if (hints.length) field.setAttribute('aria-describedby', hints.join(' '));
    else field.removeAttribute('aria-describedby');
  }
}

function newButton(label: string, className = ''): HTMLButtonElement {
  return Object.assign(document.createElement('button'), {
    type: 'button',
    className,
    textContent: label,
  });
}

/** Asks for the form, or sends it, and takes what matters out of the page that comes back. */
async function ask(address: string, body?: FormData): Promise<Answer> {
  try {
    const response = await fetch(address, {
      ...(body && { method: 'POST', body }),
      headers: { accept: 'text/html' },
    });
    if (new URL(response.url).pathname === '/login') return { kind: 'signed-out' };
    const page = new DOMParser().parseFromString(await response.text(), 'text/html');
    const line = page.querySelector<HTMLInputElement>('input[data-photo-line]');
    if (line)
      return { kind: 'saved', line: line.value, waits: line.dataset.photoLine === 'waiting' };
    const parts = page.querySelector<HTMLElement>('[data-photo-parts]');
    return parts ? { kind: 'form', parts: document.adoptNode(parts) } : { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }
}

/** True if someone typed something or chose a file. */
function isFilled(form: HTMLFormElement): boolean {
  return [
    ...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'textarea, input:not([type="hidden"], [type="radio"])',
    ),
  ].some((field) => field.value.trim() !== '');
}
