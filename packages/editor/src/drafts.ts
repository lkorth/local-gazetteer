/**
 * Drafts kept in the browser, so an edit survives a lost connection, a closed tab or a
 * crash. One draft per page. Pure logic over a storage interface, so it runs in tests.
 */

/** The part of the Web Storage API the drafts use. `localStorage` fits it. */
export interface DraftStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface Draft {
  /** The revision the edit started from, or "new" for a new page. */
  base: string;
  /** Form field values by field name. */
  fields: Record<string, string>;
  /** ISO time of the last save. */
  savedAt: string;
}

const PREFIX = 'gazetteer:draft:';

export class DraftStore {
  constructor(private readonly storage: DraftStorage) {}

  load(slug: string): Draft | null {
    const text = this.storage.getItem(PREFIX + slug);
    if (text === null) return null;
    const draft = parseDraft(text);
    // A damaged draft cannot be restored, and it would show the restore offer forever.
    if (!draft) this.storage.removeItem(PREFIX + slug);
    return draft;
  }

  /** Returns false if the browser refused to store it, for example because it is full. */
  save(slug: string, draft: Draft): boolean {
    try {
      this.storage.setItem(PREFIX + slug, JSON.stringify(draft));
      return true;
    } catch {
      return false;
    }
  }

  remove(slug: string): void {
    this.storage.removeItem(PREFIX + slug);
  }

  /** Deletes every draft, for example at sign-out on a shared computer. Returns the count. */
  clearAll(): number {
    const keys: string[] = [];
    for (let i = 0; i < this.storage.length; i++) {
      const key = this.storage.key(i);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) this.storage.removeItem(key);
    return keys.length;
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
  if (typeof draft.fields !== 'object' || draft.fields === null) return null;
  const fields: Record<string, string> = {};
  for (const [name, field] of Object.entries(draft.fields)) {
    if (typeof field !== 'string') return null;
    fields[name] = field;
  }
  return { base: draft.base, fields, savedAt: draft.savedAt };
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
