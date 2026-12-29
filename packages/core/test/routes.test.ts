import { describe, expect, it } from 'vitest';
import type { RenderTarget } from '../src/index.js';
import { DEFAULT_AREA_PATH, Routes, routesFor } from '../src/index.js';
import { testConfig, testVocabulary } from '../src/testing/index.js';

const routes = new Routes(testConfig);
const wards = new Routes({ ...testConfig, areaPath: 'wards', formerAreaPaths: ['areas'] });

const all: RenderTarget[] = [
  { kind: 'home' },
  { kind: 'recent' },
  { kind: 'map-places' },
  { kind: 'offline' },
  { kind: 'page', slug: 'luckys-diner' },
  { kind: 'area-index' },
  { kind: 'area', slug: 'old-town' },
  { kind: 'place-type-index' },
  { kind: 'place-type', slug: 'park' },
  { kind: 'tag', slug: 'breakfast' },
  { kind: 'tag-index' },
  { kind: 'photo', id: '0123456789abcdef'.repeat(2) },
];

describe('targets', () => {
  it('round-trips every target through its path', () => {
    for (const target of all) {
      expect(routes.targetFromPath(routes.targetPath(target))).toEqual(target);
      expect(wards.targetFromPath(wards.targetPath(target))).toEqual(target);
    }
  });

  it('gives each target a distinct storage key', () => {
    expect(all.map((t) => routes.targetKey(t))).toEqual([
      'html/index.html',
      'html/recent.html',
      'html/map/places.geojson.html',
      'html/offline.html',
      'html/luckys-diner.html',
      'html/areas.html',
      'html/areas/old-town.html',
      'html/types.html',
      'html/types/park.html',
      'html/tags/breakfast.html',
      'html/tags.html',
      'html/media/0123456789abcdef0123456789abcdef.html',
    ]);
  });

  it('tags every target with the global html tag and its own path', () => {
    expect(routes.targetCacheTags({ kind: 'home' })).toEqual(['html', 'path:/']);
    expect(routes.targetCacheTags({ kind: 'tag', slug: 'x' })).toEqual(['html', 'path:/tags/x']);
    expect(wards.targetCacheTags({ kind: 'area', slug: 'x' })).toEqual(['html', 'path:/wards/x']);
  });

  it('ignores a trailing slash', () => {
    expect(routes.targetFromPath('/luckys-diner/')).toEqual({
      kind: 'page',
      slug: 'luckys-diner',
    });
    expect(routes.targetFromPath('/types/park//')).toEqual({ kind: 'place-type', slug: 'park' });
  });

  it.each([
    '',
    '/api',
    '/Bad',
    '/a/b/c',
    '/unknown/x',
    '/types/Bad',
    '/assets/theme.css',
    '//',
    '///',
    '//park',
  ])('returns null for "%s"', (path) => {
    expect(routes.targetFromPath(path)).toBeNull();
  });

  it('stays fast with a long run of slashes', () => {
    const run = '/'.repeat(1_000_000);
    expect(routes.targetFromPath(`/a${run}x`)).toBeNull();
    expect(routes.targetFromPath(run)).toBeNull();
    expect(routes.targetFromPath(`/park${run}`)).toEqual({ kind: 'page', slug: 'park' });
  });
});

describe('area routes', () => {
  it(`uses "${DEFAULT_AREA_PATH}" when the configuration sets no area path`, () => {
    expect(routes.areaPath).toBe('areas');
    expect(routes.targetPath({ kind: 'area', slug: 'old-town' })).toBe('/areas/old-town');
  });

  it('uses the configured area path', () => {
    expect(wards.targetPath({ kind: 'area-index' })).toBe('/wards');
    expect(wards.targetPath({ kind: 'area', slug: 'old-town' })).toBe('/wards/old-town');
  });

  it('maps a former area path to the area, so the server can redirect it', () => {
    expect(wards.targetFromPath('/areas')).toEqual({ kind: 'area-index' });
    expect(wards.targetFromPath('/areas/old-town')).toEqual({ kind: 'area', slug: 'old-town' });
  });

  it('leaves top-level slugs to ordinary pages, even the slug of an area', () => {
    expect(routes.targetFromPath('/old-town')).toEqual({ kind: 'page', slug: 'old-town' });
    expect(routes.pagePath('old-town')).toBe('/old-town');
  });

  it('shows a description page on the listing of its entry', () => {
    expect(routes.pagePath('areas/old-town')).toBe('/areas/old-town');
    expect(wards.pagePath('areas/old-town')).toBe('/wards/old-town');
    expect(routes.pageTarget('types/park')).toEqual({ kind: 'place-type', slug: 'park' });
    expect(routes.pagePath('luckys-diner')).toBe('/luckys-diner');
  });

  it('treats the old area path as an ordinary page slug once nothing reserves it', () => {
    expect(new Routes(testConfig).targetFromPath('/wards')).toEqual({
      kind: 'page',
      slug: 'wards',
    });
  });

  it('reserves the area path and former area paths for pages', () => {
    expect(wards.isValidPageSlug('wards')).toBe(false);
    expect(wards.isValidPageSlug('areas')).toBe(false);
    expect(wards.isValidPageSlug('tags')).toBe(false);
    expect(wards.isValidPageSlug('old-town')).toBe(true);
    expect(wards.isValidPageSlug('luckys-diner')).toBe(true);
  });

  it('keeps type description for the pages of entries in the vocabulary', () => {
    const check = (slug: string, type: 'description' | 'topic' | 'place', title: string) =>
      routes.checkPage(slug, { type, title, tags: [] }, testVocabulary);
    expect(check('areas/old-town', 'description', 'Old Town')).toEqual([]);
    expect(check('types/park', 'description', 'Park')).toEqual([]);
    expect(check('types/food-and-drink', 'description', 'Food and drink')).toEqual([]);
    expect(check('luckys-diner', 'place', 'X')).toEqual([]);
    expect(check('areas/old-town', 'topic', 'Old Town')[0]).toContain('must be description');
    expect(check('luckys-diner', 'description', 'X')[0]).toContain('only for the page');
    expect(check('areas/nowhere', 'description', 'X')[0]).toContain('names no area');
    expect(check('tags/dogs', 'description', 'dogs')).toEqual([]);
    const tagged = { type: 'description' as const, title: 'dogs', tags: ['breakfast'] };
    expect(routes.checkPage('tags/dogs', tagged, testVocabulary)[0]).toContain('cannot have tags');
    const area = { ...tagged, title: 'Old Town' };
    expect(routes.checkPage('areas/old-town', area, testVocabulary)).toEqual([]);
    expect(check('tags/farm', 'description', 'X')[0]).toContain('approved tag of this site');
    expect(check('areas', 'topic', 'X')[0]).toContain('cannot be used');
  });

  it("keeps a description page's title equal to the entry's name", () => {
    expect(
      routes.checkPage(
        'areas/old-town',
        { type: 'description', title: 'Downtown', tags: [] },
        testVocabulary,
      ),
    ).toEqual(['the title of this page is the name of what it describes: "Old Town"']);
  });

  it('reserves areas as a page slug, whatever the area path', () => {
    expect(wards.isValidPageSlug('areas')).toBe(false);
    expect(new Routes({ ...testConfig, areaPath: 'wards' }).isValidPageSlug('areas')).toBe(false);
    expect(routes.isValidStorageSlug('areas/old-town')).toBe(true);
    expect(routes.isValidStorageSlug('areas/Old')).toBe(false);
  });

  it('builds the routes of a configuration once', () => {
    expect(routesFor(testConfig)).toBe(routesFor(testConfig));
  });
});

describe('dedupeTargets', () => {
  it('keeps the first of two targets with the same key', () => {
    expect(
      routes.dedupeTargets([
        { kind: 'area', slug: 'old-town' },
        { kind: 'tag', slug: 'x' },
        { kind: 'area', slug: 'old-town' },
      ]),
    ).toEqual([
      { kind: 'area', slug: 'old-town' },
      { kind: 'tag', slug: 'x' },
    ]);
  });
});
