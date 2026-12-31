/**
 * The editor's progressive enhancements. The editor works without this script: it is a
 * plain form. With the script, the browser also:
 *
 * - keeps a draft of the form while you type, and offers it back after a crash or a lost
 *   connection
 * - warns before you leave the page with unsaved changes
 * - says when the connection is gone
 * - offers a button that resets the form to the published page
 * - deletes every draft at sign-out
 * - suggests tags, place types and links to entries (helpers.ts)
 * - tells a screen reader what another kind of page removes
 * - sends a photo and puts it in the text, or makes it the main photo (photo-dialog.ts)
 *
 * Unit tests cover the logic in drafts.ts, entries.ts, photo-place.ts and photo-turn.ts. The
 * end-to-end tests cover the rest.
 */
import { addSuggestions } from './helpers.js';
import type { MainPhotoChoice } from './main-photo.js';
import { mainPhotoChoice } from './main-photo.js';
import { addPhotoDialog } from './photo-dialog.js';
import {
  ANSWERS_PREFIX,
  DraftStore,
  EVENT_CATEGORY_PREFIX,
  MAIN_PHOTO,
  OTHER_PLACE_TYPE_PREFIX,
  PASTED_MAIN_PHOTO,
  describeAge,
  fieldsOfKind,
  restoredMainPhoto,
  sameFields,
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

function openStore(): DraftStore | null {
  try {
    return new DraftStore(window.localStorage);
  } catch {
    // Storage can be turned off. The form still works without drafts.
    return null;
  }
}

function setUpEditor(
  form: HTMLFormElement,
  store: DraftStore,
  choice: MainPhotoChoice | null,
): void {
  const slug = form.dataset.draft ?? '';
  const base = form.dataset.base ?? 'new';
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
      const isChoice = name === 'area' || name.startsWith(EVENT_CATEGORY_PREFIX);
      if (!isChoice || !value || field(name)) continue;
      const menu = document.createElement('select');
      menu.name = name;
      menu.add(new Option('None', ''));
      const label = document.createElement('label');
      label.append(`${name === 'area' ? form.dataset.areaLabel : 'Event category'} `, menu);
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
  let dirty = false;
  let timer: number | undefined;
  const save = () => {
    window.clearTimeout(timer);
    store.save(slug, { base, fields: read(), savedAt: new Date().toISOString() });
  };

  /** True while the banner says what one of its buttons did. */
  let hasAnswer = false;
  const show = (message: string, actions: [string, () => void][] = []) => {
    if (!banner) return;
    hasAnswer = false;
    banner.setAttribute('role', 'status');
    banner.replaceChildren(Object.assign(document.createElement('p'), { textContent: message }));
    const buttons = document.createElement('div');
    buttons.className = 'editor-draft-actions';
    for (const [label, action] of actions) {
      const button = Object.assign(document.createElement('button'), {
        type: 'button',
        textContent: label,
      });
      button.addEventListener('click', action);
      buttons.append(button);
    }
    if (actions.length) banner.append(buttons);
    banner.hidden = false;
  };
  const hide = () => {
    if (banner) banner.hidden = true;
  };
  /**
   * Says what a button in the banner did. The banner takes the focus, because the button is
   * gone. A field would open the keyboard of a phone. The focus reads the banner, so until the
   * focus leaves, the banner is no live region that would read it again.
   */
  const answer = (message: string) => {
    show(message);
    if (!banner) return;
    hasAnswer = true;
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

  if (form.dataset.unsaved !== undefined) {
    // The server showed the form again after a preview or a problem: it holds your text,
    // not the published page.
    dirty = true;
    save();
  } else {
    const draft = store.load(slug);
    const stored = (values: Record<string, string>) => fieldsOfKind(values, kindsOf);
    if (draft && sameFields(stored(draft.fields), stored(read()))) store.remove(slug);
    else if (draft) {
      const older =
        draft.base !== base
          ? ' Someone changed the page after you started, so compare your text with the page before you publish.'
          : '';
      show(`You have unsaved changes from ${describeAge(draft.savedAt, new Date())}.${older}`, [
        [
          'Restore my changes',
          () => {
            write(draft.fields);
            dirty = true;
            answer('Your changes are back in the form. They aren’t published yet.');
          },
        ],
        [
          'Discard changes',
          () => {
            store.remove(slug);
            answer('Your unsaved changes are gone.');
          },
        ],
      ]);
    }
  }

  form.addEventListener('input', () => {
    dirty = true;
    if (hasAnswer) hide();
    window.clearTimeout(timer);
    timer = window.setTimeout(save, SAVE_DELAY_MS);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && dirty) save();
  });
  window.addEventListener('beforeunload', (event) => {
    if (dirty) event.preventDefault();
  });
  form.addEventListener('submit', () => {
    if (dirty) save();
    // The draft stays until the editor next opens with the same text, which shows that
    // the edit was published. If the publish fails, the draft is still there.
    dirty = false;
  });
  // In a place of its own, because the banner can hold an offer that nobody answered yet.
  window.addEventListener('offline', () => {
    if (!connection) return;
    const message = document.createElement('p');
    message.textContent =
      'You’re offline. Your changes are saved in this browser. Publish when the connection is back.';
    connection.replaceChildren(message);
    connection.hidden = false;
  });
  window.addEventListener('online', () => {
    if (connection) connection.hidden = true;
  });

  const actions = form.querySelector('.form-actions');
  if (actions) {
    const reset = Object.assign(document.createElement('button'), {
      type: 'button',
      className: 'button-reset',
      textContent: 'Reset changes',
    });
    reset.addEventListener('click', () => {
      if (!window.confirm('Discard all your changes and start again from the published page?'))
        return;
      store.remove(slug);
      dirty = false;
      // The query can hold the title of a new page. After a preview it is gone, and the server
      // then guesses the title from the address.
      window.location.assign(window.location.pathname + window.location.search);
    });
    actions.append(reset);
  }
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
if (editor) {
  addSuggestions(editor);
  announceKindNotes(editor);
  addPhotoDialog(editor, choice);
}

const store = openStore();
if (store) {
  // The server shows this after an edit that has a page of its own as its answer, for example
  // because it waits for review: the draft was submitted.
  for (const done of document.querySelectorAll<HTMLElement>('[data-clear-draft]'))
    store.remove(done.dataset.clearDraft ?? '');
  const form = document.querySelector<HTMLFormElement>('form.editor[data-draft]');
  if (form) setUpEditor(form, store, choice);
  for (const signOut of document.querySelectorAll<HTMLFormElement>('form[data-clear-drafts]'))
    signOut.addEventListener('submit', () => store.clearAll());
}
