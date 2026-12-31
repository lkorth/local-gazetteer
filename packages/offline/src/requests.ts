/** Decides what the service worker does with a request. Pure, so tests run it in Node.js. */

/**
 * - `page`: the reader opens a page.
 * - `asset`: a file with a content hash in its name. It never changes.
 * - `file`: a picture, or the places on the map. It can change under the same name.
 * - `map-part`: a range of the map's tile file. It never changes (decision 0013).
 */
export type RequestKind = 'page' | 'asset' | 'file' | 'map-part';

const HASHED_ASSET = /^\/assets\/[\w.-]+-[0-9a-f]{8}\.\w+$/;
const MAP_PLACES_PATH = '/map/places.geojson';

/** The kind of a request, or null for one that the service worker leaves to the browser. */
export function requestKind(
  request: Pick<Request, 'method' | 'url' | 'mode' | 'destination' | 'headers'>,
  origin: string,
): RequestKind | null {
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== origin) return null;
  if (request.mode === 'navigate') return 'page';
  if (HASHED_ASSET.test(url.pathname)) return 'asset';
  if (/^\/map\/[^/]+\.pmtiles$/.test(url.pathname) && request.headers.has('range'))
    return 'map-part';
  if (url.pathname === MAP_PLACES_PATH || request.destination === 'image') return 'file';
  return null;
}

/** The list of questions with a filter, or a later page of it. */
const PART_OF_THE_QUESTIONS = /[?&](?:type|area|about|show|page)=[^&]/;

/**
 * The path that a page is kept under. The server ignores a query and a slash at the end too. The
 * exception is the list of questions, where a query leads to another list. No browser keeps that
 * one, and it must not count as the whole list.
 */
export function pagePath(url: string): string {
  const { pathname, search } = new URL(url);
  if (pathname === '/questions' && PART_OF_THE_QUESTIONS.test(search)) return pathname + search;
  // A loop, because the pattern `/\/+$/` is slow on a long run of slashes inside the path.
  let end = pathname.length;
  while (end > 1 && pathname[end - 1] === '/') end--;
  return pathname.slice(0, end);
}

/**
 * True for a page that is the same for every reader. The server marks the others, such as the
 * editor and the account page, with `no-store`. Search results are left out, because every
 * query is a page of its own and they would push out the pages that a reader wants.
 */
export function isKeepable(path: string, response: Response): boolean {
  return (
    response.status === 200 &&
    !response.redirected &&
    path !== '/search' &&
    mayBeKept(response) &&
    /^text\/html\b/i.test(response.headers.get('content-type') ?? '')
  );
}

/**
 * True for a picture or map data that can be kept. An editor can write a picture with any
 * address on this site, such as `/account`, so the answer has to prove what it is.
 */
export function isKeepableFile(response: Response): boolean {
  return (
    response.status === 200 &&
    !response.redirected &&
    mayBeKept(response) &&
    /^(?:image\/|application\/geo\+json\b)/i.test(response.headers.get('content-type') ?? '')
  );
}

/**
 * The server marks what depends on the visitor with `no-store`. An answer with `private` can be
 * kept: a site with a limit on reading sends it to keep other caches out (decision 0028).
 */
export function mayBeKept(response: Response): boolean {
  return !/\bno-store\b/i.test(response.headers.get('cache-control') ?? '');
}

/**
 * True if the server says that no page lives at this address any more. A redirect that only
 * drops a slash at the end leads to the same page.
 */
export function isGone(url: string, response: Response): boolean {
  if (response.type === 'opaqueredirect') return new URL(url).pathname === pagePath(url);
  return response.status === 404 || response.status === 410;
}

/** The paths of the hashed assets that a page, a stylesheet or a script names. */
export function assetsIn(text: string): string[] {
  return [...new Set(text.match(/\/assets\/[\w.-]+-[0-9a-f]{8}\.\w+/g) ?? [])];
}

/**
 * The pictures of a page and the places on its map: files that have no hash in their name. A photo
 * has several files, and one is enough. That's a WebP file, because nearly every browser shows those
 * and not the JPEG file.
 */
export function filesIn(page: string): string[] {
  // Text and attributes can hold a `>`, but never a `<`.
  const html = page.replace(
    /<picture><source\b[^>]*? srcset="([^"]*)"[^<]*<img\b[^<]*<\/picture>/g,
    (_, srcSet: string) => `<img src="${middleSize(srcSet)}">`,
  );
  // Text can hold `src="..."` too. The `alt` of a picture can hold `<img`, but it comes after
  // `src`. The search stops there, because otherwise many of them make it slow.
  const attributes = html.matchAll(
    /<(?:img|section)\b[^<>]*? (?:src|data-places)="(\/[^"/][^"]*)"/g,
  );
  const paths = [...attributes].map(([, path = '']) => path.replace(/&(?:amp|#38|#x26);/g, '&'));
  return [...new Set(paths)].filter((path) => !path.startsWith('/assets/'));
}

/** Large enough for a phone, and for a text on any screen. */
const KEPT_WIDTH = 800;

/** The first file of a `srcset` that is wide enough, or the last one. */
function middleSize(srcSet: string): string {
  const files = srcSet.match(/\/\S+/g) ?? [];
  return files.find((file) => photoWidth(file) >= KEPT_WIDTH) ?? files.at(-1) ?? '';
}

/** The width in the address of a file of a photo, or 0 for any other file. */
export function photoWidth(url: string): number {
  return Number(/\/media\/[0-9a-f]{32}-(\d+)\.\w+$/.exec(url)?.[1] ?? 0);
}

/** The start of the address of each photo that has a file in this text, without the width. */
export function photosIn(text: string): string[] {
  return text.match(/\/media\/[0-9a-f]{32}-/g) ?? [];
}
