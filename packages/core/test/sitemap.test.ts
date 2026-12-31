import { describe, expect, it } from 'vitest';
import type { SitemapContent, Vocabulary } from '../src/index.js';
import { routesFor, sitemapEntries } from '../src/index.js';
import { testConfig, testVocabulary } from '../src/testing/index.js';

const NOTHING: SitemapContent = {
  pages: [],
  descriptions: [],
  areas: [],
  placeTypes: [],
  eventCategories: [],
  tags: [],
  photoIds: [],
  questions: [],
};
const paths = (content: Partial<SitemapContent>, vocabulary: Vocabulary = testVocabulary) =>
  sitemapEntries(routesFor(testConfig), vocabulary, { ...NOTHING, ...content }).map((e) => e.path);

describe('sitemapEntries', () => {
  it('has only the home page for a site with nothing on it', () => {
    expect(paths({})).toEqual(['/']);
  });

  it('has the listings that pages name, their indexes, and no others', () => {
    expect(
      paths({
        pages: [{ slug: 'elm-park', updatedAt: '2026-02-01T00:00:00.000Z' }],
        areas: ['riverside', 'no-such-area'],
        placeTypes: ['park'],
        eventCategories: ['festival'],
        tags: ['dogs', 'unapproved'],
      }),
    ).toEqual([
      '/',
      '/recent',
      '/areas',
      '/areas/riverside',
      '/types',
      '/types/parks-and-outdoors',
      '/types/park',
      '/events',
      '/events/festival',
      '/tags',
      '/tags/dogs',
      '/elm-park',
    ]);
  });

  it('has a listing for a description page alone, and for the group of its type', () => {
    expect(
      paths({ descriptions: ['areas/old-town', 'types/park', 'types/food-and-drink'] }),
    ).toEqual([
      '/',
      '/recent',
      '/areas',
      '/areas/old-town',
      '/types',
      '/types/food-and-drink',
      '/types/parks-and-outdoors',
      '/types/park',
    ]);
  });

  it('counts a retired entry under the one that replaces it', () => {
    const vocabulary: Vocabulary = {
      ...testVocabulary,
      retired: [{ kind: 'area', slug: 'depot', name: 'Depot', replacement: 'old-town' }],
    };
    expect(paths({ areas: ['depot'] }, vocabulary)).toEqual(['/', '/areas', '/areas/old-town']);
  });

  it('has the pages of questions, and their list only if one is open', () => {
    const [open, closed] = ['b'.repeat(32), 'c'.repeat(32)] as const;
    expect(paths({ questions: [{ id: closed, isOpen: false }] })).toEqual([
      '/',
      `/questions/${closed}`,
    ]);
    const questions = [
      { id: open, isOpen: true },
      { id: closed, isOpen: false },
    ];
    expect(paths({ questions })).toEqual([
      '/',
      '/questions',
      `/questions/${open}`,
      `/questions/${closed}`,
    ]);
  });

  it('dates the wiki pages, and nothing else', () => {
    const entries = sitemapEntries(routesFor(testConfig), testVocabulary, {
      ...NOTHING,
      pages: [{ slug: 'elm-park', updatedAt: '2026-02-01T00:00:00.000Z' }],
      tags: ['dogs'],
      photoIds: ['a'.repeat(32)],
    });
    expect(entries.filter((e) => e.lastmod)).toEqual([
      { path: '/elm-park', lastmod: '2026-02-01T00:00:00.000Z' },
    ]);
    expect(entries.at(-1)).toEqual({ path: `/media/${'a'.repeat(32)}` });
  });

  it('leaves out a page at a name that the engine or the area path took since', () => {
    const at = '2026-02-01T00:00:00.000Z';
    expect(
      paths({
        pages: ['areas', 'search', 'areas/old-town'].map((slug) => ({ slug, updatedAt: at })),
      }),
    ).toEqual(['/', '/recent']);
  });
});
