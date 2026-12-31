/**
 * Drafts kept in the browser, so an edit survives a lost connection, a closed tab or a
 * crash. A page can have more than one: typing never saves over a draft that nobody decided about
 * yet, and two tabs never save over each other. Pure logic over a storage interface, so it runs in
 * tests.
 */

/** The part of the Web Storage API the drafts use. `localStorage` fits it. */
export interface DraftStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** What the text of a form started from. */
export interface DraftStart {
  /** The published revision, or "new" for a new page. */
  base: string;
  /** The author's own edit that waited for review, or empty if the text was the published one. */
  waiting: string;
}

export interface Draft extends DraftStart {
  /** Form field values by field name. */
  fields: Record<string, string>;
  /** ISO time of the last save. */
  savedAt: string;
  /**
   * Set when the author pressed Publish: the drafts that the page offered at that moment, as the
   * time of the last save by key. They go when it turns out that the edit arrived.
   */
  sentOver?: Record<string, string>;
}

/** A draft with its place in the storage. */
export interface StoredDraft {
  key: string;
  draft: Draft;
}

const PREFIX = 'gazetteer:draft:';
/** Set for a moment at sign-out, which the other tabs notice. */
export const SIGNED_OUT_KEY = 'gazetteer:signed-out';
/** Comes before the number of a second draft. No slug has it. */
const NUMBER_MARK = '#';

export class DraftStore {
  constructor(private readonly storage: DraftStorage) {}

  /** The drafts of a page, newest first. */
  list(slug: string): StoredDraft[] {
    const first = PREFIX + slug;
    return this.keys()
      .filter((key) => key === first || key.startsWith(first + NUMBER_MARK))
      .flatMap((key) => {
        const draft = this.read(key);
        // A damaged draft cannot be restored, and it would show the restore offer forever.
        if (!draft) this.storage.removeItem(key);
        return draft ? [{ key, draft }] : [];
      })
      .sort((a, b) => b.draft.savedAt.localeCompare(a.draft.savedAt));
  }

  /**
   * Saves over `held`, the draft that this form saved or restored before. If another tab changed it
   * since, or without one, the draft gets a place of its own. Returns null if the browser refused
   * to store it, for example because it is full.
   */
  save(slug: string, draft: Draft, held: StoredDraft | null): StoredDraft | null {
    const stored = held && this.read(held.key);
    const isOurs = held !== null && (!stored || stored.savedAt === held.draft.savedAt);
    const key = isOurs ? held.key : this.freeKey(slug);
    try {
      this.storage.setItem(key, JSON.stringify(draft));
      return { key, draft };
    } catch {
      return null;
    }
  }

  /** True if the draft is still there, and no other tab changed it since. */
  has({ key, draft }: StoredDraft): boolean {
    return this.read(key)?.savedAt === draft.savedAt;
  }

  /** Removes a draft, unless another tab changed it since. */
  remove(stored: StoredDraft): void {
    if (this.has(stored)) this.storage.removeItem(stored.key);
  }

  /** Removes a draft that was sent, and the ones that its author left alone when sending it. */
  removeSent(sent: StoredDraft): void {
    this.remove(sent);
    for (const [other, savedAt] of Object.entries(sent.draft.sentOver ?? {}))
      if (other.startsWith(PREFIX) && this.read(other)?.savedAt === savedAt)
        this.storage.removeItem(other);
  }

  /**
   * Deletes every draft at sign-out, for example on a shared computer. The other tabs get an event
   * about `SIGNED_OUT_KEY`, so they don't store their text again. Returns the count.
   */
  clearAll(): number {
    const keys = this.keys();
    for (const key of keys) this.storage.removeItem(key);
    try {
      this.storage.setItem(SIGNED_OUT_KEY, 'yes');
      this.storage.removeItem(SIGNED_OUT_KEY);
    } catch {
      // A storage that is turned off has no drafts of other tabs either.
    }
    return keys.length;
  }

  private keys(): string[] {
    return Array.from({ length: this.storage.length }, (_, i) => this.storage.key(i)).filter(
      (key) => key !== null && key.startsWith(PREFIX),
    ) as string[];
  }

  private read(key: string): Draft | null {
    const text = this.storage.getItem(key);
    return text === null ? null : parseDraft(text);
  }

  private freeKey(slug: string): string {
    const first = PREFIX + slug;
    let key = first;
    for (let n = 2; this.storage.getItem(key) !== null; n++) key = first + NUMBER_MARK + n;
    return key;
  }
}

function parseDraft(text: string): Draft | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const draft = value as Partial<Draft>;
  if (typeof draft.base !== 'string' || typeof draft.savedAt !== 'string') return null;
  const fields = textValues(draft.fields);
  if (!fields) return null;
  const sentOver = textValues(draft.sentOver);
  return {
    base: draft.base,
    // Earlier versions of this script always started from the published text.
    waiting: typeof draft.waiting === 'string' ? draft.waiting : '',
    fields,
    savedAt: draft.savedAt,
    ...(sentOver && { sentOver }),
  };
}

/** The object, if all of its values are text. */
function textValues(value: unknown): Record<string, string> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  return entries.every(([, text]) => typeof text === 'string') ? Object.fromEntries(entries) : null;
}

/**
 * What to know before restoring a draft that started from another text than the form, or nothing.
 * The server compares the two again when the author publishes.
 */
export function startNote(draft: DraftStart, form: DraftStart): string {
  const from = draft.waiting || draft.base;
  if (from === (form.waiting || form.base)) return '';
  // An edit that was approved is the published text now.
  if (draft.base !== form.base && from !== form.base)
    return 'Someone changed the page after you started, so compare your text with the page before you publish.';
  return form.waiting
    ? 'You started them before you sent your edit that’s waiting for review, so they can miss changes from that edit.'
    : 'You started them from an edit of yours that isn’t waiting for review any more.';
}

/** The most characters of a draft that the offer quotes. */
const MAX_QUOTE = 60;

/**
 * The start of the first line of a draft that the page doesn't have, or nothing. It tells two drafts
 * from the same minute apart.
 */
export function newWords(draftText = '', pageText = ''): string {
  const linesOf = (text: string) => text.split(/\r\n?|\n/).map((line) => line.trim());
  const known = new Set(linesOf(pageText));
  const line = linesOf(draftText).find((text) => text && !known.has(text)) ?? '';
  return line.length > MAX_QUOTE ? `${line.slice(0, MAX_QUOTE).trimEnd()}…` : line;
}

/** Fields a draft keeps but that never count as unsaved page content. */
const IGNORED_FIELDS = new Set(['edit_summary']);

/** The names of the boxes for the questions that an edit answers start with this. */
export const ANSWERS_PREFIX = 'answers_';

/** The names of the menus for more place types start with this. A number follows. */
export const OTHER_PLACE_TYPE_PREFIX = 'other_place_type_';

/** The names of the menus for event categories start with this. A number follows. */
export const EVENT_CATEGORY_PREFIX = 'event_category_';

/** The choice of the main photo, and the field for one that the choice does not have. */
export const MAIN_PHOTO = 'main_photo';
export const PASTED_MAIN_PHOTO = 'main_photo_address';

/** The main photo that the fields name together, as the server reads them. */
function mainPhotoIn(fields: Record<string, string>): string {
  const text = fields[PASTED_MAIN_PHOTO]?.trim() || (fields[MAIN_PHOTO] ?? '');
  return /(?<!\w)[0-9a-f]{32}(?!\w)/.exec(text)?.[0] ?? text;
}

export interface RestoredMainPhoto {
  /** The radio button to check. */
  chosen: string;
  /** True if the form has no such radio button yet. */
  isNew: boolean;
  /** For the field, which wins over the radio buttons. */
  pasted: string;
}

/**
 * The main photo that a draft puts into the form, or null for a draft from before there was one.
 * `offered` has the values of the radio buttons. The draft can have a photo that isn't among them,
 * and then the one of the published page must not stay checked.
 */
export function restoredMainPhoto(
  fields: Record<string, string>,
  offered: readonly string[],
): RestoredMainPhoto | null {
  const { [MAIN_PHOTO]: photo, [PASTED_MAIN_PHOTO]: pasted = '' } = fields;
  if (photo === undefined) return null;
  if (offered.includes(photo)) return { chosen: photo, isNew: false, pasted };
  if (/^\/media\/[0-9a-f]{32}$/.test(photo)) return { chosen: photo, isNew: true, pasted };
  return { chosen: '', isNew: false, pasted: pasted || photo };
}

const MENU_PREFIXES = [OTHER_PLACE_TYPE_PREFIX, EVENT_CATEGORY_PREFIX];

/** Menus are one set: their order, a repeated entry and the primary place type do not count. */
function chosenIn(prefix: string, fields: Record<string, string>): string {
  const slugs = Object.entries(fields)
    .filter(([name, slug]) => name.startsWith(prefix) && slug !== '')
    .map(([, slug]) => slug);
  return [...new Set(slugs)]
    .filter((slug) => prefix !== OTHER_PLACE_TYPE_PREFIX || slug !== fields.place_type)
    .sort()
    .join(' ');
}

/**
 * True if both sets of fields mean the same page. It compares the way the server stores a
 * page: line ends, spaces at either end, and the order and case of tags, and the order of the menus of one
 * set do not count. The
 * edit summary does not count either, because the editor always opens with an empty one. Nor do the
 * ticked questions: the box of one is gone after the edit that answered it.
 */
export function sameFields(a: Record<string, string>, b: Record<string, string>): boolean {
  if (MENU_PREFIXES.some((prefix) => chosenIn(prefix, a) !== chosenIn(prefix, b))) return false;
  if (mainPhotoIn(a) !== mainPhotoIn(b)) return false;
  const names = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...names]
    .filter(
      (name) =>
        !IGNORED_FIELDS.has(name) &&
        name !== MAIN_PHOTO &&
        name !== PASTED_MAIN_PHOTO &&
        !name.startsWith(ANSWERS_PREFIX) &&
        !MENU_PREFIXES.some((prefix) => name.startsWith(prefix)),
    )
    .every((name) => normalize(name, a[name]) === normalize(name, b[name]));
}

/**
 * The fields without those that the chosen kind of page cannot have. The form hides these, and the
 * server does not store them. `kindsOf` gives the kinds that a field is for, separated by spaces,
 * or undefined for a field of every kind.
 */
export function fieldsOfKind(
  fields: Record<string, string>,
  kindsOf: (name: string) => string | undefined,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([name]) =>
        kindsOf(name)
          ?.split(' ')
          .includes(fields.type ?? '') ?? true,
    ),
  );
}

function normalize(name: string, value = ''): string {
  const text = value.replace(/\r\n?/g, '\n');
  if (name === 'tags')
    return [
      ...new Set(
        text
          .toLowerCase()
          .split(/[\s,]+/)
          .filter(Boolean),
      ),
    ]
      .sort()
      .join(' ');
  // The server stores a number, so "40.00" comes back as "40".
  if (name === 'lat' || name === 'lng') {
    const number = text.trim();
    return number && Number.isFinite(Number(number)) ? String(Number(number)) : number;
  }
  if (name === 'body') return text.replace(/^(?:[ \t]*\n)+/, '').trimEnd();
  return text.replace(/\s+/g, ' ').trim();
}

/** "just now", "5 minutes ago", "2 hours ago", "3 days ago". */
export function describeAge(savedAt: string, now: Date): string {
  const minutes = Math.floor((now.getTime() - Date.parse(savedAt)) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 1) return 'just now';
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return plural(hours, 'hour');
  return plural(Math.floor(hours / 24), 'day');
}

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}
