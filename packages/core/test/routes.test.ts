import { describe, expect, it } from 'vitest';
import type { RenderTarget } from '../src/index.js';
import { DEFAULT_AREA_PATH, Routes, routesFor } from '../src/index.js';
import { testConfig } from '../src/testing/index.js';

const routes = new Routes(testConfig);
const wards = new Routes({ ...testConfig, areaPath: 'wards', formerAreaPaths: ['areas'] });

const all: RenderTarget[] = [
  { kind: 'home' },
  { kind: 'recent' },
  { kind: 'page', slug: 'luckys-diner' },
  { kind: 'area-index' },
  { kind: 'area', slug: 'old-town' },
  { kind: 'place-type-index' },
  { kind: 'place-type', slug: 'park' },
  { kind: 'tag', slug: 'breakfast' },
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
      'html/luckys-diner.html',
      'html/areas.html',
      'html/areas/old-town.html',
      'html/types.html',
      'html/types/park.html',
      'html/tags/breakfast.html',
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
  });

  it.each(['/api', '/Bad', '/a/b/c', '/unknown/x', '/types/Bad', '/assets/theme.css', '//'])(
    'returns null for %s',
    (path) => {
      expect(routes.targetFromPath(path)).toBeNull();
    },
  );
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

  it("maps an area's slug at the root to the area", () => {
    expect(routes.targetFromPath('/old-town')).toEqual({ kind: 'area', slug: 'old-town' });
    expect(routes.pagePath('old-town')).toBe('/areas/old-town');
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

  it('keeps type area for the pages of configured areas', () => {
    const title = 'Old Town';
    expect(routes.checkPage('old-town', { type: 'area', title })).toEqual([]);
    expect(routes.checkPage('luckys-diner', { type: 'place', title })).toEqual([]);
    expect(routes.checkPage('old-town', { type: 'topic', title })[0]).toContain('must be area');
    expect(routes.checkPage('luckys-diner', { type: 'area', title })[0]).toContain(
      'only for the page',
    );
    expect(routes.checkPage('areas', { type: 'topic', title })[0]).toContain('cannot be used');
  });

  it("keeps an area page's title equal to the area's name in the configuration", () => {
    expect(routes.checkPage('old-town', { type: 'area', title: 'Downtown' })).toEqual([
      `the title of an area page is the area's name in the configuration: "Old Town"`,
    ]);
    expect(routes.checkPage('old-town', { type: 'topic', title: 'Downtown' })).toHaveLength(2);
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
