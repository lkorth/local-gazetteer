import { describe, expect, it } from 'vitest';
import {
  assetsIn,
  filesIn,
  isGone,
  isKeepable,
  isKeepableFile,
  pagePath,
  requestKind,
} from '../src/requests.js';
import { ORIGIN, htmlPage } from './fakes.js';

const request = (path: string, init: Partial<Request> = {}) => ({
  method: 'GET',
  url: new URL(path, ORIGIN).href,
  mode: 'no-cors' as const,
  destination: '' as const,
  headers: new Headers(),
  ...init,
});

describe('requestKind', () => {
  it.each([
    ['page', request('/luckys-diner', { mode: 'navigate' })],
    ['page', request('/edit/luckys-diner', { mode: 'navigate' })],
    ['asset', request('/assets/theme-54bbd7c4.css')],
    ['asset', request('/assets/font-overpass-latin-c2a6923b.woff2')],
    ['file', request('/map/places.geojson')],
    ['file', request('/map/places.geojson', { headers: new Headers({ range: 'bytes=0-9' }) })],
    ['file', request('/media/mill.jpg', { destination: 'image' })],
    [
      'map-part',
      request('/map/anytown.pmtiles', { headers: new Headers({ range: 'bytes=0-99' }) }),
    ],
  ])('is %s', (kind, req) => {
    expect(requestKind(req, ORIGIN)).toBe(kind);
  });

  it.each([
    ['a form', request('/edit/luckys-diner', { mode: 'navigate', method: 'POST' })],
    ['a sign-in with a passkey', request('/login/passkey', { mode: 'navigate', method: 'POST' })],
    ['a challenge for a passkey', request('/login/passkey/options', { method: 'POST' })],
    ['another site', request('https://other.example/', { mode: 'navigate' })],
    ['suggestions', request('/search/suggest?q=mill')],
    ['the API', request('/api/health')],
    ['an asset that can change', request('/assets/manifest.json')],
    ['the service worker itself', request('/assets/offline-worker.js')],
  ])('leaves %s to the browser', (_, req) => {
    expect(requestKind(req, ORIGIN)).toBeNull();
  });
});

it('pagePath drops the query and the slash at the end', () => {
  expect(pagePath(`${ORIGIN}/luckys-diner/?from=mail#menu`)).toBe('/luckys-diner');
  expect(pagePath(`${ORIGIN}/types/mill//`)).toBe('/types/mill');
  for (const path of ['/', '//', '///']) expect(pagePath(`${ORIGIN}${path}`)).toBe('/');
});

it('pagePath takes a filtered list of questions for another page than the whole list', () => {
  const path = (query: string) => pagePath(`${ORIGIN}/questions${query}`);
  for (const query of ['?type=wrong', '?area=&about=elm-park', '?show=answered', '?page=2'])
    expect(path(query)).toBe(`/questions${query}`);
  for (const query of ['', '?type=&area=', '?from=mail']) expect(path(query)).toBe('/questions');
});

it('pagePath stays fast with a long run of slashes', () => {
  const run = '/'.repeat(1_000_000);
  expect(pagePath(`${ORIGIN}/a${run}x`)).toBe(`/a${run}x`);
  expect(pagePath(`${ORIGIN}/a${run}`)).toBe('/a');
});

describe('isKeepable', () => {
  it('takes a page that every reader shares', () => {
    const headers = { 'cache-control': 'public, max-age=0, must-revalidate' };
    expect(isKeepable('/luckys-diner', htmlPage('', headers))).toBe(true);
    // With a limit on reading, no shared cache may keep the page, but the reader's device may.
    const limited = { 'cache-control': 'private, max-age=0, must-revalidate' };
    expect(isKeepable('/luckys-diner', htmlPage('', limited))).toBe(true);
  });

  it('refuses pages for one visitor, search results, errors, other files and redirects', () => {
    for (const value of ['no-store', 'max-age=0, No-Store', 'private, no-store'])
      expect(isKeepable('/account', htmlPage('', { 'cache-control': value }))).toBe(false);
    expect(isKeepable('/edit', htmlPage('', { 'cache-control': 'no-store' }))).toBe(false);
    expect(isKeepable('/search', htmlPage(''))).toBe(false);
    expect(isKeepable('/x', new Response('', { status: 500 }))).toBe(false);
    expect(isKeepable('/x', Response.json({}))).toBe(false);
    expect(isKeepable('/x', new Response(null))).toBe(false);
    const redirected = Object.defineProperty(htmlPage(''), 'redirected', { value: true });
    expect(isKeepable('/x', redirected)).toBe(false);
  });
});

it('isKeepableFile takes pictures and map data, and never a page for one visitor', () => {
  const file = (type: string, control = 'max-age=0') =>
    new Response('', { headers: { 'content-type': type, 'cache-control': control } });
  expect(isKeepableFile(file('image/jpeg'))).toBe(true);
  expect(isKeepableFile(file('application/geo+json'))).toBe(true);
  expect(isKeepableFile(file('image/jpeg', 'no-store'))).toBe(false);
  expect(isKeepableFile(file('text/html; charset=utf-8'))).toBe(false);
  expect(isKeepableFile(new Response(null))).toBe(false);
});

it('isGone tells a missing or moved page from an error, and from a slash at the end', () => {
  const answer = (status: number) => new Response('', { status });
  const url = `${ORIGIN}/types/mill`;
  expect([404, 410, 200, 500].map((status) => isGone(url, answer(status)))).toEqual([
    true,
    true,
    false,
    false,
  ]);
  const moved = Object.defineProperty(answer(200), 'type', { value: 'opaqueredirect' });
  expect(isGone(`${url}?from=mail`, moved)).toBe(true);
  expect(isGone(`${url}/`, moved)).toBe(false);
});

it('assetsIn and filesIn find what a page needs', () => {
  const html =
    '<link rel="stylesheet" href="/assets/theme-54bbd7c4.css">' +
    '<script type="module" src="/assets/reader-b56dfc4a.js"></script>' +
    '<script type="module" src="/assets/reader-b56dfc4a.js"></script>' +
    '<section data-places="/map/places.geojson"></section>' +
    '<img alt="" src="/media/mill.jpg?w=1&#x26;h=2"><img src="//other.example/x.png">' +
    '<p>An editor wrote src="/admin/review" here.</p>';
  expect(assetsIn(html)).toEqual(['/assets/theme-54bbd7c4.css', '/assets/reader-b56dfc4a.js']);
  expect(filesIn(html)).toEqual(['/map/places.geojson', '/media/mill.jpg?w=1&h=2']);
});

it('filesIn stays fast with `<img` in the words for a picture', () => {
  // Markdown keeps a `<` in the `alt` of a picture as it is.
  const tags = '<img <section '.repeat(20_000);
  expect(filesIn(`<img src="/media/mill.jpg" alt="${tags}">`)).toEqual(['/media/mill.jpg']);
  expect(filesIn(tags)).toEqual([]);
});

it('filesIn finds one file of each photo, and never the JPEG file', () => {
  const [mill, barn, sign] = ['a', 'b', 'c'].map((digit) => `/media/${digit.repeat(32)}`);
  const picture = (srcSet: string, photo = '') =>
    `<picture><source type="image/webp" srcset="${srcSet}" sizes="100vw"><img class="x" src="${photo}-1200.jpg" alt="East > West" loading="lazy"></picture>`;
  const html =
    picture(`${mill}-320.webp 320w, ${mill}-800.webp 800w, ${mill}-1600.webp 1200w`, mill) +
    picture(`${barn}-320.webp 200w`, barn) +
    picture(`${sign}-320.webp`, sign) +
    '<img src="/media/mill.jpg">';
  expect(filesIn(html)).toEqual([
    `${mill}-800.webp`,
    `${barn}-320.webp`,
    `${sign}-320.webp`,
    '/media/mill.jpg',
  ]);
});
