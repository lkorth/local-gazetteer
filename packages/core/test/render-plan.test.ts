import { describe, expect, it } from 'vitest';
import type { PageChange, PageFrontmatter } from '../src/index.js';
import { planNameRender, planPhotoRender, planRender, Routes } from '../src/index.js';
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
  photosBefore: [],
  photosAfter: [],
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
      '/map/places.geojson',
      '/offline',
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

  it('renders the places on the map when the map shows something else', () => {
    const at = (overrides: Partial<PageFrontmatter> = {}) =>
      place({ location: { lat: 40, lng: -100 }, summary: 'Pie.', ...overrides });
    const onMap = (before: PageFrontmatter, after: PageFrontmatter) =>
      paths(change({ before, after })).includes('/map/places.geojson');
    expect(onMap(place(), at())).toBe(true);
    expect(onMap(at(), place())).toBe(true);
    expect(onMap(at(), at({ location: { lat: 40.001, lng: -100 } }))).toBe(true);
    expect(onMap(at(), at({ title: 'The Diner' }))).toBe(true);
    expect(onMap(at(), at({ summary: 'More pie.' }))).toBe(true);
    expect(onMap(at(), at({ placeType: 'park' }))).toBe(true);
    // The map shows history pages and events that happen once only when a reader asks for them.
    const page = (type: PageFrontmatter['type']) => ({
      title: 'Old Mill',
      type,
      tags: [],
      location: { lat: 40, lng: -100 },
    });
    expect(onMap(page('guide'), page('history'))).toBe(true);
    expect(onMap(page('history'), page('event'))).toBe(true);
    expect(onMap(page('event'), page('event-series'))).toBe(true);
    expect(onMap(page('event-series'), page('guide'))).toBe(false);
    expect(onMap(page('guide'), page('topic'))).toBe(false);
    expect(onMap(at(), at({ former: true }))).toBe(true);
    expect(onMap(at({ former: true }), at())).toBe(true);
    expect(onMap(place(), place({ former: true }))).toBe(false);
    const series = page('event-series');
    const ended = { ...series, former: true as const };
    expect(onMap(series, ended)).toBe(true);
    expect(onMap(ended, series)).toBe(true);
    // The card has another word for each of them.
    expect(onMap(ended, { ...ended, type: 'place' })).toBe(true);
    expect(onMap(at(), at({ tags: ['dogs'], area: 'riverside' }))).toBe(false);
    expect(onMap(place(), place({ title: 'No location' }))).toBe(false);
    // The page of an area is not a place.
    const area = { title: 'Old Town', type: 'description' as const, tags: [] };
    expect(onMap(area, { ...area, location: { lat: 40, lng: -100 } })).toBe(false);
  });

  it('renders every list that says where a page is, or what it is, when only that changes', () => {
    const at = (street: string) => place({ address: { street } });
    // These lists name the area, the place type and the street of each page.
    const lists = [
      '/areas/old-town',
      '/types/restaurant',
      '/types/food-and-drink',
      '/tags/breakfast',
    ];
    expect(paths(change({ before: at('1 Hill Street'), after: at('2 Hill Street') }))).toEqual(
      expect.arrayContaining(lists),
    );
    expect(paths(change({ after: place({ area: 'riverside' }) }))).toEqual(
      expect.arrayContaining([...lists, '/areas/riverside']),
    );
    expect(paths(change({ after: place({ placeType: 'park' }) }))).toEqual(
      expect.arrayContaining([...lists, '/types/park', '/types/parks-and-outdoors']),
    );
  });

  it('renders every listing with a place when it closes, and when it opens again', () => {
    const open = place({ otherPlaceTypes: ['park'], tags: ['breakfast', 'dogs'] });
    const listings = [
      '/luckys-diner',
      '/',
      '/recent',
      '/areas/old-town',
      '/types/restaurant',
      '/types/food-and-drink',
      '/types/park',
      '/types/parks-and-outdoors',
      '/tags/breakfast',
      '/tags/dogs',
    ];
    const closed = { ...open, former: true as const };
    expect(paths(change({ before: open, after: closed }))).toEqual(listings);
    expect(paths(change({ before: closed, after: open }))).toEqual(listings);
  });

  it('renders every listing with an event series when it ends, takes place again, or becomes a place', () => {
    const series: PageFrontmatter = {
      title: 'Bathtub Race',
      type: 'event-series',
      eventCategories: ['festival'],
      area: 'old-town',
      tags: ['dogs'],
    };
    const ended = { ...series, former: true as const };
    const asPlace: PageFrontmatter = { ...ended, type: 'place', eventCategories: undefined };
    const listings = ['/', '/areas/old-town', '/events/festival', '/tags/dogs'];
    for (const [before, after] of [
      [series, ended],
      [ended, series],
      [ended, asPlace],
      [asPlace, ended],
    ] as const)
      expect(paths(change({ before, after }))).toEqual(expect.arrayContaining(listings));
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
      '/map/places.geojson',
      '/offline',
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

describe('the photos of a page', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((letter) => letter.repeat(32)) as [string, string, string];
  const photosIn = (overrides: Partial<PageChange>) =>
    paths(change(overrides)).filter((path) => path.startsWith('/media/'));

  it('get a new page when the page gains or loses them, because theirs lists it', () => {
    expect(photosIn({ photosBefore: [a, b], photosAfter: [b, c] })).toEqual([
      `/media/${a}`,
      `/media/${c}`,
    ]);
    expect(photosIn({ photosBefore: [a], photosAfter: [a] })).toEqual([]);
  });

  it('all get one when the page is new or has another title', () => {
    expect(photosIn({ before: null, photosAfter: [a] })).toEqual([`/media/${a}`]);
    expect(
      photosIn({ after: place({ title: 'New' }), photosBefore: [a, b], photosAfter: [a] }),
    ).toEqual([`/media/${a}`, `/media/${b}`]);
  });
});

describe('planNameRender', () => {
  it('has the lists that name authors, the photos of the person and the pages with them', () => {
    const id = 'a'.repeat(32);
    const names = (ids: string[], pages: string[]) =>
      planNameRender(routes, ids, pages).map((t) => routes.targetPath(t));
    expect(names([], [])).toEqual(['/', '/recent']);
    expect(names([id], ['mill', 'areas/old-town'])).toEqual([
      '/',
      '/recent',
      `/media/${id}`,
      '/mill',
      '/areas/old-town',
    ]);
  });
});

describe('planPhotoRender', () => {
  it('has the page of the photo first, then every page that shows it', () => {
    const id = 'a'.repeat(32);
    expect(
      planPhotoRender(routes, id, ['mill', 'types/restaurant']).map((t) => routes.targetPath(t)),
    ).toEqual([`/media/${id}`, '/mill', '/types/restaurant']);
  });
});
