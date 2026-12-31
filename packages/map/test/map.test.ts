import type { PageRecord } from '@local-gazetteer/core';
import { EMPTY_PAGE_FORM, fnv1a } from '@local-gazetteer/core';
import { testConfig, testVocabulary } from '@local-gazetteer/core/testing';
import { renderEditor, renderHome, renderPage } from '@local-gazetteer/render';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { gzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { MAP_COLORS, readColors } from '../src/colors.js';
import type { MapScripts } from '../src/index.js';
import { buildMapScripts } from '../src/index.js';
import { readOptions } from '../src/options.js';
import { readShowsHistory, saveShowsHistory } from '../src/layers.js';
import type { PlaceFeature } from '../src/places.js';
import { MAX_CARD_PLACES, placesToDraw, placesToList, pressed } from '../src/places.js';
import type { MapBounds } from '../src/options.js';
import { fieldsAt, pointIn } from '../src/point.js';
import { GROUPS_LAYER, PLACES_LAYER, groupSize, mapStyle } from '../src/style.js';

const colors = readColors(() => ' #123456');

/**
 * Compressed sizes, which are what readers download (decision 0013). Raise them only on
 * purpose, for example for a new version of MapLibre.
 */
const BUDGETS: Record<string, number> = {
  map: 1024,
  'map-library': 300 * 1024,
  'map-worker': 160 * 1024,
};

describe('the scripts', () => {
  let scripts: MapScripts;
  beforeAll(async () => {
    scripts = await buildMapScripts(fnv1a);
  });

  it('stay within their size budgets', () => {
    expect(scripts.files).toHaveLength(Object.keys(BUDGETS).length);
    for (const { file, content } of scripts.files) {
      const size = gzipSync(content).length;
      const name = file.replace(/-[0-9a-f]+\.js$/, '');
      expect(size, `${file}: ${size} bytes compressed`).toBeLessThanOrEqual(BUDGETS[name] ?? 0);
    }
  });

  it('name each other, so that a change to one renames the first', () => {
    const [start, library, worker] = scripts.files;
    expect(scripts.start).toBe(start);
    expect(start?.content).toContain(`/assets/${library?.file}`);
    expect(library?.content).toContain(`/assets/${worker?.file}`);
  });

  it('keep the notice of the libraries, and name no source map', () => {
    expect(scripts.files[1]?.content).toContain('copyright MapLibre contributors');
    for (const { content } of scripts.files) expect(content).not.toContain('sourceMappingURL=map');
  });
});

describe('readOptions', () => {
  const data = {
    places: '/map/places.geojson',
    center: '-100,40',
    zoom: '14',
    bounds: '-100.1,39.9,-99.9,40.1',
  };

  it('reads what the home page writes', () => {
    const config = {
      ...testConfig,
      map: { ...testConfig.map, basemap: { file: 'anytown-1.pmtiles' } },
    };
    const home = renderHome(
      { config, assets: { stylesheets: [] }, vocabulary: testVocabulary },
      { recent: [], pages: [] },
    );
    const attributes = Object.fromEntries(
      [...home.matchAll(/ data-(places|center|zoom|bounds|basemap)="([^"]*)"/g)].map(
        ([, name, value]) => [name, value],
      ),
    );
    const { center, zoom, bounds } = testConfig.map;
    expect(readOptions(attributes)).toEqual({
      kind: 'locality',
      places: '/map/places.geojson',
      center: [center.lng, center.lat],
      zoom,
      bounds: [
        [bounds.sw.lng, bounds.sw.lat],
        [bounds.ne.lng, bounds.ne.lat],
      ],
      basemap: '/map/anytown-1.pmtiles',
    });
    expect(readOptions(data)).not.toHaveProperty('basemap');
  });

  it('reads what the page of a place writes', () => {
    const page = {
      slug: 'elm-park',
      title: 'Elm Park',
      type: 'place' as const,
      tags: [],
      location: { lat: 40.01, lng: -100.02 },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const config = {
      ...testConfig,
      map: { ...testConfig.map, basemap: { file: 'anytown-1.pmtiles' } },
    };
    const out = renderPage(
      { config, assets: { stylesheets: [] }, vocabulary: testVocabulary },
      { page: page as unknown as PageRecord, bodyHtml: '', hasText: false, backlinks: [] },
    );
    const attributes = Object.fromEntries(
      [...out.matchAll(/ data-(center|zoom|symbol|basemap)="([^"]*)"/g)].map(([, name, value]) => [
        name,
        value,
      ]),
    );
    expect(readOptions(attributes)).toEqual({
      kind: 'place',
      center: [-100.02, 40.01],
      zoom: 15,
      symbol: 'dot',
      basemap: '/map/anytown-1.pmtiles',
    });
  });

  it('reads what the editor writes', () => {
    const config = {
      ...testConfig,
      map: { ...testConfig.map, basemap: { file: 'anytown-1.pmtiles' } },
    };
    const assets = { stylesheets: [], mapScript: '/assets/map-1.js' };
    const out = renderEditor(
      { config, assets, account: null, csrfToken: null },
      {
        slug: 'elm-park',
        pagePath: '/elm-park',
        currentTitle: null,
        vocabulary: testVocabulary,
        fields: EMPTY_PAGE_FORM,
        baseRevisionId: null,
        editSummary: '',
        errors: [],
      },
    );
    const element = / data-map data-picker[^>]*>/.exec(out)?.[0] ?? '';
    const attributes = Object.fromEntries(
      [...element.matchAll(/ data-(\w+)(?:="([^"]*)")?/g)].map(([, name, value = '']) => [
        name,
        value,
      ]),
    );
    expect(readOptions(attributes)).toEqual({
      kind: 'picker',
      center: [-100, 40],
      zoom: testConfig.map.zoom,
      bounds: [
        [-100.1, 39.9],
        [-99.9, 40.1],
      ],
      basemap: '/map/anytown-1.pmtiles',
    });
  });

  it.each([
    { places: undefined },
    { center: '-100' },
    { center: 'here,there' },
    { zoom: '' },
    { bounds: '1,2,3' },
  ])('refuses %o', (damaged) => {
    expect(readOptions({ ...data, ...damaged })).toBeNull();
  });
});

describe('the point of the picker', () => {
  const bounds: MapBounds = [
    [-100.1, 39.9],
    [-99.9, 40.1],
  ];

  it('is written with the digits that matter', () => {
    expect(fieldsAt([-100.0234567, 40.0100001], bounds)).toEqual({
      lat: '40.01',
      lng: '-100.02346',
    });
  });

  it('stays inside the bounds, also after rounding', () => {
    expect(fieldsAt([-101, 41], bounds)).toEqual({ lat: '40.1', lng: '-100.1' });
    const fine: MapBounds = [
      [-100.123456, 39.9],
      [-99.9, 40.123454],
    ];
    const fields = fieldsAt([-100.123456, 40.123454], fine);
    expect(pointIn(fields, fine)).toEqual([Number(fields.lng), Number(fields.lat)]);
  });

  it('is read from the fields', () => {
    expect(pointIn({ lat: ' 40.01 ', lng: '-100.02' }, bounds)).toEqual([-100.02, 40.01]);
    expect(pointIn({ lat: '', lng: ' ' }, bounds)).toBe('empty');
  });

  it.each([
    ['', '-100'],
    ['40', ''],
    ['north', '-100'],
    ['41', '-100'],
    ['40', '100'],
  ])('is invalid for the fields %o and %o', (lat, lng) => {
    expect(pointIn({ lat, lng }, bounds)).toBe('invalid');
  });

  it('counts an empty field as missing where zero is on the map', () => {
    const atZero: MapBounds = [
      [-1, -1],
      [1, 1],
    ];
    expect(pointIn({ lat: '', lng: '0.5' }, atZero)).toBe('invalid');
    expect(pointIn({ lat: '0', lng: '0' }, atZero)).toEqual([0, 0]);
  });
});

describe('the style', () => {
  const places = 'list';

  it('is valid with and without a basemap', () => {
    const plain = mapStyle({ colors, places });
    const full = mapStyle({
      colors,
      places,
      basemapUrl: 'https://anytown.example/map/a.pmtiles',
    });
    expect(validateStyleMin(plain)).toEqual([]);
    expect(validateStyleMin(full)).toEqual([]);
    expect(Object.keys(plain.sources)).toEqual(['places']);
    // The last layer gets its room first, so a name covers no place and no group.
    const last = ['place-name', PLACES_LAYER, GROUPS_LAYER];
    expect(plain.layers.map((l) => l.id)).toEqual(['background', ...last]);
    expect(full.layers.slice(-3).map((l) => l.id)).toEqual(last);
  });

  it('makes groups only on the map of the locality', () => {
    expect(mapStyle({ colors, places }).sources.places).toMatchObject({ cluster: true });
    const small = mapStyle({ colors, places: { point: [-100, 40], symbol: 'park' } });
    expect(small.sources.places).not.toHaveProperty('cluster');
    expect(small.layers.map((l) => l.id)).not.toContain(GROUPS_LAYER);
  });

  it('has a wider ring for a number with three digits', () => {
    const layer = mapStyle({ colors, places }).layers.find(({ id }) => id === GROUPS_LAYER);
    expect(layer?.type === 'symbol' && layer.layout?.['icon-image']).toEqual([
      'step',
      ['get', 'point_count'],
      `group-${groupSize(99)}`,
      100,
      `group-${groupSize(100)}`,
    ]);
    expect(groupSize(100)).toBeGreaterThan(groupSize(99));
  });

  it('is valid with a single place, which needs no file', () => {
    const style = mapStyle({ colors, places: { point: [-100, 40], symbol: 'park' } });
    expect(validateStyleMin(style)).toEqual([]);
    expect(JSON.stringify(style.sources)).not.toContain('http');
  });

  it('is valid without places, for the picker', () => {
    const style = mapStyle({ colors, basemapUrl: 'https://anytown.example/map/a.pmtiles' });
    expect(validateStyleMin(style)).toEqual([]);
    expect(Object.keys(style.sources)).toEqual(['basemap']);
  });

  it('asks no other server for fonts or pictures, and takes every color from the theme', () => {
    const style = mapStyle({ colors, places, basemapUrl: 'https://anytown.example/a.pmtiles' });
    expect(style).not.toHaveProperty('glyphs');
    expect(style).not.toHaveProperty('sprite');
    const used = new Set(JSON.stringify(style).match(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/gi));
    expect([...used]).toEqual(['#123456']);
  });

  it('reads custom properties that are colors of the theme', () => {
    const names: string[] = [];
    readColors((name) => {
      names.push(name);
      return '';
    });
    expect(names).toEqual(MAP_COLORS.map((name) => `--color-${name}`));
  });
});

describe('the choice to see the history', () => {
  const memory = (value: string | null = null) => ({
    value,
    getItem() {
      return this.value;
    },
    setItem(_key: string, text: string) {
      this.value = text;
    },
  });

  it('stays on the device', () => {
    const storage = memory();
    expect(readShowsHistory(() => storage)).toBe(false);
    saveShowsHistory(() => storage, true);
    expect(readShowsHistory(() => storage)).toBe(true);
    saveShowsHistory(() => storage, false);
    expect(readShowsHistory(() => storage)).toBe(false);
  });

  it('ignores words that it does not know', () => {
    expect(readShowsHistory(() => memory('events'))).toBe(false);
    expect(readShowsHistory(() => memory('events history'))).toBe(true);
  });

  it('starts without the history, and does not fail, if the browser refuses storage', () => {
    const refused = () => {
      throw new Error('denied');
    };
    expect(readShowsHistory(refused)).toBe(false);
    expect(() => saveShowsHistory(refused, true)).not.toThrow();
  });
});

describe('placesToDraw', () => {
  const feature = (path: string, kind?: 'former'): PlaceFeature => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [-100, 40] },
    properties: { path, title: path, ...(kind ? { kind } : {}) },
  });
  const places = [feature('/bijou', 'former'), feature('/diner')];

  it('leaves out the past until the reader asks for the history', () => {
    expect(placesToDraw(places, false)).toEqual([places[1]]);
    expect(placesToDraw(places, true)).toEqual(places);
  });
});

describe('pressed', () => {
  const place = (path: string, distance: number) => ({ place: { path, title: path }, distance });
  const group = (id: number, distance: number) => ({
    group: { id, center: [-100, 40] as [number, number] },
    distance,
  });

  it('opens the group if it is the nearest', () => {
    expect(pressed([place('/a', 5), group(1, 9), group(2, -3)])).toEqual(group(2, 0).group);
  });

  it('lists the places if one of them is the nearest, and leaves the groups out', () => {
    const found = pressed([place('/b', 9), group(1, 4), place('/a', -2)]);
    expect(found).toEqual([place('/a', 0).place, place('/b', 0).place]);
  });

  it('lists nothing where nothing is', () => {
    expect(pressed([])).toEqual([]);
  });
});

describe('placesToList', () => {
  const near = (path: string, distance: number) => ({ place: { path, title: path }, distance });

  it('puts the nearest first, and each place once', () => {
    const list = placesToList([near('/b', 9), near('/a', 2), near('/b', 9)]);
    expect(list.map((p) => p.path)).toEqual(['/a', '/b']);
  });

  it('stops at a number that fits the card', () => {
    const many = Array.from({ length: 30 }, (_, i) => near(`/p-${i}`, i));
    expect(placesToList(many)).toHaveLength(MAX_CARD_PLACES);
  });
});
