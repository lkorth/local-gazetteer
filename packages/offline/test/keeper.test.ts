import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSET_CACHE,
  FILE_CACHE,
  Keeper,
  MAP_CACHE,
  MAX_FILES,
  MAX_MAP_PARTS,
  MAX_PAGES,
} from '../src/keeper.js';
import { PAGE_CACHE, SAVED_AT_HEADER } from '../src/shared.js';
import { FakeBrowser, ORIGIN, htmlPage, picture } from './fakes.js';

let browser: FakeBrowser;
let keeper: Keeper;
let work: Promise<unknown>[];
const later = (promise: Promise<unknown>) => void work.push(promise);

/** Puts a release of the site on the server: the assets that every page names. */
function release(hash: string) {
  const css = `/assets/theme-${hash}.css`;
  const font = `/assets/font-${hash}.woff2`;
  const js = `/assets/reader-${hash}.js`;
  browser.site.set(css, () => new Response(`@font-face { src: url('${font}') }`));
  browser.site.set(font, () => new Response('font'));
  browser.site.set(js, () => new Response('script'));
  const page = (text: string) => () =>
    htmlPage(
      `<!doctype html>\n<html lang="en"><link href="${css}"><script src="${js}"></script>${text}`,
    );
  browser.site.set('/offline', page('<h1>No connection</h1>'));
  return { css, font, js, page };
}

/** Puts the scripts of the map on the server. The first one names the library. */
function mapScripts(hash: string) {
  const start = `/assets/map-${hash}.js`;
  const library = `/assets/map-library-${hash}.js`;
  browser.site.set(start, () => new Response(`import("${library}")`));
  browser.site.set(library, () => new Response('library'));
  return { library, tag: `<script src="${start}"></script>` };
}

const visit = async (path: string) =>
  keeper.keepPage(ORIGIN + path, await browser.fetch(ORIGIN + path));
const kept = async (path: string) => (await keeper.page(ORIGIN + path))?.text();
const loadAsset = async (path: string) => {
  await keeper.asset(new Request(ORIGIN + path), later);
  await Promise.all(work);
};
const redirect = () =>
  Object.defineProperty(new Response(''), 'type', { value: 'opaqueredirect' }) as Response;

beforeEach(() => {
  browser = new FakeBrowser();
  keeper = new Keeper(browser);
  work = [];
});

describe('pages', () => {
  it('are kept with the time, and found again with a query or a slash at the end', async () => {
    const { page } = release('00000001');
    const zipped = { 'content-encoding': 'gzip', 'content-length': '9' };
    browser.site.set('/mill', async () => {
      const { headers, body } = page('The mill')();
      return new Response(body, { headers: { ...Object.fromEntries(headers), ...zipped } });
    });
    await visit('/mill');
    const copy = await keeper.page(`${ORIGIN}/mill/?from=mail`);
    const savedAt = copy?.headers.get(SAVED_AT_HEADER);
    expect(savedAt).toMatch(/^2026-12-20T12:/);
    // The reader script reads the time from the page itself.
    expect(await copy?.text()).toContain(`<html data-saved-at="${savedAt}" lang="en">`);
    expect(copy?.headers.get('content-encoding')).toBeNull();
    expect(await kept('/barn')).toBeUndefined();
  });

  it('come with their stylesheet, font, script and pictures', async () => {
    const { css, font, js, page } = release('00000001');
    browser.site.set('/mill', page('<img src="/media/mill.jpg"><img src="/media/gone.jpg">'));
    browser.site.set('/media/mill.jpg', () => picture());
    await visit('/mill');
    expect(browser.paths(ASSET_CACHE).sort()).toEqual([css, font, js].sort());
    expect(browser.paths(FILE_CACHE)).toEqual(['/media/mill.jpg']);

    // Everything is there already, so a second visit asks only for the page.
    browser.site.set('/mill', page('<img src="/media/mill.jpg">'));
    browser.requested.length = 0;
    await visit('/mill');
    expect(browser.requested).toEqual(['/mill']);
  });

  it('come with both pictures of the logo, so a kept page shows it in light and dark', async () => {
    const { page } = release('00000001');
    const [light, dark] = ['/assets/logo-00000001.svg', '/assets/logo-dark-00000001.svg'];
    for (const path of [light, dark]) browser.site.set(path, () => picture());
    browser.site.set(
      '/mill',
      page(
        `<picture><source media="(prefers-color-scheme: dark)" srcset="${dark}"><img class="site-logo" src="${light}" alt=""></picture>`,
      ),
    );
    await visit('/mill');
    expect(browser.paths(ASSET_CACHE)).toEqual(expect.arrayContaining([light, dark]));
    expect(browser.paths(FILE_CACHE)).toEqual([]);
  });

  it('are replaced by a newer version, and forgotten when they are gone', async () => {
    const { page } = release('00000001');
    browser.site.set('/mill', page('Old'));
    await visit('/mill');
    browser.site.set('/mill', page('New'));
    await visit('/mill');
    expect(await kept('/mill')).toContain('New');

    browser.site.set('/mill', () => new Response('', { status: 500 }));
    await visit('/mill');
    expect(await kept('/mill')).toContain('New');
    // The site refuses someone who is away (decision 0028). What they read at home stays.
    browser.site.set('/mill', () => {
      const headers = { 'content-type': 'text/html', 'cache-control': 'no-store' };
      return new Response('Not from here', { status: 403, headers });
    });
    await visit('/mill');
    expect(await kept('/mill')).toContain('New');
    // The server redirects `/mill/` to the page that we have.
    await keeper.keepPage(`${ORIGIN}/mill/`, redirect());
    expect(await kept('/mill')).toContain('New');
    await keeper.keepPage(`${ORIGIN}/mill`, redirect());
    expect(await kept('/mill')).toBeUndefined();
  });

  it('take the files of a photo with them when it is removed', async () => {
    const { page } = release('00000001');
    const [id, other] = ['a'.repeat(32), 'b'.repeat(32)];
    const image = (photo: string) => `<img src="/media/${photo}-1600.webp" alt="">`;
    const files = [`/media/${id}-1600.webp`, `/media/${id}-800.webp`, `/media/${other}-1600.webp`];
    for (const file of files) browser.site.set(file, () => picture());
    const shown = (photo: string) => page(`<a href="/media/${photo}">Photo</a>${image(photo)}`);
    const load = async () => {
      browser.site.set(`/media/${id}`, shown(id));
      browser.site.set(`/media/${other}`, shown(other));
      browser.site.set('/mill', page(image(id) + image(other)));
      for (const path of [`/media/${id}`, `/media/${other}`, '/mill']) await visit(path);
      // A phone chose another size than the one that a page names first.
      await keeper.file(new Request(`${ORIGIN}/media/${id}-800.webp`), later);
      await Promise.all(work);
      expect(browser.paths(FILE_CACHE).sort()).toEqual([...files].sort());
    };
    const expectOnlyOther = () =>
      expect(browser.paths(FILE_CACHE)).toEqual([`/media/${other}-1600.webp`]);
    const removed = page(`<link rel="canonical" href="/media/${id}"><h1>Removed</h1>`);

    // Its own page says so, also if that page itself was not kept.
    await load();
    browser.site.set(`/media/${id}`, removed);
    await visit(`/media/${id}`);
    expectOnlyOther();
    await load();
    browser.store(PAGE_CACHE).entries.delete(`${ORIGIN}/media/${id}`);
    browser.site.set(`/media/${id}`, removed);
    await visit(`/media/${id}`);
    expectOnlyOther();

    // A page that had the photo in its text shows it no more.
    await load();
    browser.site.set('/mill', page(`This photo was removed ${image(other)}`));
    await visit('/mill');
    expectOnlyOther();

    // The page is gone, or someone opened the address of a file.
    for (const path of [`/media/${id}`, `/media/${id}-800.webp`]) {
      await load();
      browser.site.delete(path);
      await visit(path);
      expectOnlyOther();
      browser.site.set(files[1] ?? '', () => picture());
    }
  });

  it('stay as they were if the device has no room for the new version', async () => {
    const { page } = release('00000001');
    browser.site.set('/mill', page('Old'));
    await visit('/mill');
    browser.site.set('/mill', page('New'));
    browser.store(PAGE_CACHE).full = true;
    await expect(visit('/mill')).rejects.toThrow('No room');
    expect(await kept('/mill')).toContain('Old');
    expect(await (await keeper.offlinePage()).text()).toContain('No connection');
  });

  it('for one visitor are never kept, not even when a page shows one as a picture', async () => {
    const { page } = release('00000001');
    browser.site.set('/account', () => htmlPage('Dot', { 'cache-control': 'no-store' }));
    browser.site.set('/mill', page('<img src="/account" alt="">'));
    await visit('/account');
    await visit('/mill');
    await keeper.file(new Request(`${ORIGIN}/account`), later);
    await Promise.all(work);
    expect(browser.paths(PAGE_CACHE).sort()).toEqual(['/mill', '/offline']);
    expect(browser.paths(FILE_CACHE)).toEqual([]);
  });

  it('that were opened longest ago go first when there are too many', async () => {
    const { page } = release('00000001');
    for (let i = 0; i <= MAX_PAGES; i++) browser.site.set(`/p${i}`, page(`${i}`));
    for (let i = 0; i < MAX_PAGES; i++) await visit(`/p${i}`);
    await visit('/p0');
    expect(browser.paths(PAGE_CACHE)).toHaveLength(MAX_PAGES + 1);
    await visit(`/p${MAX_PAGES}`);
    const paths = browser.paths(PAGE_CACHE);
    expect(paths.length).toBeLessThan(MAX_PAGES);
    expect(paths).not.toContain('/p1');
    expect(paths).toEqual(expect.arrayContaining(['/offline', '/p0', `/p${MAX_PAGES}`]));
  });

  it('can be fetched by path, but only from this site', async () => {
    const { page } = release('00000001');
    browser.site.set('/mill', page('The mill'));
    await keeper.fetchPage('/mill');
    expect(await kept('/mill')).toContain('The mill');
    browser.requested.length = 0;
    await keeper.fetchPage('//other.example/');
    expect(browser.requested).toEqual([]);
  });
});

describe('the page for everything else', () => {
  it('is kept by the install, which fails without it', async () => {
    await expect(keeper.install()).rejects.toThrow('HTTP 404');
    expect((await keeper.offlinePage()).type).toBe('error');
    release('00000001');
    await keeper.install();
    browser.online = false;
    expect(await (await keeper.offlinePage()).text()).toContain('No connection');
  });

  it('is fetched again when a page shows that there is a new release', async () => {
    browser.site.set('/mill', release('00000001').page(''));
    await visit('/mill');
    const { css, page } = release('00000002');
    browser.site.set('/mill', page(''));
    await visit('/mill');
    expect(await (await keeper.offlinePage()).text()).toContain(css);
  });
});

describe('assets of earlier releases', () => {
  it('stay while a kept page needs them, with what their scripts load', async () => {
    const first = release('00000001');
    const { library, tag } = mapScripts('00000001');
    browser.site.set('/mill', first.page(tag));
    browser.site.set('/barn', first.page(''));
    await visit('/mill');
    await visit('/barn');
    await loadAsset(library);

    const second = release('00000002');
    browser.site.set('/barn', second.page(''));
    await visit('/barn');
    expect(browser.paths(ASSET_CACHE)).toEqual(
      expect.arrayContaining([first.css, first.font, library, second.css, second.font]),
    );

    browser.site.set('/mill', second.page(''));
    await visit('/mill');
    expect(browser.paths(ASSET_CACHE).filter((path) => path.includes('00000001'))).toEqual([]);
  });

  it('go when only the map is new', async () => {
    const { page } = release('00000001');
    const old = mapScripts('0000000a');
    browser.site.set('/', page(old.tag));
    await visit('/');
    await loadAsset(old.library);
    browser.site.set('/', page(mapScripts('0000000b').tag));
    await visit('/');
    expect(browser.paths(ASSET_CACHE).filter((path) => path.includes('0000000a'))).toEqual([]);
  });

  it('go when a new service worker takes over, and the install itself removes nothing', async () => {
    release('00000001');
    browser.site.set('/assets/left-0000000a.js', () => new Response(''));
    await loadAsset('/assets/left-0000000a.js');
    await keeper.install();
    expect(browser.paths(ASSET_CACHE)).toContain('/assets/left-0000000a.js');
    await keeper.cleanUp();
    expect(browser.paths(ASSET_CACHE)).not.toContain('/assets/left-0000000a.js');
  });

  it('go without taking the assets of a page that opens at the same time', async () => {
    const first = release('00000001');
    browser.site.set('/barn', first.page(''));
    await visit('/barn');
    const second = release('00000002');
    const { library, tag } = mapScripts('00000002');
    browser.site.set('/barn', second.page(''));
    browser.site.set('/mill', second.page(tag));
    // The page and its library are stored while the barn is still being tidied up.
    const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 1));
    browser.store(PAGE_CACHE).delay = tick;
    browser.store(ASSET_CACHE).delay = tick;
    const mill = visit('/mill');
    await Promise.all([visit('/barn'), mill, loadAsset(library), keeper.cleanUp()]);
    expect(browser.paths(ASSET_CACHE).sort()).toEqual(
      [second.css, second.font, second.js, '/assets/map-00000002.js', library].sort(),
    );
  });
});

describe('assets and files', () => {
  it('an asset comes from the browser after the first time', async () => {
    const { css } = release('00000001');
    await loadAsset(css);
    browser.online = false;
    const request = new Request(ORIGIN + css);
    expect(await (await keeper.asset(request, later)).text()).toContain('@font-face');
    const missing = new Request(`${ORIGIN}/assets/gone-00000001.js`);
    await expect(keeper.asset(missing, later)).rejects.toThrow('Failed to fetch');
    browser.online = true;
    expect((await keeper.asset(missing, later)).status).toBe(404);
    expect(browser.paths(ASSET_CACHE)).toEqual([css]);
  });

  it('a file comes from the server, and from the browser without a connection', async () => {
    const request = new Request(`${ORIGIN}/media/mill.jpg`);
    browser.site.set('/media/mill.jpg', () => picture('one'));
    await keeper.file(request, later);
    browser.site.set('/media/mill.jpg', () => picture('two'));
    expect(await (await keeper.file(request, later)).text()).toBe('two');
    await Promise.all(work);
    browser.online = false;
    expect(await (await keeper.file(request, later)).text()).toBe('two');
    await expect(keeper.file(new Request(`${ORIGIN}/x.jpg`), later)).rejects.toThrow();
  });

  it('a photo is another size of it, if only that one is kept', async () => {
    const [id, other] = ['a'.repeat(32), 'b'.repeat(32)];
    const file = (photo: string, width: number) => `/media/${photo}-${width}.webp`;
    const { page } = release('00000001');
    browser.site.set(file(id, 800), () => picture('small'));
    browser.site.set('/mill', page(`<img src="${file(id, 800)}" alt="">`));
    await visit('/mill');
    browser.online = false;
    const ask = (path: string) => keeper.file(new Request(ORIGIN + path), later);
    expect(await (await ask(file(id, 1600))).text()).toBe('small');
    await expect(ask(file(other, 1600))).rejects.toThrow('Failed to fetch');
  });

  describe('one file of a photo', () => {
    const start = `/media/${'a'.repeat(32)}`;
    const [small, large, jpeg] = [
      `${start}-800.webp`,
      `${start}-1600.webp`,
      `${start}-1200.jpg`,
    ] as const;
    const ask = (path: string) => keeper.file(new Request(ORIGIN + path), later);
    const photosAsked = () => browser.requested.filter((path) => path.startsWith('/media/'));
    beforeEach(() => {
      const { page } = release('00000001');
      for (const path of [`${start}-320.webp`, small, large, jpeg])
        browser.site.set(path, () => picture(path));
      const sources = `${start}-320.webp 320w, ${small} 800w, ${large} 1600w`;
      const markup = `<picture><source srcset="${sources}"><img src="${jpeg}"></picture>`;
      browser.site.set('/mill', page(markup));
    });

    it('is enough for a page', async () => {
      await visit('/mill');
      expect(photosAsked()).toEqual([small]);
    });

    it('is one that is there already, if it is at least as large', async () => {
      for (const path of [large, jpeg]) {
        browser.store(FILE_CACHE).entries.clear();
        await ask(path);
        await Promise.all(work);
        browser.requested.length = 0;
        await visit('/mill');
        expect(photosAsked()).toEqual([]);
        expect(browser.paths(FILE_CACHE)).toEqual([path]);
      }
      browser.store(FILE_CACHE).entries.clear();
      await ask(`${start}-320.webp`);
      await Promise.all(work);
      await visit('/mill');
      expect(browser.paths(FILE_CACHE)).toContain(small);
    });

    it('never makes a page wait for a file that is still on its way', async () => {
      browser.site.set(large, () => new Promise<Response>(() => undefined));
      void ask(large);
      await visit('/mill');
      expect(await kept('/mill')).toContain(large);
      expect(browser.paths(FILE_CACHE)).toEqual([small]);
    });
  });

  it('no size of a photo stays after the server said that another one is gone', async () => {
    const [id, other] = ['a'.repeat(32), 'b'.repeat(32)];
    const small = `/media/${id}-800.webp`;
    const large = `/media/${id}-1600.webp`;
    const ask = (path: string) => keeper.file(new Request(ORIGIN + path), later);
    for (const path of [small, large, `/media/${other}-800.webp`]) {
      browser.site.set(path, () => picture());
      await ask(path);
    }
    await Promise.all(work);
    browser.site.delete(large);
    expect((await ask(large)).status).toBe(404);
    await Promise.all(work);
    expect(browser.paths(FILE_CACHE)).toEqual([`/media/${other}-800.webp`]);
    browser.online = false;
    await expect(ask(large)).rejects.toThrow('Failed to fetch');
  });

  it('a picture that the server took away goes, and one that only failed stays', async () => {
    const request = new Request(`${ORIGIN}/media/mill.webp`);
    browser.site.set('/media/mill.webp', () => picture('one'));
    await keeper.file(request, later);
    await Promise.all(work);
    browser.site.set('/media/mill.webp', () => new Response('', { status: 500 }));
    await keeper.file(request, later);
    await Promise.all(work);
    expect(browser.paths(FILE_CACHE)).toEqual(['/media/mill.webp']);
    browser.site.set('/media/mill.webp', () => new Response('', { status: 404 }));
    expect((await keeper.file(request, later)).status).toBe(404);
    await Promise.all(work);
    expect(browser.paths(FILE_CACHE)).toEqual([]);
  });

  it('the oldest files go first when there are too many', async () => {
    for (let i = 0; i <= MAX_FILES; i++) {
      browser.site.set(`/${i}.jpg`, () => picture());
      await keeper.file(new Request(`${ORIGIN}/${i}.jpg`), later);
      await Promise.all(work);
    }
    expect(browser.paths(FILE_CACHE).length).toBeLessThan(MAX_FILES);
    expect(browser.paths(FILE_CACHE)).not.toContain('/0.jpg');
    expect(browser.paths(FILE_CACHE)).toContain(`/${MAX_FILES}.jpg`);
  });

  it('a full browser still gets the answer', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { css } = release('00000001');
    browser.store(ASSET_CACHE).full = true;
    expect((await keeper.asset(new Request(ORIGIN + css), later)).status).toBe(200);
    await Promise.all(work);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe('parts of the map', () => {
  const ask = async (range: string, file = 'one', init: RequestInit = {}) => {
    const url = `${ORIGIN}/map/${file}.pmtiles`;
    const answer = await keeper.mapPart(new Request(url, { ...init, headers: { range } }), later);
    await Promise.all(work.splice(0));
    return answer;
  };
  const tiles = (body = 'tiles') =>
    new Response(body, { status: 206, headers: { 'content-range': 'bytes 0-4/99' } });

  beforeEach(() => {
    browser.site.set('/map/one.pmtiles', () => tiles());
    browser.site.set('/map/two.pmtiles', () => tiles());
  });

  it('are kept by their range, and stay partial answers', async () => {
    expect((await ask('bytes=0-4')).status).toBe(206);
    browser.online = false;
    const answer = await ask('bytes=0-4');
    expect([answer.status, answer.headers.get('content-range'), await answer.text()]).toEqual([
      206,
      'bytes 0-4/99',
      'tiles',
    ]);
    await expect(ask('bytes=5-9')).rejects.toThrow();
  });

  it('are not kept if the server says so', async () => {
    browser.site.set('/map/one.pmtiles', () => {
      const answer = tiles();
      answer.headers.set('cache-control', 'no-store');
      return answer;
    });
    expect(await (await ask('bytes=0-4')).text()).toBe('tiles');
    browser.online = false;
    await expect(ask('bytes=0-4')).rejects.toThrow();
  });

  it('come from the server again when the map asks for that', async () => {
    await ask('bytes=0-4');
    browser.site.set('/map/one.pmtiles', () => tiles('fresh'));
    expect(await (await ask('bytes=0-4', 'one', { cache: 'reload' })).text()).toBe('fresh');
    expect(await (await ask('bytes=0-4')).text()).toBe('fresh');
  });

  it('are not kept if the server has an error', async () => {
    browser.site.delete('/map/one.pmtiles');
    expect((await ask('bytes=0-4')).status).toBe(404);
    expect(browser.paths(MAP_CACHE)).toEqual([]);
  });

  it('stay while they are in use, such as the first part, which every map needs', async () => {
    for (let i = 0; i < MAX_MAP_PARTS; i++) await ask(`bytes=${i}-${i}`);
    await ask('bytes=0-0');
    await ask('bytes=9999-9999');
    browser.online = false;
    expect((await ask('bytes=0-0')).status).toBe(206);
    await expect(ask('bytes=1-1')).rejects.toThrow();
  });

  it('of an earlier file go when there is a new file', async () => {
    await ask('bytes=0-4', 'one');
    await ask('bytes=0-4', 'two');
    expect(browser.paths(MAP_CACHE)).toEqual(['/map/two.pmtiles?part=bytes%3D0-4']);
  });
});
