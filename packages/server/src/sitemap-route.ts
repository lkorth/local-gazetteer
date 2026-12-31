import type { GazetteerConfig } from '@local-gazetteer/core';
import { MAX_SITEMAP_URLS, SITEMAP_PATH, routesFor, sitemapEntries } from '@local-gazetteer/core';
import { renderSitemap } from '@local-gazetteer/render';
import type { Hono } from 'hono';
import { D1PageRepository } from './d1-repository.js';
import { edgeCache } from './edit-routes.js';
import { D1PhotoRepository } from './photo-repository.js';
import { D1QuestionRepository } from './question-repository.js';
import { BROWSER_CACHE_CONTROL, cacheKeyFor } from './serve.js';
import type { AppEnv } from './session.js';
import { D1VocabularyRepository } from './vocabulary-repository.js';

/** How long the edge keeps the sitemap. Nothing purges it, so this is how far it can lag. */
const SITEMAP_MAX_AGE_SECONDS = 60 * 60;

/**
 * `/sitemap.xml`, made from the database when someone asks, so that a publish renders nothing more
 * (decision 0029). The edge keeps it under a key that no page can have, because no slug has a dot.
 */
export function registerSitemapRoute(app: Hono<AppEnv>, config: GazetteerConfig): void {
  const key = cacheKeyFor(config.site.origin, SITEMAP_PATH);
  app.get(SITEMAP_PATH, async (c) => {
    const cache = edgeCache();
    let stored = await cache?.match(key);
    if (!stored) {
      // One more than fits, to know that there is more.
      const limit = MAX_SITEMAP_URLS + 1;
      const [vocabulary, content, photoIds, questions] = await Promise.all([
        new D1VocabularyRepository(c.env.DB).load(),
        new D1PageRepository(c.env.DB).sitemapContent(limit),
        new D1PhotoRepository(c.env.DB).publishedIds(limit),
        new D1QuestionRepository(c.env.DB).indexable(limit),
      ]);
      const entries = sitemapEntries(routesFor(config), vocabulary, {
        ...content,
        photoIds,
        questions,
      });
      if (entries.length > MAX_SITEMAP_URLS)
        console.warn(
          `the sitemap leaves out addresses, because the site has more than ${MAX_SITEMAP_URLS}`,
        );
      stored = new Response(renderSitemap(config, entries.slice(0, MAX_SITEMAP_URLS)), {
        headers: {
          'content-type': 'application/xml; charset=utf-8',
          'cache-control': `public, max-age=${SITEMAP_MAX_AGE_SECONDS}`,
        },
      });
      if (cache) c.executionCtx.waitUntil(cache.put(key, stored.clone()));
    }
    // Only the edge keeps it, so that it is never older than that.
    const headers = new Headers(stored.headers);
    headers.set('cache-control', BROWSER_CACHE_CONTROL);
    return new Response(stored.body, { headers });
  });
}
