/** The addresses of the sections of a page, and the links that name them (decision 0039). */
import { trimEndOf } from './trim.js';

const MAX_SECTION_ID_LENGTH = 100;

/** For a heading without a letter or a digit, such as one with an emoji only. */
const NO_WORDS = 'section';

/**
 * The ids that a page for readers uses itself: `RESERVED_SECTION_IDS`, and the ones that start with
 * a prefix below. `top` is no id, but every browser knows `#top` as the start of the page. Tests fail
 * if a template or a script uses an id that is missing here.
 */
export const RESERVED_SECTION_IDS: ReadonlySet<string> = new Set([
  'footnote-label',
  'main',
  'map-layers-label',
  'top',
]);
/** None ends in a hyphen, or the number of a second heading could make a reserved id. */
const RESERVED_ID_PREFIXES = ['site-search', 'user-content'];

/** True if the layout, a script or a footnote of a page for readers can have this id. */
export const isReservedSectionId = (id: string): boolean =>
  RESERVED_SECTION_IDS.has(id) || RESERVED_ID_PREFIXES.some((prefix) => id.startsWith(prefix));

/** Starts the id of a section whose own one is taken. No id of the engine starts with it. */
export const SECTION_ID_PREFIX = 'section-';

/**
 * The id of the section with this heading, for example `early-history`. It has only letters, digits,
 * their marks and single hyphens. Letters of all alphabets stay, without the accents of Latin ones,
 * so an id looks like the address of a page where it can. The id of an id is the same one.
 */
export function sectionId(heading: string): string {
  const words = withoutSigns(heading.normalize('NFKD'))
    // An accent belongs to the letter in other alphabets, for example in "й".
    .replace(/(\p{Script=Latin})\p{Mn}+/gu, '$1')
    .toLowerCase()
    .normalize('NFC')
    .match(/[\p{L}\p{N}][\p{L}\p{N}\p{Mn}\p{Mc}]*/gu);
  const id = cut(words?.join('-') ?? '') || NO_WORDS;
  return isReservedSectionId(id) ? cut(SECTION_ID_PREFIX + id) : id;
}

/**
 * A heading without the signs that end no word: apostrophes, and the characters that nobody sees,
 * such as a soft hyphen or the one that gives an emoji its color.
 */
const withoutSigns = (text: string) => text.replace(/['’\p{Cf}\p{Variation_Selector}]/gu, '');

/** True for a heading that shows something, if only an emoji. */
export const hasSectionWords = (heading: string) => withoutSigns(heading).trim() !== '';

/** The start of an id, with room for some more characters. */
const cut = (id: string, room = 0) =>
  trimEndOf([...id].slice(0, MAX_SECTION_ID_LENGTH - room).join(''), '-');

/** Room for the number of a heading, so that long ones with the same start count together. */
const NUMBER_ROOM = 7;

/**
 * The ids of all sections of a page, from their headings in order. The first heading with some words
 * gets the id of these words, and the next ones get a number that is still free: `history`,
 * `history-2`. So only a heading with the same words can change the id of another one.
 */
export function sectionIds(headings: readonly string[]): string[] {
  const own = headings.map(sectionId);
  const used = new Set(own);
  const seen = new Set<string>();
  const lastNumber = new Map<string, number>();
  return own.map((id) => {
    if (!seen.has(id)) {
      seen.add(id);
      return id;
    }
    const start = cut(id, NUMBER_ROOM);
    let number = lastNumber.get(start) ?? 1;
    do number++;
    while (used.has(`${start}-${number}`));
    lastNumber.set(start, number);
    return `${start}-${number}`;
  });
}

/** The "#" before a section. In "Engine #9" it belongs to the name of the page. */
const SECTION_MARK = /(?<=[^\s#]|^)#+(?=[^\s#])/;

/**
 * The parts of the target of a wiki link, such as `Elm Park#History`. Without a page, as in
 * `#History`, the section is one of the page itself.
 */
export function splitSection(target: string): { page: string; section?: string } {
  const name = target.trim();
  const mark = SECTION_MARK.exec(name);
  if (!mark) return { page: name };
  return {
    page: name.slice(0, mark.index).trim(),
    section: name.slice(mark.index + mark[0].length).trim(),
  };
}

/**
 * The section that the part of an address after "#" names, or null if it names none: `top` and words
 * of the page (`:~:text=`), which browsers know, and a footnote.
 */
export function sectionInHash(hash: string): string | null {
  const name = decoded(hash.replace(/^#/, ''));
  const isOther =
    name === '' ||
    name.toLowerCase() === 'top' ||
    name.startsWith(':~:') ||
    name.startsWith('user-content-');
  return isOther ? null : name;
}

/** The part of an address after "#", as people read it. */
export function decoded(hash: string): string {
  try {
    return decodeURIComponent(hash);
  } catch {
    return hash;
  }
}
