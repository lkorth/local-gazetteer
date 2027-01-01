/**
 * The editor's progressive enhancements. The editor works without this script: it is a
 * plain form. With the script, the browser also:
 *
 * - keeps a draft of the form while you type, and offers it back after a crash or a lost
 *   connection. The offered draft stays until you decide about it or publish
 * - warns before you leave the page with unsaved changes
 * - says when the connection is gone
 * - offers a button that resets the form to the published page
 * - deletes every draft at sign-out
 * - suggests tags, place types and links to entries (helpers.ts)
 * - lists the references, continues lists, gives hints about likely mistakes, and has the forms
 *   for references and page links (text-tools.ts)
 * - loads the visual editor, unless someone chose Markdown (visual-switch.ts)
 * - tells a screen reader what another kind of page removes
 * - sends a photo and puts it in the text, or makes it the main photo (photo-dialog.ts)
 *
 * Unit tests cover the logic in drafts.ts, draft-session.ts, entries.ts, photo-place.ts and photo-turn.ts. The
 * end-to-end tests cover the rest.
 */
import { addSuggestions } from './helpers.js';
import type { MainPhotoChoice } from './main-photo.js';
import { mainPhotoChoice } from './main-photo.js';
import { addPhotoDialog } from './photo-dialog.js';
import { writingSurface } from './surface.js';
import type { Surface } from './surface.js';
import { addTextTools } from './text-tools.js';
import { addVisualSwitch } from './visual-switch.js';
import type { Offer, SentStorage } from './draft-session.js';
import { DraftSession, removeArrived } from './draft-session.js';
import type { DraftStart, DraftStorage } from './drafts.js';
import {
  ANSWERS_PREFIX,
  DraftStore,
  EVENT_CATEGORY_PREFIX,
  MAIN_PHOTO,
  OTHER_PLACE_TYPE_PREFIX,
  PASTED_MAIN_PHOTO,
  SIGNED_OUT_KEY,
  describeAge,
  newWords,
  restoredMainPhoto,
  startNote,
} from './drafts.js';

const FIELDS = [
  'title',
  'type',
  'place_type',
  'former',
  'area',
  'address_street',
  'address_locality',
  'address_postal_code',
  'lat',
  'lng',
  'tags',
  MAIN_PHOTO,
  PASTED_MAIN_PHOTO,
  'summary',
  'body',
  'edit_summary',
];
const SAVE_DELAY_MS = 1000;

type FieldElement = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function isCheckbox(element: FieldElement): element is HTMLInputElement {
  return element instanceof HTMLInputElement && element.type === 'checkbox';
}

/** In place of a storage that is turned off. The author then reads that nothing is saved. */
const NO_STORAGE: DraftStorage = {
  length: 0,
  key: () => null,
  getItem: () => null,
  setItem: () => {
    throw new Error('Storage is turned off');
  },
  removeItem: () => undefined,
};

function openStore(): DraftStore {
  try {
    return new DraftStore(window.localStorage);
  } catch {
    return new DraftStore(NO_STORAGE);
  }
}

/** The storage of this tab, or none if the browser has it turned off. */
function openTabStorage(): SentStorage {
  try {
    return window.sessionStorage;
  } catch {
    return NO_STORAGE;
  }
}

/** The actions that send the text to the page. The second one is the choice between two versions. */
const SENDING = ['publish', 'combine'];

function setUpEditor(
  form: HTMLFormElement,
  store: DraftStore,
  choice: MainPhotoChoice | null,
  surface: Surface | null,
): DraftSession {
  const banner = form.querySelector<HTMLElement>('.editor-draft');
  const connection = form.querySelector<HTMLElement>('.editor-connection');
  /** Of a set of radio buttons, the one that is chosen. */
  const field = (name: string) => {
    const found = form.elements.namedItem(name);
    return (
      found instanceof RadioNodeList ? form.querySelector(`input[name="${name}"]:checked`) : found
    ) as FieldElement | null;
  };
  const menus = form.querySelectorAll<HTMLSelectElement>(
    `select[name^="${OTHER_PLACE_TYPE_PREFIX}"], select[name^="${EVENT_CATEGORY_PREFIX}"]`,
  );
  // A box, or a hidden field if the server could not show the question.
  const answers = form.querySelectorAll<HTMLInputElement>(`input[name^="${ANSWERS_PREFIX}"]`);
  const names = [...FIELDS, ...Array.from([...menus, ...answers], ({ name }) => name)];
  const read = () =>
    Object.fromEntries(
      names.map((name) => {
        const element = field(name);
        return [name, element && (!isCheckbox(element) || element.checked) ? element.value : ''];
      }),
    );
  /** The kinds of page that a field is for. The form can lack a menu that a draft has. */
  const kindsOf = (name: string) => {
    if (name.startsWith(EVENT_CATEGORY_PREFIX)) return form.dataset.eventKinds;
    if (name.startsWith(OTHER_PLACE_TYPE_PREFIX)) return form.dataset.placeKinds;
    return field(name)?.closest<HTMLElement>('[data-kinds]')?.dataset.kinds;
  };
  // The form leaves out a field when the site has nothing to choose, for example after the last
  // event category retired. A draft can still hold a choice, so the author gets a menu for it.
  const addMissing = (values: Record<string, string>) => {
    for (const [name, value] of Object.entries(values)) {
      const words = name.startsWith(EVENT_CATEGORY_PREFIX)
        ? 'Event category'
        : name.startsWith(OTHER_PLACE_TYPE_PREFIX)
          ? 'Also listed as'
          : name === 'area'
            ? form.dataset.areaLabel
            : undefined;
      if (words === undefined || !value || field(name)) continue;
      const menu = document.createElement('select');
      menu.name = name;
      menu.add(new Option('None', ''));
      const label = document.createElement('label');
      label.append(`${words} `, menu);
      const holder = document.createElement('div');
      holder.className = 'field';
      const kinds = kindsOf(name);
      if (kinds) holder.dataset.kinds = kinds;
      holder.append(label);
      form.querySelector('.editor-fields')?.append(holder);
      if (!names.includes(name)) names.push(name);
    }
  };
  const write = (draft: Record<string, string>) => {
    addMissing(draft);
    const values = { ...draft };
    const mainPhoto = choice && restoredMainPhoto(draft, choice.offered());
    if (mainPhoto) {
      const { chosen, isNew, pasted } = mainPhoto;
      // The words of the server for a photo that it knows nothing about.
      if (isNew) choice.offer(chosen, `The photo at ${chosen}`);
      choice.check(chosen);
      values[PASTED_MAIN_PHOTO] = pasted;
    }
    const written: FieldElement[] = [];
    for (const name of names) {
      // The value of a radio button says which photo it is, so it stays.
      if (name === MAIN_PHOTO) continue;
      const element = field(name);
      const locked = element instanceof HTMLSelectElement ? false : element?.readOnly;
      const value = values[name];
      if (!element || locked || element.type === 'hidden' || value === undefined) continue;
      // The value of a checkbox says what a checked one sends, so it stays. A question that is
      // ticked already stays ticked, because the author may have come from it.
      if (isCheckbox(element)) {
        element.checked = value !== '' || (name.startsWith(ANSWERS_PREFIX) && element.checked);
        // A tick must not hide among the questions that fold away.
        const folded = element.closest('details');
        if (folded && element.checked) folded.open = true;
      } else element.value = value;
      written.push(element);
      // An entry can retire after the draft was saved. Keep the choice, so the author sees it.
      if (element instanceof HTMLSelectElement && element.value !== value)
        element.add(new Option(`${value} (not in use)`, value, true, true));
    }
    // The map moves its marker after this event. It reads two fields, so both are filled first.
    for (const element of written) element.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const setStart = ({ base, waiting }: DraftStart) => {
    // The server then compares the text with what it started from, and shows what it misses.
    for (const [name, value] of [
      ['base_revision_id', base === 'new' ? '' : base],
      ['waiting_revision_id', waiting],
    ] as const) {
      const input = form.elements.namedItem(name);
      if (input instanceof HTMLInputElement) input.value = value;
    }
  };
  const session = new DraftSession(
    form.dataset.draft ?? '',
    { base: form.dataset.base ?? 'new', waiting: form.dataset.waiting ?? '' },
    form.dataset.unsaved !== undefined,
    { read, write, setStart, kindsOf },
    store,
    openTabStorage(),
    undefined,
    form.dataset.merged !== undefined,
  );
  let timer: number | undefined;
  let isOffline = false;

  // In a place of its own, because the banner can hold an offer that nobody answered yet.
  const tellConnection = () => {
    const message = session.isSignedOut
      ? 'You signed out in another tab, so this browser doesn’t keep a copy of your changes. Sign in again in another tab, and publish before you leave this page.'
      : isOffline
        ? session.isSaved
          ? 'You’re offline. Your changes are saved in this browser. Publish when the connection is back.'
          : 'You’re offline, and this browser can’t keep a copy of your changes. Leave this page open, and publish when the connection is back.'
        : session.isSaved
          ? ''
          : 'This browser can’t keep a copy of your changes. Publish before you leave this page.';
    if (!connection || connection.textContent === message) return;
    connection.replaceChildren(
      ...(message ? [Object.assign(document.createElement('p'), { textContent: message })] : []),
    );
    connection.hidden = !message;
  };
  const save = () => {
    window.clearTimeout(timer);
    session.save();
    tellConnection();
  };

  const paragraph = (textContent: string) =>
    Object.assign(document.createElement('p'), { textContent });
  /** Says what one of the buttons did, above the offers. */
  let answer: HTMLElement | null = null;
  const showOffers = () => {
    if (!banner) return;
    const { offers } = session;
    const isOne = offers.length === 1;
    const parts = offers.flatMap((offer, i) => {
      const age = describeAge(offer.draft.savedAt, new Date());
      const words = isOne ? '' : newWords(offer.draft.fields.body, session.shown.body);
      const about = paragraph(
        [
          `You have unsaved changes from ${age}.`,
          words && `They include “${words}”`,
          startNote(offer.draft, session.loaded),
        ]
          .filter(Boolean)
          .join(' '),
      );
      about.id = `draft-${i + 1}`;
      const buttons = document.createElement('div');
      buttons.className = 'editor-draft-actions';
      for (const [label, action] of [
        [isOne ? 'Restore my changes' : `Restore the changes from ${age}`, restore],
        [isOne ? 'Discard changes' : `Discard the changes from ${age}`, discard],
      ] as const) {
        const button = Object.assign(document.createElement('button'), {
          type: 'button',
          textContent: label,
        });
        // Two drafts can have the same age.
        if (!isOne) button.setAttribute('aria-describedby', about.id);
        button.addEventListener('click', () => action(offer, age));
        buttons.append(button);
      }
      return [about, buttons];
    });
    if (parts.length)
      parts.push(
        paragraph(
          'You can also keep writing without them. This browser keeps them until you publish.',
        ),
      );
    banner.setAttribute('role', 'status');
    banner.replaceChildren(...(answer ? [answer] : []), ...parts);
    banner.hidden = !answer && !parts.length;
  };
  /**
   * Says what a button in the banner did. The banner takes the focus, because the button is
   * gone. A field would open the keyboard of a phone. The focus reads the banner, so until the
   * focus leaves, the banner is no live region that would read it again.
   */
  const say = (message: string) => {
    answer = paragraph(message);
    showOffers();
    if (!banner) return;
    banner.removeAttribute('role');
    banner.tabIndex = -1;
    banner.addEventListener(
      'blur',
      () => {
        banner.removeAttribute('tabindex');
        banner.setAttribute('role', 'status');
      },
      { once: true },
    );
    banner.focus();
  };
  const restore = (offer: Offer) => {
    window.clearTimeout(timer);
    // What the draft keeps of the text of now is all of it.
    surface?.visual?.finish();
    session.restore(offer);
    tellConnection();
    say('Your changes are back in the form. They aren’t published yet.');
  };
  const discard = (offer: Offer, age: string) => {
    session.discard(offer);
    say(
      session.offers.length
        ? `The changes from ${age} are gone.`
        : 'Your unsaved changes are gone.',
    );
  };
  showOffers();
  tellConnection();

  form.addEventListener('input', () => {
    session.isDirty = true;
    if (answer) {
      answer.remove();
      answer = null;
      if (banner && !session.offers.length) banner.hidden = true;
    }
    window.clearTimeout(timer);
    timer = window.setTimeout(save, SAVE_DELAY_MS);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && session.isDirty) save();
  });
  // The browser asks once before it leaves for the answer of the server. If the author stops that,
  // or it fails, the text is still only here, so the next attempt to leave gets the warning again.
  let isSubmitting = false;
  window.addEventListener('beforeunload', (event) => {
    if (session.isDirty && !isSubmitting) event.preventDefault();
    isSubmitting = false;
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) session.comeBack();
  });
  window.addEventListener('storage', ({ key, newValue }) => {
    if (key !== SIGNED_OUT_KEY || newValue === null) return;
    window.clearTimeout(timer);
    session.signOut();
    showOffers();
    if (session.isDirty) tellConnection();
  });
  form.addEventListener('submit', (event) => {
    const button = event.submitter;
    window.clearTimeout(timer);
    // With an answer to every choice, a preview has the changes of someone else too.
    const isSent =
      (button instanceof HTMLButtonElement && SENDING.includes(button.value)) ||
      form.querySelector('[name^="choice_"]') !== null;
    if (isSent) session.publish();
    else if (session.isDirty) session.save();
    tellConnection();
    isSubmitting = true;
  });
  window.addEventListener('offline', () => {
    isOffline = true;
    tellConnection();
  });
  window.addEventListener('online', () => {
    isOffline = false;
    tellConnection();
  });

  // The choices have a button of their own above the fields.
  const actions = form.querySelector('.form-actions:not(.merge *)');
  if (actions) {
    const reset = Object.assign(document.createElement('button'), {
      type: 'button',
      className: 'button-reset',
      textContent: 'Reset changes',
    });
    reset.addEventListener('click', () => {
      const from = form.dataset.waiting
        ? 'your edit that’s waiting for review'
        : 'the published page';
      if (!window.confirm(`Discard all your changes and start again from ${from}?`)) return;
      window.clearTimeout(timer);
      session.reset();
      // The query can hold the title of a new page. After a preview it is gone, and the server
      // then guesses the title from the address.
      window.location.assign(window.location.pathname + window.location.search);
    });
    actions.append(reset);
  }
  return session;
}

/**
 * Announces the note about the fields that another kind of page removes. The stylesheet shows the
 * note, and a screen reader does not say so on its own.
 */
function announceKindNotes(form: HTMLFormElement): void {
  const kind = form.querySelector<HTMLSelectElement>('#f-type');
  const notes = [...form.querySelectorAll<HTMLElement>('.kind-note')];
  if (!kind || !notes.length) return;
  const status = document.createElement('div');
  status.className = 'kind-status visually-hidden';
  status.setAttribute('role', 'status');
  kind.parentElement?.append(status);
  kind.addEventListener('change', () => {
    const shown = notes.filter((note) => note.dataset.kinds?.split(' ').includes(kind.value));
    const text = shown.map((note) => note.textContent).join(' ');
    // The same words again would be read again.
    if (status.textContent !== text) status.textContent = text;
  });
}

const editor = document.querySelector<HTMLFormElement>('form.editor');
const choice = editor && mainPhotoChoice(editor);
const surface = editor && writingSurface(editor.querySelector('textarea[name="body"]'));
if (editor && surface) {
  addSuggestions(editor);
  announceKindNotes(editor);
  addPhotoDialog(editor, choice, surface);
  const forms = addTextTools(editor, surface);
  if (forms) addVisualSwitch(editor, surface, forms);
}

const store = openStore();
// The server shows this after an edit that has a page of its own as its answer, for example
// because it waits for review.
for (const done of document.querySelectorAll<HTMLElement>('[data-clear-draft]'))
  removeArrived(store, openTabStorage(), done.dataset.clearDraft ?? '');
const form = document.querySelector<HTMLFormElement>('form.editor[data-draft]');
const session = form && setUpEditor(form, store, choice, surface);
for (const signOut of document.querySelectorAll<HTMLFormElement>('form[data-clear-drafts]'))
  signOut.addEventListener('submit', () => {
    store.clearAll();
    session?.signOut();
  });
