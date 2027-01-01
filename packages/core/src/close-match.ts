import { MIN_STEM_LENGTH, shareWords } from './search.js';
import { parseEntrySlug, slugify } from './slug.js';
import type { PageLink } from './storage.js';

/** Shorter names have too many others that are one letter away: "elm" and "elk". */
const MIN_TYPO_LENGTH = 4;

/** One mistake for each this many letters, up to the most. */
const LETTERS_PER_MISTAKE = 5;
const MAX_MISTAKES = 3;

/** A name of a page, and the place of the page in the list. */
interface Name {
  name: string;
  letters: number;
  place: number;
}

/**
 * Finds the page that someone probably meant with a link to a slug that no page has, or null. First
 * the page whose title is a typo away. Without one, the page that shares most of its words, but only
 * if it's the only one: half of the places can have "park" in their name.
 *
 * A site can have thousands of pages and a text many such links, so this prepares the titles once.
 */
export function closeMatcher(pages: readonly PageLink[]): (slug: string) => PageLink | null {
  const titles = pages.map((page) => slugify(page.title));
  const byLength = new Map<number, Name[]>();
  pages.forEach((page, place) => {
    const own = parseEntrySlug(page.slug)?.slug ?? page.slug;
    for (const name of new Set([own, titles[place] ?? ''])) {
      const names = byLength.get(name.length) ?? [];
      byLength.set(name.length, names);
      names.push({ name, letters: lettersOf(name), place });
    }
  });
  // Most typos need no look at the words, so this waits until one does.
  let similar: ReturnType<typeof similarNames> | undefined;

  return (slug) => {
    const typo = pages[closestName(slug, byLength) ?? -1];
    if (typo) return typo;
    similar ??= similarNames(titles);
    return pages[similar(slug) ?? -1] ?? null;
  };
}

/** Finds the place of the only name that `isSimilarTitle` accepts for a slug, if there is just one. */
function similarNames(names: readonly string[]): (slug: string) => number | null {
  // Two forms of a word start with the same letters, and a short word is only like itself.
  const startOf = (word: string) => word.slice(0, MIN_STEM_LENGTH);
  const byStart = new Map<string, number[]>();
  names.forEach((name, place) => {
    for (const word of name.split('-')) {
      const places = byStart.get(startOf(word));
      if (places) places.push(place);
      else byStart.set(startOf(word), [place]);
    }
  });
  return (slug) => {
    const asked = wordsOf(slug);
    /** How many words of a name can be one of the asked ones. */
    const shared = new Map<number, number>();
    for (const word of asked)
      for (const place of byStart.get(startOf(word)) ?? [])
        shared.set(place, (shared.get(place) ?? 0) + 1);
    let only: number | null = null;
    for (const [place, count] of shared) {
      const name = names[place] ?? '';
      // One shared word is enough only if one of the two has no other.
      if (count === 1 && asked.length > 1 && name.includes('-') && wordsOf(name).length > 1)
        continue;
      if (!shareWords(asked, wordsOf(name))) continue;
      if (only !== null) return null;
      only = place;
    }
    return only;
  };
}

const wordsOf = (slug: string) => [...new Set(slug.split('-'))].filter((word) => word.length > 1);

/** The place of the page with the fewest mistakes, and of the first one if there are more. */
function closestName(slug: string, byLength: ReadonlyMap<number, readonly Name[]>): number | null {
  const letters = lettersOf(slug);
  let most =
    slug.length < MIN_TYPO_LENGTH
      ? 0
      : Math.min(MAX_MISTAKES, Math.max(1, Math.floor(slug.length / LETTERS_PER_MISTAKE)));
  let best: number | null = null;
  // The names of nearly the same length come first, because a good one makes the rest quick.
  for (let apart = 0; apart <= most; apart++)
    for (const length of new Set([slug.length - apart, slug.length + apart]))
      for (const { name, letters: others, place } of byLength.get(length) ?? []) {
        // A mistake takes away one letter and adds another one, at most.
        if (bitsIn(letters ^ others) > 2 * most) continue;
        const mistakes = mistakesBetween(slug, name, most);
        if (mistakes > most || (mistakes === most && best !== null && place > best)) continue;
        most = mistakes;
        best = place;
      }
  return best;
}

/** Which letters and digits a slug has, one bit for each. A few of them share one. */
function lettersOf(slug: string): number {
  let bits = 0;
  for (let i = 0; i < slug.length; i++) bits |= 1 << (slug.charCodeAt(i) & 31);
  return bits;
}

function bitsIn(bits: number): number {
  let count = 0;
  for (let left = bits; left; left &= left - 1) count++;
  return count;
}

/**
 * How many letters someone has to add, take away, change or swap with the next one to get from `a`
 * to `b`. Any number above `most` means that there are more than that. It only looks at the letters
 * that are at most that many places apart, because all others are further away than that.
 */
function mistakesBetween(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  const tooMany = most + 1;
  const size = b.length + 2;
  let [beforeLast, last, row] = [0, 1, 2].map(() => new Uint8Array(size).fill(tooMany)) as [
    Uint8Array,
    Uint8Array,
    Uint8Array,
  ];
  for (let j = 0; j <= Math.min(most, b.length); j++) last[j] = j;
  for (let i = 1; i <= a.length; i++) {
    const from = Math.max(1, i - most);
    const to = Math.min(b.length, i + most);
    row[from - 1] = from === 1 ? Math.min(i, tooMany) : tooMany;
    let least = at(row, from - 1);
    for (let j = from; j <= to; j++) {
      const isSame = a.charCodeAt(i - 1) === b.charCodeAt(j - 1);
      let fewest = Math.min(
        at(last, j) + 1,
        at(row, j - 1) + 1,
        at(last, j - 1) + (isSame ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        fewest = Math.min(fewest, at(beforeLast, j - 2) + 1);
      row[j] = Math.min(fewest, tooMany);
      least = Math.min(least, fewest);
    }
    // The next row looks one place further, where this array still has an older one.
    row[to + 1] = tooMany;
    if (least > most) return tooMany;
    [beforeLast, last, row] = [last, row, beforeLast];
  }
  return at(last, b.length);
}

const at = (row: Uint8Array, index: number) => row[index] ?? Infinity;
