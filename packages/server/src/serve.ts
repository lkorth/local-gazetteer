import type { HtmlStore, Routes, StoredHtml } from '@local-gazetteer/core';

/**
 * How long the edge keeps a page. Edits purge it at once, so this only bounds how stale
 * a page can get if every purge fails.
 */
export const EDGE_TTL_SECONDS = 24 * 60 * 60;

/** Browsers always revalidate, which is cheap: the edge answers 304 from its cache. */
export const BROWSER_CACHE_CONTROL = 'public, max-age=0, must-revalidate';

export interface ServeDeps {
  routes: Routes;
  html: HtmlStore;
  /** The site's configured origin. Every host name shares one cache entry per page. */
  cacheOrigin: string;
  /** The Cache API cache, or null where it is not available. */
  cache: Cache | null;
  waitUntil: (promise: Promise<unknown>) => void;
}

/**
 * The read path. Looks up the static page for a URL in the edge cache, then in storage.
 * Never touches the database. Returns null if no static page exists for the URL.
 */
export async function serveStatic(request: Request, deps: ServeDeps): Promise<Response | null> {
  const url = new URL(request.url);
  const target = deps.routes.targetFromPath(url.pathname);
  if (!target) return null;

  const cacheKey = cacheKeyFor(deps.cacheOrigin, deps.routes.targetPath(target));
  let stored: Response | undefined = deps.cache ? await deps.cache.match(cacheKey) : undefined;

  if (!stored) {
    const key = deps.routes.targetKey(target);
    const object = await deps.html.get(key);
    if (!object) return null;
    stored = toCacheableResponse(object);
    if (deps.cache)
      deps.waitUntil(keepAtEdge(deps.cache, cacheKey, stored.clone(), deps.html, key, object));
  }

  return toClientResponse(request, stored);
}

/**
 * Stores a page in the edge cache, unless storage has another one by now. A publish can store
 * a new page and purge the edge between the read and this write, and the old page would then
 * stay until its lifetime ends. The check comes after the write: if storage has not changed
 * by then, the purge of a later publish comes after this write too, and removes it. The reader
 * has the page already, so a failure is only logged.
 */
async function keepAtEdge(
  cache: Cache,
  cacheKey: Request,
  response: Response,
  html: HtmlStore,
  key: string,
  copy: StoredHtml,
): Promise<void> {
  try {
    await cache.put(cacheKey, response);
    const current = await html.isCurrent(key, copy).catch(() => false);
    // An old copy would stay for up to a day, so one failure is not the end.
    if (!current) await cache.delete(cacheKey).catch(() => cache.delete(cacheKey));
  } catch (error) {
    console.error(`keeping ${key} at the edge failed`, error);
  }
}

/**
 * The Cache API key for a page. The read path and `LocalCachePurger` both use it, so a
 * purge finds the entry whatever host name the reader used (localhost, a LAN address, www).
 */
export function cacheKeyFor(origin: string, path: string): Request {
  return new Request(`${origin}${path}`);
}

function toCacheableResponse(object: StoredHtml): Response {
  // The listing of a retired entry. `Routes.replacementPath` built the path.
  if (object.redirect !== undefined)
    return new Response(null, {
      status: 301,
      headers: {
        location: object.redirect,
        'cache-control': `public, max-age=${EDGE_TTL_SECONDS}`,
        'cache-tag': object.cacheTags.join(','),
      },
    });
  return new Response(object.html, {
    headers: {
      'content-type': object.contentType ?? 'text/html; charset=utf-8',
      etag: `"${object.etag}"`,
      'cache-control': `public, max-age=${EDGE_TTL_SECONDS}`,
      'cache-tag': object.cacheTags.join(','),
    },
  });
}

function toClientResponse(request: Request, stored: Response): Response {
  const headers = new Headers(stored.headers);
  headers.set('cache-control', BROWSER_CACHE_CONTROL);
  headers.delete('cache-tag');
  const location = headers.get('location');
  if (location !== null) {
    // Browsers must ask again, because an admin can put the entry back in use.
    headers.set('location', `${location}${new URL(request.url).search}`);
    return new Response(null, { status: stored.status, headers });
  }
  const etag = headers.get('etag');
  const notModified = etag !== null && matchesEtag(request.headers.get('if-none-match'), etag);
  if (notModified || request.method === 'HEAD') {
    // Release the stored body: workerd holds the stream open until it is read or cancelled.
    void stored.body?.cancel();
    return new Response(null, { status: notModified ? 304 : 200, headers });
  }
  return new Response(stored.body, { status: 200, headers });
}

export function matchesEtag(header: string | null, etag: string): boolean {
  if (!header) return false;
  return (
    header === '*' || header.split(',').some((value) => value.trim().replace(/^W\//, '') === etag)
  );
}
