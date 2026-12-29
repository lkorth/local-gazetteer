import type { PageRecord, PageSummary } from '@local-gazetteer/core';
import { testConfig, testVocabulary } from '@local-gazetteer/core/testing';
import { describe, expect, it } from 'vitest';
import { renderHome, renderMapPlaces, renderPage } from '../src/index.js';

const ctx = {
  config: testConfig,
  assets: { stylesheets: [] },
  vocabulary: {
    ...testVocabulary,
    placeTypes: testVocabulary.placeTypes.map((t) =>
      t.slug === 'park' ? { ...t, symbol: 'park' as const } : t,
    ),
  },
};
const page = (slug: string, fields: Partial<PageSummary> = {}): PageSummary => ({
  slug,
  title: slug,
  type: 'place',
  tags: [],
  updatedAt: '2026-01-01T00:00:00.000Z',
  location: { lat: 40, lng: -100 },
  ...fields,
});

describe('renderMapPlaces', () => {
  it('lists the pages with a location, in one order, with what the map shows', () => {
    const pages = [
      page('elm-park', { title: 'Elm "Park"', placeType: 'park', summary: 'Green.' }),
      page('diner', { placeType: 'restaurant' }),
      page('bijou', { former: true, placeType: 'park' }),
      page('council', { type: 'person-or-group' }),
      page('fair', { type: 'event' }),
      page('market', { type: 'event-series' }),
      page('race', { type: 'event-series', former: true }),
      page('flood', { type: 'history' }),
      page('nowhere', { location: undefined }),
      page('areas/old-town', { type: 'description' }),
    ];
    const text = renderMapPlaces(ctx, pages);
    expect(renderMapPlaces(ctx, pages.toReversed())).toBe(text);
    const { features } = JSON.parse(text) as { features: { properties: unknown }[] };
    expect(features.map((f) => f.properties)).toEqual([
      { path: '/bijou', title: 'bijou', type: 'Park', symbol: 'park', kind: 'former' },
      { path: '/council', title: 'council' },
      { path: '/diner', title: 'diner', type: 'Restaurant' },
      {
        path: '/elm-park',
        title: 'Elm "Park"',
        type: 'Park',
        symbol: 'park',
        summary: 'Green.',
      },
      { path: '/fair', title: 'fair', kind: 'event' },
      { path: '/flood', title: 'flood', kind: 'history' },
      { path: '/market', title: 'market' },
      { path: '/race', title: 'race', kind: 'ended' },
    ]);
  });
});

describe('the map on the home page', () => {
  const home = (map: Partial<typeof testConfig.map>, mapScript?: string) =>
    renderHome(
      {
        ...ctx,
        config: { ...testConfig, map: { ...testConfig.map, ...map } },
        assets: { stylesheets: [], ...(mapScript ? { mapScript } : {}) },
      },
      { recent: [], pages: [] },
    );

  it('loads the script of the map if the build made one', () => {
    expect(home({}, '/assets/map-1.js')).toContain(
      '<script type="module" src="/assets/map-1.js"></script>',
    );
    expect(home({})).not.toContain('<script type="module"');
  });

  it('says how many pages of the history the map leaves out at first, and nothing if there are none', () => {
    const withPages = (pages: PageSummary[]) => renderHome(ctx, { recent: [], pages });
    const pages = [
      page('elm-park'),
      page('bijou', { former: true }),
      page('walk', { type: 'guide' }),
      page('flood', { type: 'history' }),
      page('fair', { type: 'event' }),
      page('market', { type: 'event-series' }),
      page('race', { type: 'event-series', former: true }),
      page('meeting', { type: 'event', location: undefined }),
    ];
    const element =
      '<div class="map-layers" data-map-layers data-map-optional data-history="4"></div>';
    expect(withPages(pages)).toContain(element);
    expect(withPages(pages.toReversed())).toContain(element);
    const today = pages.filter((p) => ['elm-park', 'walk', 'market'].includes(p.slug));
    expect(withPages(today)).not.toContain('map-layers');
  });

  it('names the basemap, and gives OpenStreetMap the credit unless another source has it', () => {
    expect(home({})).not.toContain('Map data');
    const osm = home({ basemap: { file: 'a-1.pmtiles' } });
    expect(osm).toContain('data-basemap="/map/a-1.pmtiles"');
    expect(osm).toContain('https://www.openstreetmap.org/copyright');
    const credit = { name: 'The <County>', url: 'https://county.example/' };
    const own = home({ basemap: { file: 'a-1.pmtiles', credit } });
    expect(own).toContain(
      '<a href="https://county.example/" rel="noopener" class="external-link" target="_blank">The &lt;County&gt;<span class="visually-hidden"> (opens in a new tab)</span></a></p>',
    );
    expect(own).not.toContain('openstreetmap');
  });

  it('has the credit right under it, above the checkbox', () => {
    const map = { ...testConfig.map, basemap: { file: 'a-1.pmtiles' } };
    const out = renderHome(
      { ...ctx, config: { ...testConfig, map } },
      { recent: [], pages: [page('flood', { type: 'history' })] },
    );
    expect(out).toMatch(/<\/section>\n<p class="map-credit">.*<\/p>\n<div class="map-layers"/);
  });
});

describe('the map on the page of a place', () => {
  const show = (fields: Partial<PageSummary>, basemap = true) =>
    renderPage(
      {
        ...ctx,
        config: {
          ...testConfig,
          map: { ...testConfig.map, ...(basemap ? { basemap: { file: 'a-1.pmtiles' } } : {}) },
        },
        assets: { stylesheets: [], mapScript: '/assets/map-1.js' },
      },
      { page: page('elm-park', fields) as PageRecord, bodyHtml: '', hasText: false, backlinks: [] },
    );

  it('shows the place with its symbol, the credit and the script', () => {
    const out = show({ title: 'Elm "Park"', placeType: 'park' });
    expect(out).toContain('aria-label="Map of the streets around Elm &quot;Park&quot;"');
    expect(out).toContain('data-center="-100.00000,40.00000"');
    expect(out).toContain('data-symbol="park"');
    expect(out).toContain('https://www.openstreetmap.org/copyright');
    expect(out).toContain('src="/assets/map-1.js"');
    expect(show({})).toContain('data-symbol="dot"');
  });

  it('leaves out the map and its script, but not the link, without a basemap', () => {
    const out = show({}, false);
    expect(out).not.toContain('data-map ');
    expect(out).not.toContain('/assets/map-1.js');
    expect(out).toContain('Open 40.00000, -100.00000 in maps<span');
  });

  it('loads no script on a page without a location', () => {
    expect(show({ location: undefined })).not.toContain('/assets/map-1.js');
  });
});
