import type { GazetteerConfig, PageType, SearchFilter } from '@local-gazetteer/core';
import {
  PAGE_TYPES,
  normalizeSearchQuery,
  routesFor,
  searchMatchExpression,
  splitSnippet,
} from '@local-gazetteer/core';
import { PAGE_TYPE_LABELS, renderSearch } from '@local-gazetteer/render';
import type { Hono } from 'hono';
import { D1PageRepository } from './d1-repository.js';
import { loadAssets } from './deps.js';
import type { AppEnv } from './session.js';

/** Results on one search page. */
export const SEARCH_LIMIT = 30;

/** Suggestions in the list below a search box. */
export const SUGGEST_LIMIT = 6;

/**
 * Fewest letters and digits in a query before suggestions search. Shorter queries match too
 * much of the index to help. The reader script waits for the same number.
 */
export const MIN_SUGGEST_CHARACTERS = 2;

/** Words of page text around the match in a suggestion. */
const SUGGEST_SNIPPET_WORDS = 10;

/** One suggestion, as `/search/suggest` sends it to the reader script. */
export interface Suggestion {
  title: string;
  path: string;
  /** The kind of page, and its area if it has one, for example "Place · Old Town". */
  kind: string;
  /** Words around the match. Each part is text, with true for a matched word. */
  excerpt: [string, boolean][];
}

/**
 * How long browsers and the edge keep a search page. Results can lag an edit by this long.
 * The edge copy also means that a repeated query costs no database read.
 */
const SEARCH_MAX_AGE_SECONDS = 60;

export function registerSearchRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  // The first read path that reaches D1 for readers. It never reads cookies, so every reader
  // gets the same page for the same query, and the edge can share it.
  app.get('/search', async (c) => {
    const url = new URL(c.req.url);
    const query = normalizeSearchQuery(url.searchParams.get('q'));
    const filter = readFilter(config, url.searchParams);

    // One cache entry per normalized query, whatever else the URL carries.
    const key = new URL('/search', config.site.origin);
    if (query) key.searchParams.set('q', query);
    if (filter.type) key.searchParams.set('type', filter.type);
    if (filter.area) key.searchParams.set('area', filter.area);
    const cache = typeof caches === 'undefined' ? null : caches.default;
    const cached = await cache?.match(key.toString());
    if (cached) return cached;

    const match = searchMatchExpression(query);
    const found = match
      ? await new D1PageRepository(c.env.DB).search(match, query, filter, SEARCH_LIMIT + 1)
      : [];
    const page = renderSearch(
      { config, assets: await loadAssets(c.env) },
      { query, filter, results: found.slice(0, SEARCH_LIMIT), more: found.length > SEARCH_LIMIT },
    );
    const response = c.html(page, 200, {
      'cache-control': `public, max-age=${SEARCH_MAX_AGE_SECONDS}`,
      'x-robots-tag': 'noindex',
    });
    if (cache) c.executionCtx.waitUntil(cache.put(key.toString(), response.clone()));
    return response;
  });

  // Suggestions while a reader types, for the reader script. JSON, cached like search pages.
  // They use the index that keeps words as written, so a word matches while it is half
  // typed. Case does not change the results, so the cache key is lower case: more prefixes
  // share one entry.
  app.get('/search/suggest', async (c) => {
    const query = normalizeSearchQuery(c.req.query('q')).toLowerCase();
    const key = new URL('/search/suggest', config.site.origin);
    key.searchParams.set('q', query);
    const cache = typeof caches === 'undefined' ? null : caches.default;
    const cached = await cache?.match(key.toString());
    if (cached) return cached;

    const characters = query.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
    const match = characters >= MIN_SUGGEST_CHARACTERS ? searchMatchExpression(query) : null;
    const found = match
      ? await new D1PageRepository(c.env.DB).search(match, query, {}, SUGGEST_LIMIT, {
          index: 'typing',
          snippetWords: SUGGEST_SNIPPET_WORDS,
        })
      : [];
    const routes = routesFor(config);
    const results: Suggestion[] = found.map(({ page, snippet }) => {
      const area = page.area ? config.areas.find((a) => a.slug === page.area)?.name : undefined;
      const parts = splitSnippet(snippet);
      return {
        title: page.title,
        path: routes.pagePath(page.slug),
        kind: area ? `${PAGE_TYPE_LABELS[page.type]} · ${area}` : PAGE_TYPE_LABELS[page.type],
        // Only an excerpt with a match helps. Otherwise the title matched, and it is enough.
        excerpt: parts.some((p) => p.marked) ? parts.map((p) => [p.text, p.marked]) : [],
      };
    });
    const response = c.json({ results }, 200, {
      'cache-control': `public, max-age=${SEARCH_MAX_AGE_SECONDS}`,
      'x-robots-tag': 'noindex',
    });
    if (cache) c.executionCtx.waitUntil(cache.put(key.toString(), response.clone()));
    return response;
  });
}

/** Filters from the query string. Unknown values are ignored, never passed to the database. */
function readFilter(config: GazetteerConfig, params: URLSearchParams): SearchFilter {
  const filter: SearchFilter = {};
  const type = params.get('type');
  if (type && (PAGE_TYPES as readonly string[]).includes(type)) filter.type = type as PageType;
  const area = params.get('area');
  if (area && config.areas.some((a) => a.slug === area)) filter.area = area;
  return filter;
}
