import { describe, expect, it } from 'vitest';
import type { PageChange, PageFrontmatter } from '../src/index.js';
import { planRender, Routes } from '../src/index.js';
import { testConfig, testVocabulary } from '../src/testing/index.js';

const routes = new Routes(testConfig);

const place = (overrides: Partial<PageFrontmatter> = {}): PageFrontmatter => ({
  title: "Lucky's Diner",
  type: 'place',
  placeType: 'restaurant',
  area: 'old-town',
  tags: ['breakfast'],
  ...overrides,
});

const change = (overrides: Partial<PageChange>): PageChange => ({
  slug: 'luckys-diner',
  before: place(),
  after: place(),
  linksBefore: [],
  linksAfter: [],
  linkedFrom: [],
  ...overrides,
});

const paths = (c: PageChange) =>
  planRender(routes, testVocabulary, c).map((t) => routes.targetPath(t));

describe('planRender', () => {
  it('renders a new page, its listings, both indexes, and pages with red links to it', () => {
    expect(
      paths(change({ before: null, linkedFrom: ['main-street'], linksAfter: ['town-hall'] })),
    ).toEqual([
      '/luckys-diner',
      '/',
      '/recent',
      '/areas/old-town',
      '/types/restaurant',
      '/types/food-and-drink',
      '/tags/breakfast',
      '/areas',
      '/types',
      '/events',
      '/tags',
      '/main-street',
      '/town-hall',
    ]);
  });

  it('renders only the page and its listings for a body-only edit', () => {
    expect(paths(change({ linksBefore: ['a'], linksAfter: ['a'], linkedFrom: ['b'] }))).toEqual([
      '/luckys-diner',
      '/',
      '/recent',
      '/areas/old-town',
      '/types/restaurant',
      '/types/food-and-drink',
      '/tags/breakfast',
    ]);
  });

  it('renders the old and new listing when a page moves', () => {
    const result = paths(
      change({ after: place({ area: 'riverside', placeType: 'park', tags: ['dogs'] }) }),
    );
    expect(result).toEqual(
      expect.arrayContaining([
        '/areas/old-town',
        '/areas/riverside',
        '/types/restaurant',
        '/types/park',
        '/types/food-and-drink',
        '/types/parks-and-outdoors',
        '/tags/breakfast',
        '/tags/dogs',
        '/areas',
        '/types',
        '/tags',
      ]),
    );
  });

  it('renders the listing of the tag that an alias stands for, and none for a new tag', () => {
    const vocabulary = {
      ...testVocabulary,
      retired: [{ kind: 'tag' as const, slug: 'hounds', name: 'hounds', replacement: 'dogs' }],
      unapprovedTags: [{ slug: 'cats', name: 'cats', status: 'proposed' as const }],
    };
    const after = place({ tags: ['cats', 'hounds', 'unknown'] });
    const result = planRender(routes, vocabulary, change({ after })).map((t) =>
      routes.targetPath(t),
    );
    expect(result.filter((p) => p.startsWith('/tags'))).toEqual([
      '/tags/breakfast',
      '/tags/dogs',
      '/tags',
    ]);
  });

  it('renders the listings of every place type, and the index when one changes', () => {
    const bar = place({ otherPlaceTypes: ['park'] });
    const added = paths(change({ after: bar }));
    expect(added).toEqual(
      expect.arrayContaining(['/types/restaurant', '/types/park', '/types/parks-and-outdoors']),
    );
    expect(added).toContain('/types');
    expect(paths(change({ before: bar }))).toEqual(
      expect.arrayContaining(['/types/park', '/types']),
    );
    const same = paths(change({ before: bar, after: bar }));
    expect(same).toContain('/types/park');
    expect(same).not.toContain('/types');
  });

  it('renders the place type alone when the vocabulary no longer knows its group', () => {
    const before = place({ placeType: 'retired-type' });
    expect(paths(change({ before, after: before }))).toEqual([
      '/luckys-diner',
      '/',
      '/recent',
      '/areas/old-town',
      '/types/retired-type',
      '/tags/breakfast',
    ]);
  });

  it('renders pages that gained or lost a backlink', () => {
    const result = paths(change({ linksBefore: ['kept', 'lost'], linksAfter: ['kept', 'gained'] }));
    expect(result).toContain('/lost');
    expect(result).toContain('/gained');
    expect(result).not.toContain('/kept');
  });

  it('renders every linked page when the title changes', () => {
    expect(
      paths(
        change({
          after: place({ title: 'New Name' }),
          linksBefore: ['kept'],
          linksAfter: ['kept'],
        }),
      ),
    ).toContain('/kept');
  });

  it('handles pages with no area, type or tags', () => {
    const bare: PageFrontmatter = { title: 'A', type: 'topic', tags: [] };
    expect(paths(change({ before: bare, after: bare }))).toEqual(['/luckys-diner', '/', '/recent']);
  });

  it('never lists a target twice', () => {
    const result = planRender(
      routes,
      testVocabulary,
      change({ before: null, linkedFrom: ['x', 'x'], linksAfter: ['x'] }),
    );
    expect(new Set(result.map((t) => routes.targetKey(t))).size).toBe(result.length);
  });

  it("renders the area and its index, not a page, when an area's description changes", () => {
    const areaPage: PageFrontmatter = { title: 'Old Town', type: 'description', tags: [] };
    expect(paths(change({ slug: 'areas/old-town', before: areaPage, after: areaPage }))).toEqual([
      '/areas/old-town',
      '/',
      '/recent',
      '/areas',
    ]);
  });

  it("renders the listing and the type index when a place type's description changes", () => {
    const parkPage: PageFrontmatter = { title: 'Park', type: 'description', tags: [] };
    expect(paths(change({ slug: 'types/park', before: null, after: parkPage }))).toEqual([
      '/types/park',
      '/',
      '/recent',
      '/areas',
      '/types',
      '/events',
      '/types/parks-and-outdoors',
    ]);
  });

  it('renders the area when a page gains a link to it', () => {
    const result = paths(change({ linksBefore: [], linksAfter: ['areas/riverside'] }));
    expect(result).toContain('/areas/riverside');
  });

  it('maps a link from a description page to the listing of its entry', () => {
    const result = paths(change({ before: null, linkedFrom: ['areas/riverside'] }));
    expect(result).toContain('/areas/riverside');
  });
});
