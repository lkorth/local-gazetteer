import { describe, expect, it } from 'vitest';
import { closeMatcher, isSimilarTitle, slugify } from '../src/index.js';

const page = (slug: string, title: string) => ({ slug, title });
const PAGES = [
  page('courthouse-square', 'Courthouse Square'),
  page('elm-park', 'Elm Park'),
  page('founders-park', 'Founders’ Park'),
  page('luckys-diner', 'Lucky’s Diner'),
  page('old-depot', 'The Depot of 1871'),
  page('areas/old-town', 'Old Town'),
  page('elk', 'Elk'),
];
const match = (slug: string) => closeMatcher(PAGES)(slug)?.slug ?? null;

describe('closeMatcher', () => {
  it.each([
    ['two swapped letters', 'courthouse-sqaure', 'courthouse-square'],
    ['a letter too few', 'courthose-square', 'courthouse-square'],
    ['a letter too many and a wrong one', 'courthouuse-squere', 'courthouse-square'],
    ['no hyphen', 'elmpark', 'elm-park'],
    ['the title, where the address is another one', 'the-depot-of-1817', 'old-depot'],
    ['the name of an entry', 'old-town', 'areas/old-town'],
  ])('finds a page with %s', (_, slug, expected) => {
    expect(match(slug)).toBe(expected);
  });

  it('finds the page that shares its words, if there is only one', () => {
    expect(match('luckys')).toBe('luckys-diner');
    expect(match('park')).toBeNull();
  });

  it('prefers the page with the fewest mistakes', () => {
    const pages = [page('mill-rice', 'Mill Rice'), page('mill-race', 'Mill Race')];
    expect(closeMatcher(pages)('mill-racee')?.slug).toBe('mill-race');
    expect(closeMatcher(pages)('mill-race')?.slug).toBe('mill-race');
  });

  it('has no suggestion for another name', () => {
    expect(match('water-tower')).toBeNull();
    // In so few letters, every mistake makes another word.
    expect(match('elm')).not.toBe('elk');
    expect(closeMatcher([])('elm-park')).toBeNull();
  });

  it('finds the same as a look at every letter and every title', () => {
    let seed = 11;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const words = [
      'Elm',
      'Elms',
      'Park',
      'Parks',
      'Pärk',
      'Old',
      'Mill',
      'Millrace',
      'St',
      'Lucky’s',
      '9',
    ];
    const title = () =>
      Array.from({ length: 1 + next(3) }, () => words[next(words.length)]).join(' ');
    const spoil = (slug: string) => {
      const letters = [...slug];
      for (let i = next(4); i > 0; i--) {
        const at = next(letters.length);
        const [one = '', two = ''] = letters.slice(at, at + 2);
        letters.splice(at, 2, ...([[two, one], [one], [one, two, 'x'], ['q', two]][next(4)] ?? []));
      }
      return slugify(letters.join(''));
    };
    for (let round = 0; round < 300; round++) {
      const pages = Array.from({ length: 6 }, (_, i) =>
        page(i % 2 ? `p-${i}` : slugify(title()), title()),
      );
      const slug = spoil(slugify(title()));
      if (slug) expect(closeMatcher(pages)(slug), slug).toEqual(slowMatch(slug, pages));
    }
  });
});

/** The same rules, written down in the plainest way. */
function slowMatch(slug: string, pages: readonly { slug: string; title: string }[]) {
  const most = slug.length < 4 ? 0 : Math.min(3, Math.max(1, Math.floor(slug.length / 5)));
  const scored = pages.map((one) => ({
    one,
    mistakes: Math.min(...[one.slug, slugify(one.title)].map((name) => mistakes(slug, name))),
  }));
  const fewest = Math.min(...scored.map((s) => s.mistakes));
  const words = (name: string) => name.replace(/-/g, ' ');
  if (fewest <= most) return scored.find((s) => s.mistakes === fewest)?.one ?? null;
  const similar = pages.filter((one) => isSimilarTitle(words(slug), words(slugify(one.title))));
  return similar.length === 1 ? similar[0] : null;
}

function mistakes(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i && j ? 0 : i + j)),
  );
  const at = (i: number, j: number) => d[i]?.[j] ?? Infinity;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const change = a[i - 1] === b[j - 1] ? 0 : 1;
      let least = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + change);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        least = Math.min(least, at(i - 2, j - 2) + 1);
      (d[i] ?? [])[j] = least;
    }
  return at(a.length, b.length);
}
