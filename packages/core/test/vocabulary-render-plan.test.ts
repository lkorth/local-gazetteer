import { describe, expect, it } from 'vitest';
import type { EntryData, EntryPages, PageSummary, Vocabulary } from '../src/index.js';
import {
  EMPTY_VOCABULARY,
  Routes,
  allTargets,
  findEntry,
  planRender,
  planVocabularyRender,
  relabeledEntries,
  withEntry,
  withMoved,
  withRetired,
} from '../src/index.js';
import { testConfig, testVocabulary } from '../src/testing/index.js';

const routes = new Routes(testConfig);
const entry = (slug: string, v: Vocabulary = testVocabulary) =>
  (findEntry(v, slug) as { entry: EntryData }).entry;
const page = (slug: string, fields: Partial<PageSummary> = {}): PageSummary => ({
  slug,
  title: slug,
  type: 'topic',
  tags: [],
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...fields,
});
const pages = [
  page('diner', { type: 'place', placeType: 'restaurant', area: 'old-town' }),
  page('elm-park', { type: 'place', placeType: 'park', area: 'riverside' }),
  page('history'),
];
const cafe: EntryData = {
  kind: 'place-type',
  slug: 'cafe',
  name: 'Café',
  group: 'parks-and-outdoors',
  terms: [],
};

/** A photo with a page. It shows the navigation, and nothing else from the vocabulary. */
const PHOTO = 'a'.repeat(32);

function plan(
  after: Vocabulary,
  before: Vocabulary = testVocabulary,
  entries: Record<string, Partial<EntryPages>> = {},
): string[] {
  const full = Object.entries(entries).map(
    ([slug, e]) => [slug, { linkedFrom: [], linksTo: [], tags: [], photos: [], ...e }] as const,
  );
  return planVocabularyRender(routes, {
    before,
    after,
    pages,
    photoIds: [PHOTO],
    entries: new Map(full),
  }).map((t) => routes.targetPath(t));
}

describe('planVocabularyRender', () => {
  it('renders the photos on the page of an entry that is retired, because they list it', () => {
    const photo = `/media/${'b'.repeat(32)}`;
    const after = withRetired(testVocabulary, entry('areas/old-town'), null);
    expect(
      plan(after, testVocabulary, { 'areas/old-town': { photos: ['b'.repeat(32)] } }),
    ).toContain(photo);
    expect(plan(after, testVocabulary, { 'areas/old-town': {} })).not.toContain(photo);
  });

  it('renders the pages, the listing and the index of a tag that is approved or renamed', () => {
    const tagged = [page('barn', { tags: ['cats'] }), page('kennel', { tags: ['dogs'] })];
    const paths = (before: Vocabulary, after: Vocabulary) =>
      planVocabularyRender(routes, {
        before,
        after,
        pages: tagged,
        photoIds: [],
        entries: new Map(),
      }).map((t) => routes.targetPath(t));
    const proposed: Vocabulary = {
      ...testVocabulary,
      unapprovedTags: [{ slug: 'cats', name: 'cats', status: 'proposed' }],
    };
    const cats = entry('tags/cats', proposed);
    const approved = withEntry(proposed, cats);
    expect(paths(proposed, approved)).toEqual(['/tags/cats', '/tags', '/', '/recent', '/barn']);
    expect(paths(approved, withEntry(approved, { ...cats, name: 'Felines' }))).toContain('/barn');
    expect(paths(proposed, withRetired(proposed, cats, null))).toEqual([]);
    expect(paths(proposed, withRetired(proposed, cats, 'dogs'))).toEqual(
      expect.arrayContaining(['/tags/cats', '/tags/dogs', '/barn']),
    );
  });

  it('renders the pages that name a renamed type besides their primary one', () => {
    const inn = page('inn', { type: 'place', placeType: 'park', otherPlaceTypes: ['restaurant'] });
    const targets = planVocabularyRender(routes, {
      before: testVocabulary,
      after: withEntry(testVocabulary, { ...entry('types/restaurant'), name: 'Eatery' }),
      pages: [...pages, inn],
      photoIds: [],
      entries: new Map(),
    }).map((t) => routes.targetPath(t));
    expect(targets).toContain('/inn');
    expect(targets).not.toContain('/elm-park');
  });

  it('renders the lists that name a renamed area or primary place type for each page', () => {
    const inn = page('inn', {
      type: 'place',
      placeType: 'restaurant',
      otherPlaceTypes: ['park'],
      area: 'old-town',
      tags: ['dogs'],
    });
    const targets = (storageSlug: string, name: string) =>
      planVocabularyRender(routes, {
        before: testVocabulary,
        after: withEntry(testVocabulary, { ...entry(storageSlug), name }),
        pages: [inn],
        photoIds: [],
        entries: new Map(),
      }).map((t) => routes.targetPath(t));
    // The lists of its types and groups name the area.
    expect(targets('areas/old-town', 'Old Quarter')).toEqual(
      expect.arrayContaining([
        '/types/restaurant',
        '/types/food-and-drink',
        '/types/park',
        '/types/parks-and-outdoors',
        '/tags/dogs',
      ]),
    );
    // The lists of its area, its tags and its other groups name its primary type.
    expect(targets('types/restaurant', 'Eatery')).toEqual(
      expect.arrayContaining(['/areas/old-town', '/tags/dogs', '/types/parks-and-outdoors']),
    );
    // No list names a type that isn't the primary one.
    expect(targets('types/park', 'Green')).not.toContain('/areas/old-town');
    expect(targets('types/park', 'Green')).not.toContain('/tags/dogs');
  });

  it('renders the places on the map if one shows a renamed type or a new symbol', () => {
    const located = page('diner', {
      type: 'place',
      placeType: 'restaurant',
      location: { lat: 40, lng: -100 },
    });
    const targets = (after: Vocabulary) =>
      planVocabularyRender(routes, {
        before: testVocabulary,
        after,
        pages: [located],
        photoIds: [],
        entries: new Map(),
      }).map((t) => routes.targetPath(t));
    const restaurant = entry('types/restaurant');
    const map = '/map/places.geojson';
    expect(targets(withEntry(testVocabulary, { ...restaurant, name: 'Eatery' }))).toContain(map);
    expect(
      targets(withEntry(testVocabulary, { ...restaurant, symbol: 'restaurant' } as EntryData)),
    ).toContain(map);
    expect(
      targets(withEntry(testVocabulary, { ...entry('types/park'), name: 'Green' })),
    ).not.toContain(map);
  });

  it('renders the listings of a renamed place type, then the pages that show its name', () => {
    const after = withEntry(testVocabulary, { ...entry('types/restaurant'), name: 'Eatery' });
    expect(plan(after)).toEqual([
      '/types/restaurant',
      '/types/food-and-drink',
      '/types',
      '/',
      '/recent',
      '/diner',
      // Its row names the type.
      '/areas/old-town',
    ]);
  });

  it('renders pages that link to a renamed entry, and what its description links to', () => {
    const after = withEntry(testVocabulary, { ...entry('areas/old-town'), name: 'Old Quarter' });
    const paths = plan(after, testVocabulary, {
      'areas/old-town': {
        linkedFrom: ['history', 'areas/riverside'],
        linksTo: ['mill'],
        tags: ['dogs'],
      },
    });
    expect(paths).toEqual([
      '/areas/old-town',
      '/areas',
      // The description page has a tag.
      '/tags',
      '/',
      '/recent',
      '/diner',
      // Their rows name the area.
      '/types/restaurant',
      '/types/food-and-drink',
      '/history',
      '/areas/riverside',
      '/mill',
      '/tags/dogs',
    ]);
  });

  it('renders the place types of a renamed group, whose listings name it, but not their pages', () => {
    const after = withEntry(testVocabulary, {
      ...entry('types/food-and-drink'),
      name: 'Food',
      plural: 'Food',
    });
    expect(plan(after)).toEqual([
      '/types/food-and-drink',
      '/types/restaurant',
      '/types',
      '/',
      '/recent',
    ]);
  });

  it('renders only listings when a plural changes, and nothing for search words', () => {
    const type = entry('types/restaurant');
    const plural = withEntry(testVocabulary, { ...type, plural: 'Eateries' });
    expect(plan(plural)).toEqual(['/types/restaurant', '/types/food-and-drink', '/types', '/']);
    expect(plan(withEntry(testVocabulary, { ...type, terms: ['grill'] }))).toEqual([]);
  });

  it('renders both listings and both groups when an entry retires with a replacement', () => {
    const before = withEntry(testVocabulary, cafe);
    const paths = plan(withRetired(before, entry('types/restaurant'), 'cafe'), before);
    expect(paths).toEqual(
      expect.arrayContaining([
        '/types/restaurant',
        '/types/food-and-drink',
        '/types/cafe',
        '/types/parks-and-outdoors',
        '/types',
        '/diner',
      ]),
    );
    expect(paths).not.toContain('/elm-park');
  });

  it('renders the redirects and the pages of replaced entries when their replacement changes', () => {
    const before = withRetired(withEntry(testVocabulary, cafe), entry('types/restaurant'), 'cafe');
    const after = withEntry(before, { ...cafe, name: 'Coffee house' });
    expect(relabeledEntries(before, after)).toEqual(['types/cafe', 'types/restaurant']);
    expect(plan(after, before)).toContain('/diner');
    const gone = withRetired(before, cafe, 'park');
    expect(plan(gone, before)).toEqual(
      expect.arrayContaining(['/types/restaurant', '/types/cafe', '/types/park', '/diner']),
    );
  });

  it('renders the two groups when a place type moves to another group', () => {
    const after = withEntry(testVocabulary, {
      ...entry('types/restaurant'),
      group: 'parks-and-outdoors',
    });
    expect(plan(after).sort()).toEqual([
      '/',
      '/types',
      '/types/food-and-drink',
      '/types/parks-and-outdoors',
      '/types/restaurant',
    ]);
  });

  it('renders the lists that show an order when it changes', () => {
    const order = (v: Vocabulary | null) => plan(v ?? testVocabulary);
    expect(order(withMoved(testVocabulary, entry('areas/riverside'), 'up'))).toEqual([
      '/areas',
      '/',
    ]);
    expect(order(withMoved(testVocabulary, entry('types/food-and-drink'), 'down'))).toEqual([
      '/types',
      '/',
    ]);
    const two = withEntry(testVocabulary, { ...cafe, group: 'food-and-drink' });
    const moved = withMoved(two, { ...cafe, group: 'food-and-drink' }, 'up');
    expect(plan(moved ?? two, two)).toEqual(['/types/food-and-drink', '/types', '/']);
  });

  it('renders the whole site when the first area appears or the last one goes', () => {
    const none = { ...testVocabulary, areas: [] };
    const all = allTargets(routes, testVocabulary, pages, [PHOTO]);
    expect(plan(testVocabulary, none).sort()).toEqual(all.map((t) => routes.targetPath(t)).sort());
    // The listings of the areas that are gone must go too.
    expect(plan(none)).toEqual(
      expect.arrayContaining(['/history', '/tags/dogs', '/areas', '/areas/old-town']),
    );
  });
});

describe('allTargets', () => {
  it('keeps the address of a retired entry only if it has a replacement', () => {
    const v = withRetired(
      withRetired(testVocabulary, entry('areas/old-town'), 'riverside'),
      entry('types/park'),
      null,
    );
    const paths = allTargets(routes, v, [], []).map((t) => routes.targetPath(t));
    expect(paths).toContain('/areas/old-town');
    expect(paths).not.toContain('/types/park');
    expect(allTargets(routes, EMPTY_VOCABULARY, [], []).length).toBe(8);
  });
});

describe('planRender with retired entries', () => {
  it('renders the listings of the replacement', () => {
    const v = withRetired(
      withRetired(withEntry(testVocabulary, cafe), entry('types/restaurant'), 'cafe'),
      entry('areas/old-town'),
      'riverside',
    );
    const diner = pages[0] as PageSummary;
    const paths = planRender(routes, v, {
      slug: 'diner',
      before: null,
      after: diner,
      linksBefore: [],
      linksAfter: ['types/restaurant'],
      linkedFrom: [],
      photosBefore: [],
      photosAfter: [],
    }).map((t) => routes.targetPath(t));
    expect(paths).toEqual(
      expect.arrayContaining(['/areas/riverside', '/types/cafe', '/types/parks-and-outdoors']),
    );
    expect(paths).not.toContain('/areas/old-town');
    expect(paths).not.toContain('/types/restaurant');
  });
});
