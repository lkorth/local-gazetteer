import {
  assetsIn,
  filesIn,
  isGone,
  isKeepable,
  isKeepableFile,
  mayBeKept,
  pagePath,
  photoWidth,
  photosIn,
} from './requests.js';
import { OFFLINE_PAGE_PATH, PAGE_CACHE, SAVED_AT_ATTRIBUTE, SAVED_AT_HEADER } from './shared.js';

/** Hashed assets. An asset stays as long as a kept page needs it. */
export const ASSET_CACHE = 'gazetteer-assets';
/** Pictures, and the places on the map. */
export const FILE_CACHE = 'gazetteer-files';
/** The parts of the map's tile file. */
export const MAP_CACHE = 'gazetteer-map';

/** The most that a browser keeps of each. What the reader used longest ago goes first. */
export const MAX_PAGES = 200;
export const MAX_FILES = 200;
/** One view of the map needs a few parts. */
export const MAX_MAP_PARTS = 300;

/** What the keeper needs from the browser. Tests pass their own. */
export interface Browser {
  caches: Pick<CacheStorage, 'open'>;
  fetch: (input: string | Request) => Promise<Response>;
  origin: string;
  now: () => Date;
}

/** Takes work that goes on after the reader has the answer. */
export type Later = (work: Promise<unknown>) => void;

/**
 * Keeps the pages that a reader opened, with everything they need, and finds them again.
 * `worker.ts` connects it to the events of the service worker.
 */
export class Keeper {
  /** Changes to the pages run one after another, so none removes what another just stored. */
  private lastChange: Promise<unknown> = Promise.resolve();

  constructor(private readonly browser: Browser) {}

  /**
   * Fetches the page that stands in for the others. An earlier service worker can still run,
   * so this only adds. `cleanUp` removes, once this one is in charge.
   */
  install(): Promise<void> {
    return this.inTurn(() => this.storeOfflinePage());
  }

  cleanUp(): Promise<void> {
    return this.inTurn(() => this.removeUnusedAssets());
  }

  /** Fetches a page and keeps it. For a page that did not come through the service worker. */
  async fetchPage(path: string): Promise<void> {
    const url = this.url(path);
    // A path such as `//other.example` leads off this site.
    if (new URL(url).origin !== this.browser.origin) return;
    await this.keepPage(url, await this.browser.fetch(url));
  }

  /** Looks at the server's answer for a page: keeps it, or forgets a page that is gone. */
  async keepPage(url: string, response: Response): Promise<void> {
    const path = pagePath(url);
    if (isGone(url, response)) await this.inTurn(() => this.forgetPage(path));
    else if (isKeepable(path, response)) await this.inTurn(() => this.update(path, response));
  }

  /** The kept copy of a page, or null. */
  async page(url: string): Promise<Response | null> {
    return (await (await this.pages()).match(this.url(pagePath(url)), ANY_VARIANT)) ?? null;
  }

  /** The page for everything that was not kept. */
  async offlinePage(): Promise<Response> {
    return (await this.page(this.url(OFFLINE_PAGE_PATH))) ?? Response.error();
  }

  /**
   * An asset never changes, so a kept one needs no request. `later` gets the work that the
   * answer does not wait for, here and in the methods below.
   */
  async asset(request: Request, later: Later): Promise<Response> {
    const cache = await this.browser.caches.open(ASSET_CACHE);
    const kept = await cache.match(request.url, ANY_VARIANT);
    if (kept) return kept;
    const response = await this.browser.fetch(request);
    if (response.status === 200) later(quietly(cache.put(request.url, response.clone())));
    return response;
  }

  /** A file can change, so the server comes first. A photo that was removed goes here too. */
  async file(request: Request, later: Later): Promise<Response> {
    let response: Response;
    try {
      response = await this.browser.fetch(request);
    } catch (error) {
      const cache = await this.browser.caches.open(FILE_CACHE);
      const kept = await cache.match(request.url, ANY_VARIANT);
      if (kept) return kept;
      // The page keeps one file of a photo, and the browser may want another one.
      const largest = await this.largestKept(cache, request.url);
      const instead = largest && (await cache.match(largest, ANY_VARIANT));
      if (instead) return instead;
      throw error;
    }
    if (isKeepableFile(response)) later(quietly(this.storeFile(request.url, response.clone())));
    else if (isGone(request.url, response)) later(quietly(this.forgetFile(request.url)));
    return response;
  }

  /**
   * A part of the map's tile file. A browser cache takes no partial answer, so each part is
   * kept as a whole answer under a name of its own.
   */
  async mapPart(request: Request, later: Later): Promise<Response> {
    const cache = await this.browser.caches.open(MAP_CACHE);
    const key = new URL(request.url);
    key.searchParams.set('part', request.headers.get('range') ?? '');
    // The map asks with `reload` when the parts that it has do not fit together.
    const kept = request.cache === 'reload' ? undefined : await cache.match(key.href, ANY_VARIANT);
    if (kept) {
      // Stored again with the current time, so that the parts in use stay.
      later(quietly(cache.put(key.href, this.stamped(kept.clone()))));
      return new Response(kept.body, { status: 206, headers: kept.headers });
    }
    const response = await this.browser.fetch(request);
    if (response.status === 206 && mayBeKept(response))
      later(quietly(this.storeMapPart(key, response.clone())));
    return response;
  }

  /** Stores a page, and then tidies up what the change left behind. */
  private async update(path: string, response: Response): Promise<void> {
    const before = await (await this.page(this.url(path)))?.text();
    const html = await this.store(path, response);
    await this.forgetPhotos(path, before, html);
    const current = new Set(assetsIn(html));
    const lacksAny = (assets: string[]) => assets.some((asset) => !current.has(asset));

    // Every page has the stylesheet and the reader script. Other names mean a new release.
    const offline = await this.page(this.url(OFFLINE_PAGE_PATH));
    const isNewRelease = !offline || lacksAny(assetsIn(await offline.text()));
    if (isNewRelease) await this.storeOfflinePage();

    const removed = await trim(await this.pages(), MAX_PAGES, this.url(OFFLINE_PAGE_PATH));
    if (isNewRelease || removed || lacksAny(assetsIn(before ?? '')))
      await this.removeUnusedAssets();
  }

  private async forgetPage(path: string): Promise<void> {
    const before = await (await this.page(this.url(path)))?.text();
    await (await this.pages()).delete(this.url(path));
    await this.forgetPhotos(path, before);
  }

  /**
   * Removes the files of the photos that a page shows no more, because a photo can be removed for
   * a good reason. Another page that still has the photo gets it again from the server. The page of
   * a photo has its id in the path, so its files go even if that page itself was not kept.
   */
  private async forgetPhotos(path: string, before = '', html = ''): Promise<void> {
    const shown = photosIn(html);
    const gone = photosIn(`${path}-${before}`).filter((photo) => !shown.includes(photo));
    if (!gone.length) return;
    await this.forgetFiles((url) => photosIn(url).some((photo) => gone.includes(photo)));
  }

  private async forgetFiles(isGone: (url: string) => boolean): Promise<void> {
    const files = await this.browser.caches.open(FILE_CACHE);
    for (const { url } of await files.keys()) if (isGone(url)) await files.delete(url, ANY_VARIANT);
  }

  private async storeOfflinePage(): Promise<void> {
    const response = await this.browser.fetch(this.url(OFFLINE_PAGE_PATH));
    if (!isKeepable(OFFLINE_PAGE_PATH, response))
      throw new Error(`${OFFLINE_PAGE_PATH} answered with HTTP ${response.status}`);
    await this.store(OFFLINE_PAGE_PATH, response);
  }

  /** Stores a page with the assets and files that it names. Returns its HTML. */
  private async store(path: string, response: Response): Promise<string> {
    const html = await response.text();
    const savedAt = this.browser.now().toISOString();
    const copy = html.replace('<html ', `<html ${SAVED_AT_ATTRIBUTE}="${savedAt}" `);
    const page = this.stamped(new Response(copy, { headers: response.headers }), savedAt);
    await (await this.pages()).put(this.url(path), page);

    for (const asset of assetsIn(html)) await quietly(this.keepAsset(asset));
    const files = await this.browser.caches.open(FILE_CACHE);
    for (const file of filesIn(html)) {
      const url = this.url(file);
      // One file of a photo is enough, if it is at least as large. The one that the browser loads
      // for the page can still be on its way. Then there are two, but nothing waits for it.
      const largest = await this.largestKept(files, url);
      const isThere = photoWidth(url)
        ? photoWidth(largest ?? '') >= photoWidth(url)
        : await files.match(url, ANY_VARIANT);
      if (!isThere) await quietly(this.fetchFile(url));
    }
    return html;
  }

  /** The address of the largest kept file of the photo that this file shows. */
  private async largestKept(files: Cache, url: string): Promise<string | undefined> {
    const [photo] = photosIn(url);
    const kept = photo ? (await files.keys()).filter((key) => key.url.includes(photo)) : [];
    return kept.sort((a, b) => photoWidth(b.url) - photoWidth(a.url))[0]?.url;
  }

  /**
   * Keeps an asset and, for a stylesheet, its fonts and pictures. A script is not followed: the
   * library of the map is large, so it is kept only when a page loads it.
   */
  private async keepAsset(path: string): Promise<void> {
    const cache = await this.browser.caches.open(ASSET_CACHE);
    const url = this.url(path);
    let response = await cache.match(url, ANY_VARIANT);
    if (!response) {
      response = await this.browser.fetch(url);
      if (response.status !== 200) return;
      await cache.put(url, response.clone());
    }
    if (!path.endsWith('.css')) return;
    for (const part of assetsIn(await response.text()))
      if (!part.endsWith('.css')) await quietly(this.keepAsset(part));
  }

  /** Removes the assets that no kept page needs any more, such as those of earlier releases. */
  private async removeUnusedAssets(): Promise<void> {
    const pages = await this.pages();
    const assets = await this.browser.caches.open(ASSET_CACHE);
    // Listed first, so that an asset that a page loads meanwhile is not in the list.
    const candidates = await assets.keys();
    const used = new Set<string>();
    for (const key of await pages.keys())
      for (const path of assetsIn((await (await pages.match(key, ANY_VARIANT))?.text()) ?? ''))
        used.add(path);
    // The set grows while the loop runs: stylesheets name fonts, and scripts name scripts.
    for (const path of used) {
      if (!/\.(?:css|js)$/.test(path)) continue;
      const text = await (await assets.match(this.url(path), ANY_VARIANT))?.text();
      for (const part of assetsIn(text ?? '')) used.add(part);
    }
    for (const key of candidates)
      if (!used.has(new URL(key.url).pathname)) await assets.delete(key);
  }

  private async fetchFile(url: string): Promise<void> {
    const response = await this.browser.fetch(url);
    if (isKeepableFile(response)) await this.storeFile(url, response);
  }

  private async storeFile(url: string, response: Response): Promise<void> {
    const cache = await this.browser.caches.open(FILE_CACHE);
    await cache.put(url, this.stamped(response));
    await trim(cache, MAX_FILES);
  }

  /** With a photo, all its sizes go, because each one can stand in for the others. */
  private forgetFile(url: string): Promise<void> {
    const [photo] = photosIn(url);
    return this.forgetFiles((kept) => (photo ? kept.includes(photo) : kept === url));
  }

  private async storeMapPart(key: URL, response: Response): Promise<void> {
    const cache = await this.browser.caches.open(MAP_CACHE);
    await cache.put(key.href, this.stamped(response));
    // New tiles come in a file with a new name, and nothing asks for the old one again.
    for (const other of await cache.keys())
      if (new URL(other.url).pathname !== key.pathname) await cache.delete(other);
    await trim(cache, MAX_MAP_PARTS);
  }

  /** The same content as a whole answer, with the time. */
  private stamped(response: Response, savedAt = this.browser.now().toISOString()): Response {
    const headers = new Headers(response.headers);
    if (headers.has('content-encoding')) {
      // The browser has unpacked the content already.
      headers.delete('content-encoding');
      headers.delete('content-length');
    }
    headers.set(SAVED_AT_HEADER, savedAt);
    return new Response(response.body, { headers });
  }

  private inTurn<T>(change: () => Promise<T>): Promise<T> {
    const result = this.lastChange.then(change);
    this.lastChange = result.catch(() => undefined);
    return result;
  }

  private pages(): Promise<Cache> {
    return this.browser.caches.open(PAGE_CACHE);
  }

  private url(path: string): string {
    return new URL(path, this.browser.origin).href;
  }
}

/** The server sends the same content to everyone, so its `Vary` header does not matter here. */
const ANY_VARIANT = { ignoreVary: true };

/**
 * If a cache holds more than its limit, removes the entries stored longest ago, but never
 * `except`. It makes some room, so that the next entries need no search. The order comes from
 * the stored time, because browsers differ in where they put an entry that is stored again.
 * Returns true if it removed anything.
 */
async function trim(cache: Cache, max: number, except?: string): Promise<boolean> {
  const keys = (await cache.keys()).filter((key) => key.url !== except);
  if (keys.length <= max) return false;
  const entries = await Promise.all(
    keys.map(async (key) => {
      const response = await cache.match(key, ANY_VARIANT);
      return { key, savedAt: response?.headers.get(SAVED_AT_HEADER) ?? '' };
    }),
  );
  entries.sort((a, b) => (a.savedAt < b.savedAt ? -1 : 1));
  const surplus = entries.slice(0, entries.length - Math.floor(max * 0.9));
  for (const { key } of surplus) await cache.delete(key);
  return true;
}

/** The reader still gets the answer if the browser has no room to keep it. */
export async function quietly(work: Promise<unknown>): Promise<void> {
  try {
    await work;
  } catch (error) {
    console.warn('A file could not be kept for reading offline.', error);
  }
}
