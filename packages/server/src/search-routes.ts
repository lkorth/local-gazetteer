import type { GazetteerConfig, PageType, SearchFilter } from '@local-gazetteer/core';
import {
  EMPTY_VOCABULARY,
  currentArea,
  entrySuggestions,
  PAGE_TYPES,
  RATE_LIMITS,
  isValidSlug,
  normalizeSearchQuery,
  routesFor,
  searchMatchExpression,
  sharedAddressParts,
  splitSnippet,
} from '@local-gazetteer/core';
import { renderSearch, resultKind } from '@local-gazetteer/render';
import type { Hono } from 'hono';
import { D1PageRepository } from './d1-repository.js';
import { loadAssets } from './deps.js';
import { maySearch } from './rate-limiter.js';
import type { AppEnv } from './session.js';
import { D1VocabularyRepository } from './vocabulary-repository.js';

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
  /** What the page is, as `resultKind` says it, for example "Place · Old Town". */
  kind: string;
  /** Words around the match, or the address if it matches. Each part is text, with true for a matched word. */
  excerpt: [string, boolean][];
}

/**
 * How long browsers and the edge keep a search page. Results can lag an edit by this long.
 * The edge copy also means that a repeated query costs no database read.
 */
const SEARCH_MAX_AGE_SECONDS = 60;

/** Cloudflare does not say when a client may search again, so this is the longest wait. */
const LIMITED_HEADERS = {
  'cache-control': 'no-store',
  'retry-after': String(RATE_LIMITS.search.periodSeconds),
};

export function registerSearchRoutes(app: Hono<AppEnv>, config: GazetteerConfig): void {
  const sharedAddress = sharedAddressParts(config);

  // The first read path that reaches D1 for readers. It never reads cookies, so every reader
  // gets the same page for the same query, and the edge can share it.
  app.get('/search', async (c) => {
    const url = new URL(c.req.url);
    const query = normalizeSearchQuery(url.searchParams.get('q'));
    const asked = readFilter(url.searchParams);

    // One cache entry per normalized query, whatever else the URL carries.
    const key = new URL('/search', config.site.origin);
    if (query) key.searchParams.set('q', query);
    if (asked.type) key.searchParams.set('type', asked.type);
    if (asked.area) key.searchParams.set('area', asked.area);
    const cache = typeof caches === 'undefined' ? null : caches.default;
    const cached = await cache?.match(key.toString());
    if (cached) return cached;

    // An answer from the cache costs nothing, so only the others count for the limit. The page
    // of a refused search reads nothing from the database either.
    if (!(await maySearch(c)))
      return c.html(
        renderSearch(
          { config, assets: await loadAssets(c.env) },
          { query, filter: asked, results: [], more: false, vocabulary: null },
        ),
        429,
        { ...LIMITED_HEADERS, 'x-robots-tag': 'noindex' },
      );

    // The vocabulary is read only on a cache miss. An area it does not know is ignored, and
    // a retired area leads to its replacement.
    const vocabulary = await new D1VocabularyRepository(c.env.DB).load();
    const { area, ...rest } = asked;
    const filter: SearchFilter = rest;
    const current = currentArea(vocabulary, area);
    if (current) filter.area = current.slug;
    const match = searchMatchExpression(query, sharedAddress);
    const found = match
      ? await new D1PageRepository(c.env.DB).search(match, query, filter, SEARCH_LIMIT + 1, {
          photos: true,
        })
      : [];
    const page = renderSearch(
      { config, assets: await loadAssets(c.env) },
      {
        query,
        filter,
        results: found.slice(0, SEARCH_LIMIT),
        more: found.length > SEARCH_LIMIT,
        vocabulary,
      },
    );
    const response = c.html(page, 200, {
      'cache-control': `public, max-age=${SEARCH_MAX_AGE_SECONDS}`,
      'x-robots-tag': 'noindex',
    });
    // An unknown area makes no cache entry of its own, so made-up values fill no cache.
    if (cache && filter.area === asked.area)
      c.executionCtx.waitUntil(cache.put(key.toString(), response.clone()));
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

    // The reader script closes its list on any answer that is not 200.
    if (!(await maySearch(c))) return c.json({ results: [] }, 429, LIMITED_HEADERS);

    const characters = query.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
    const match =
      characters >= MIN_SUGGEST_CHARACTERS
        ? searchMatchExpression(query, sharedAddress, { typing: true })
        : null;
    const found = match
      ? await new D1PageRepository(c.env.DB).search(match, query, {}, SUGGEST_LIMIT, {
          index: 'typing',
          snippetWords: SUGGEST_SNIPPET_WORDS,
        })
      : [];
    const routes = routesFor(config);
    const vocabulary = found.length
      ? await new D1VocabularyRepository(c.env.DB).load()
      : EMPTY_VOCABULARY;
    const results: Suggestion[] = found.map(({ page, snippet, address }) => {
      const area = currentArea(vocabulary, page.area)?.name;
      // One line has room for one of them. The address is short, and the text may not name it.
      const parts = splitSnippet(address ?? snippet);
      return {
        title: page.title,
        path: routes.pagePath(page.slug),
        kind: resultKind(config, page, area),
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

  // The vocabulary entries in use, for the suggestions of the editor script. The
  // browser gets the whole list once and searches it while the author types. Everything in
  // it is public, so all visitors share one copy.
  app.get('/search/entries', async (c) => {
    const key = new URL('/search/entries', config.site.origin).toString();
    const cache = typeof caches === 'undefined' ? null : caches.default;
    const cached = await cache?.match(key);
    if (cached) return cached;
    const [vocabulary, tagPages] = await Promise.all([
      new D1VocabularyRepository(c.env.DB).load(),
      new D1PageRepository(c.env.DB).tagPageCounts(),
    ]);
    const response = c.json({ entries: entrySuggestions(vocabulary, tagPages) }, 200, {
      'cache-control': `public, max-age=${SEARCH_MAX_AGE_SECONDS}`,
      'x-robots-tag': 'noindex',
    });
    if (cache) c.executionCtx.waitUntil(cache.put(key, response.clone()));
    return response;
  });
}

/**
 * Filters from the query string. A value of the wrong form is ignored, never passed to the
 * database. The route then drops an area that the vocabulary does not know.
 */
function readFilter(params: URLSearchParams): SearchFilter {
  const filter: SearchFilter = {};
  const type = params.get('type');
  // Readers can't choose description pages anymore. A link that still does shows every kind.
  if (type && type !== 'description' && (PAGE_TYPES as readonly string[]).includes(type))
    filter.type = type as PageType;
  const area = params.get('area');
  if (area && isValidSlug(area)) filter.area = area;
  return filter;
}
