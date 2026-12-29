/**
 * "Add a photo" without leaving the editor (decision 0025). The form comes from the page that sends
 * a photo without the script, and so do its problems and the line for the text. A photo that is on
 * its way never touches the text of the page, and nothing here throws away what someone typed.
 */
import { replace } from './helpers.js';
import { placePhoto } from './photo-place.js';

const FORM_FAILED = 'The form for photos did not load. Try again in a moment.';
const SIGNED_OUT =
  'You are signed out. Sign in from another tab or window, then come back and press this button again.';
const UNCERTAIN =
  'The answer of the site did not arrive, so your photo may not be saved. Everything is still here. Before you send it again, look if it is among';
const IS_IN = 'The photo is in your text now.';
const WAITS = 'Readers see it after someone approved it.';

type Answer =
  | { kind: 'saved'; line: string; waits: boolean }
  /** The form again, with its problems. */
  | { kind: 'form'; parts: HTMLElement }
  | { kind: 'signed-out' }
  | { kind: 'unknown' };

export function addPhotoDialog(editor: HTMLFormElement): void {
  const holder = editor.querySelector<HTMLElement>('[data-add-photo]');
  const link = holder?.querySelector('a');
  const text = editor.querySelector<HTMLTextAreaElement>('textarea[name="body"]');
  // A browser without dialogs keeps the link, which works too.
  if (!holder || !link || !text || !('HTMLDialogElement' in window)) return;
  const address = link.href;
  // The hint goes away with the first use.
  link.removeAttribute('aria-describedby');
  // Next to the form of the editor, because a form cannot be inside another one.
  const dialog = document.createElement('dialog');
  dialog.className = 'photo-dialog';
  dialog.setAttribute('aria-labelledby', 'photo-dialog-title');
  const title = Object.assign(document.createElement('h2'), {
    id: 'photo-dialog-title',
    textContent: 'Add a photo',
  });
  const content = document.createElement('div');
  dialog.append(title, content);
  document.body.append(dialog);

  const button = newButton('Add a photo', 'button-secondary');
  const status = document.createElement('div');
  status.className = 'photo-status';
  status.setAttribute('role', 'status');
  // Photos that arrived after the dialog was closed. Only their own buttons take them away.
  const saved = document.createElement('div');
  saved.className = 'photo-status';
  saved.setAttribute('role', 'status');
  holder.replaceChildren(button, status, saved);
  /** The status next to the button. It can have a link or a button after its words. */
  const say = (words: string, ...more: Node[]) => {
    const paragraph = document.createElement('p');
    paragraph.append(words, ...more.flatMap((node) => [' ', node]));
    status.replaceChildren(...(words ? [paragraph] : []));
  };

  // Where the author was in the text. A field that nobody used reports its start.
  let wasInText = false;
  text.addEventListener('focus', () => (wasInText = true));
  const insert = (line: string, waits: boolean) => {
    const { at, insert: added } = placePhoto(
      text.value,
      wasInText ? text.selectionEnd : null,
      line,
    );
    replace(text, { start: at, end: at }, added);
    say(waits ? `${IS_IN} ${WAITS}` : IS_IN);
  };

  /** For an author who writes again, so the text and the caret stay as they are. */
  const offer = (description: string, line: string, waits: boolean) => {
    const item = document.createElement('p');
    const words = Object.assign(document.createElement('span'), {
      id: `saved-photo-${++offers}`,
      textContent: `Your photo “${description}” is saved.`,
    });
    const put = newButton('Put it in the text');
    put.setAttribute('aria-describedby', words.id);
    put.addEventListener('click', () => {
      item.remove();
      insert(line, waits);
    });
    item.append(words, ' ', put);
    saved.append(item);
  };
  let offers = 0;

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
      if (!isSending) void send();
    });
  };

  const open = async () => {
    if (form) {
      say('');
      return dialog.showModal();
    }
    if (button.getAttribute('aria-disabled')) return;
    button.setAttribute('aria-disabled', 'true');
    say('Opening the form for photos…');
    const answer = await ask(address);
    button.removeAttribute('aria-disabled');
    if (answer.kind !== 'form')
      return say(answer.kind === 'signed-out' ? SIGNED_OUT : FORM_FAILED, link);
    say('');
    show(answer.parts);
    dialog.showModal();
  };
  button.addEventListener('click', () => void open());

  /** Above the form, for what the page itself has to say. */
  const notice = document.createElement('div');
  notice.tabIndex = -1;
  // So it also has the focus when the dialog opens again.
  notice.autofocus = true;
  const send = async () => {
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
      if (dialog.open) {
        dialog.close();
        return insert(answer.line, answer.waits);
      }
      const description = sent.get('description');
      return offer(typeof description === 'string' ? description : '', answer.line, answer.waits);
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
    else say('Your photo is not in your text yet. Press “Add a photo” to see why.');
  };

  // The browser asks before it throws away a photo, unless the author closed the form and went on.
  let isLeaving = false;
  editor.addEventListener('submit', () => (isLeaving = true));
  window.addEventListener('pageshow', () => (isLeaving = false));
  window.addEventListener('beforeunload', (event) => {
    if (isSending || (!isLeaving && form && isFilled(form))) event.preventDefault();
  });
}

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
