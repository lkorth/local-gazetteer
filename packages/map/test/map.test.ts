import type { PageRecord } from '@local-gazetteer/core';
import { fnv1a } from '@local-gazetteer/core';
import { testConfig, testVocabulary } from '@local-gazetteer/core/testing';
import { renderHome, renderPage } from '@local-gazetteer/render';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { gzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { MAP_COLORS, readColors } from '../src/colors.js';
import type { MapScripts } from '../src/index.js';
import { buildMapScripts } from '../src/index.js';
import { readOptions } from '../src/options.js';
import { MAX_CARD_PLACES, placesToList } from '../src/places.js';
import { mapStyle } from '../src/style.js';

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
      { page: page as unknown as PageRecord, bodyHtml: '', backlinks: [] },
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

describe('the style', () => {
  const places = 'https://anytown.example/map/places.geojson';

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
    expect(plain.layers.map((l) => l.id)).toEqual(['background', 'place-name', 'places']);
    expect(full.layers.at(-1)?.id).toBe('places');
  });

  it('is valid with a single place, which needs no file', () => {
    const style = mapStyle({ colors, places: { point: [-100, 40], symbol: 'park' } });
    expect(validateStyleMin(style)).toEqual([]);
    expect(JSON.stringify(style.sources)).not.toContain('http');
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
