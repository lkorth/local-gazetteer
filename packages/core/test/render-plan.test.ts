import { describe, expect, it } from 'vitest';
import type { PageChange, PageFrontmatter } from '../src/index.js';
import { planRender, Routes } from '../src/index.js';
import { testConfig } from '../src/testing/index.js';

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

const paths = (c: PageChange) => planRender(routes, c).map((t) => routes.targetPath(t));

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
      '/tags/breakfast',
      '/areas',
      '/types',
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
        '/tags/breakfast',
        '/tags/dogs',
        '/areas',
        '/types',
      ]),
    );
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
      change({ before: null, linkedFrom: ['x', 'x'], linksAfter: ['x'] }),
    );
    expect(new Set(result.map((t) => routes.targetKey(t))).size).toBe(result.length);
  });

  it("renders the area, not a page, when an area's own page changes", () => {
    const areaPage: PageFrontmatter = { title: 'Old Town', type: 'area', tags: [] };
    expect(paths(change({ slug: 'old-town', before: areaPage, after: areaPage }))).toEqual([
      '/areas/old-town',
      '/',
      '/recent',
      '/areas',
    ]);
  });

  it('renders the area when a page gains a link to an area page', () => {
    const result = paths(change({ linksBefore: [], linksAfter: ['riverside'] }));
    expect(result).toContain('/areas/riverside');
    expect(result).not.toContain('/riverside');
  });

  it('renders the area when a new page turns a link to it blue', () => {
    expect(paths(change({ before: null, linkedFrom: ['old-town'] }))).toContain('/areas/old-town');
  });
});
