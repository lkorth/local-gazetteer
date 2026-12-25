import { testConfig } from '@local-gazetteer/core/testing';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { createWorker, R2HtmlStore, submitRevision } from '../src/index.js';
import { parseRange } from '../src/basemap-route.js';
import { ORIGIN, makeDeps, revision, source } from './helpers.js';
import { call, get } from './http.js';

const withBasemap = createWorker({
  ...testConfig,
  map: { ...testConfig.map, basemap: { file: 'test-1.pmtiles' } },
});

const part = (range?: string, path = '/map/test-1.pmtiles', handler = withBasemap) =>
  call(new Request(`${ORIGIN}${path}`, { headers: range ? { range } : {} }), env, handler);

const head = (range?: string, bindings: object = env) =>
  call(
    new Request(`${ORIGIN}/map/test-1.pmtiles`, {
      method: 'HEAD',
      headers: range ? { range } : {},
    }),
    bindings as typeof env,
    withBasemap,
  );

describe('the places on the map', () => {
  it('are a file that a publish writes and readers get as GeoJSON', async () => {
    const deps = makeDeps();
    const fields = { title: 'Elm Park', type: 'place', place_type: 'park' };
    const located = { ...fields, location: '{ lat: 40.001, lng: -100.002 }' };
    await submitRevision(deps, revision('elm-park', source(located)));

    const response = await get('/map/places.geojson');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/geo+json');
    expect(response.headers.get('etag')).toMatch(/^"/);
    expect(await response.json()).toEqual({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-100.002, 40.001] },
          properties: { path: '/elm-park', title: 'Elm Park', type: 'Park' },
        },
      ],
    });

    // The page loses its location, so it leaves the map.
    await submitRevision(
      deps,
      revision('elm-park', source(fields), { baseRevisionId: 'rev-0001' }),
    );
    expect(deps.purger.calls.at(-1)).toContain('path:/map/places.geojson');
    const stored = await new R2HtmlStore(env.CONTENT).get('html/map/places.geojson.html');
    expect(JSON.parse(stored?.html ?? '')).toEqual({ type: 'FeatureCollection', features: [] });
  });
});

describe('the basemap', () => {
  it('answers with the part that the browser asks for, to keep for a year', async () => {
    await env.CONTENT.put('map/test-1.pmtiles', 'PMTiles-0123456789');
    const response = await part('bytes=8-11');
    expect(response.status).toBe(206);
    expect(await response.text()).toBe('0123');
    expect(response.headers.get('content-range')).toBe('bytes 8-11/18');
    expect(response.headers.get('content-length')).toBe('4');
    expect(response.headers.get('cache-control')).toContain('immutable');
    expect(response.headers.get('etag')).toBeTruthy();
  });

  it('cuts a part at the end of the file, because the first request can be too long', async () => {
    await env.CONTENT.put('map/test-1.pmtiles', 'PMTiles');
    const response = await part('bytes=0-16383');
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 0-6/7');
    expect(await response.text()).toBe('PMTiles');
  });

  it('refuses the whole file, and a part after its end', async () => {
    await env.CONTENT.put('map/test-1.pmtiles', 'PMTiles');
    expect((await part()).status).toBe(416);
    expect((await part('bytes=100-200')).status).toBe(416);
  });

  it('answers HEAD with the headers of the part, and no body', async () => {
    await env.CONTENT.put('map/test-1.pmtiles', 'PMTiles-0123456789');
    const response = await head('bytes=8-11');
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 8-11/18');
    expect(response.headers.get('content-length')).toBe('4');
    expect(response.headers.get('content-type')).toBe('application/vnd.pmtiles');
    expect(response.headers.get('cache-control')).toContain('immutable');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await response.text()).toBe('');
  });

  it('answers HEAD without a range like GET, and reads nothing', async () => {
    const read = vi.fn();
    const response = await head(undefined, { ...env, CONTENT: { get: read } });
    expect(response.status).toBe(416);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toBe('');
    expect(read).not.toHaveBeenCalled();
  });

  // The Worker would otherwise keep the stream from R2 open. Hono cancels it since 5.0.5.
  it('cancels the stream from storage for HEAD', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({ cancel });
    const read = async () => ({ body, size: 18, httpEtag: '"etag"' });
    const response = await head('bytes=8-11', { ...env, CONTENT: { get: read } });
    expect(response.status).toBe(206);
    await expect.poll(() => cancel.mock.calls.length).toBe(1);
  });

  it('is not there without the file, or for another name', async () => {
    const missing = await part('bytes=0-1');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('cache-control')).toBe('no-store');
    await env.CONTENT.put('map/other.pmtiles', 'secret');
    expect((await part('bytes=0-1', '/map/other.pmtiles')).status).toBe(404);
    // An instance without a basemap has no route at all.
    await env.CONTENT.put('map/test-1.pmtiles', 'PMTiles');
    const none = await part('bytes=0-1', '/map/test-1.pmtiles', createWorker(testConfig));
    expect(none.status).toBe(404);
  });

  it.each([undefined, 'bytes=-5', 'bytes=5-', 'bytes=5-1', 'bytes=0-1,3-4', 'bytes=0-99999999'])(
    'does not read the range %s',
    (header) => {
      expect(parseRange(header)).toBeNull();
    },
  );
});
