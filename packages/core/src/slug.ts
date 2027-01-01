import { trimEndOf } from './trim.js';

/**
 * Slugs are the stable, URL-safe names of pages and of vocabulary entries.
 * A slug is lowercase ASCII letters, digits and single hyphens.
 */

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SLUG_LENGTH = 100;

/**
 * Top-level URL segments that the engine owns. A page slug can never take one of these,
 * because page URLs live at the site root (`/<slug>`). The instance's area path is reserved
 * too, through `Routes.isValidPageSlug`.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'account',
  'admin',
  'api',
  // The storage prefix of area description pages (`areas/old-town`), whatever the area path.
  'areas',
  'assets',
  'cal',
  'edit',
  'events',
  'login',
  'logout',
  'map',
  'media',
  'offline',
  'questions',
  'recent',
  'report',
  'search',
  'signup',
  'tags',
  'types',
]);

export function isValidSlug(value: string): boolean {
  return value.length <= MAX_SLUG_LENGTH && SLUG_PATTERN.test(value);
}

/** A slug no engine route uses. Use `Routes.isValidPageSlug` to also exclude the area path. */
export function isValidPageSlug(value: string): boolean {
  return isValidSlug(value) && !RESERVED_SLUGS.has(value);
}

/**
 * The first segment of a description page's storage slug, for example `types/cafe`. An
 * ordinary page slug never has a slash, so the two never collide (decision 0010).
 */
export const ENTRY_PREFIXES = ['areas', 'types', 'events', 'tags'] as const;
export type EntryPrefix = (typeof ENTRY_PREFIXES)[number];

/** The storage slug of a description page, split, or null for any other slug. */
export function parseEntrySlug(value: string): { prefix: EntryPrefix; slug: string } | null {
  const [prefix, slug, extra] = value.split('/');
  if (extra !== undefined || slug === undefined || !isValidSlug(slug)) return null;
  return (ENTRY_PREFIXES as readonly string[]).includes(prefix ?? '')
    ? { prefix: prefix as EntryPrefix, slug }
    : null;
}

/** A slug that the pages table can hold: an ordinary page or a description page. */
export function isValidStorageSlug(value: string): boolean {
  return isValidPageSlug(value) || parseEntrySlug(value) !== null;
}

/** "elm-park" → "elm park". The capitals and the punctuation of the title are not known. */
export function wordsFromSlug(slug: string): string {
  return slug.replace(/-/g, ' ');
}

/** Turns a human title into a slug. Returns an empty string if nothing usable remains. */
export function slugify(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    // A hyphen never follows another one now, so there is at most one at the start.
    .replace(/^-/, '')
    .slice(0, MAX_SLUG_LENGTH);
  return trimEndOf(slug, '-');
}
