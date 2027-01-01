import type { CachePurger } from '@local-gazetteer/core';
import { ALL_HTML_TAG } from '@local-gazetteer/core';
import { cacheKeyFor } from './serve.js';

/** Cloudflare accepts a limited number of tags per purge request. */
export const TAGS_PER_REQUEST = 30;

/**
 * Purges by cache tag across Cloudflare's whole network through the zone purge API.
 * See docs/architecture.md for why tags, and what happens when a purge fails.
 */
export class CloudflareApiPurger implements CachePurger {
  constructor(
    private readonly zoneId: string,
    private readonly apiToken: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async purgeTags(requested: readonly string[]): Promise<void> {
    // The tag on every page covers all the others, so send it alone.
    const tags = requested.includes(ALL_HTML_TAG) ? [ALL_HTML_TAG] : requested;
    for (let i = 0; i < tags.length; i += TAGS_PER_REQUEST) {
      const batch = tags.slice(i, i + TAGS_PER_REQUEST);
      const response = await this.fetcher(
        `https://api.cloudflare.com/client/v4/zones/${this.zoneId}/purge_cache`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${this.apiToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ tags: batch }),
        },
      );
      // Always read the body: an unread body holds the connection open in workerd.
      const text = await response.text();
      let success = response.ok;
      try {
        success &&= (JSON.parse(text) as { success?: boolean }).success !== false;
      } catch {
        // A body that is not JSON: trust the status code.
      }
      if (!success) {
        throw new Error(`Cache purge failed with HTTP ${response.status}: ${text.slice(0, 500)}`);
      }
    }
  }
}

/**
 * Deletes entries from this data center's Cache API. Works in local development, where
 * there is no zone, and as a first step before the global purge. The Cache API cannot
 * purge by tag, so it uses only the `path:` tags. Callers that purge everything
 * (`rebuildAll`) also pass the path tag of each page.
 */
export class LocalCachePurger implements CachePurger {
  constructor(
    private readonly cache: Cache,
    private readonly origin: string,
  ) {}

  async purgeTags(tags: readonly string[]): Promise<void> {
    const paths = tags.filter((t) => t.startsWith('path:')).map((t) => t.slice('path:'.length));
    await Promise.all(paths.map((path) => this.cache.delete(cacheKeyFor(this.origin, path))));
  }
}

export class CompositePurger implements CachePurger {
  constructor(private readonly purgers: readonly CachePurger[]) {}

  /** Runs every purger, even when one fails, then reports all failures together. */
  async purgeTags(tags: readonly string[]): Promise<void> {
    const results = await Promise.allSettled(this.purgers.map((p) => p.purgeTags(tags)));
    const errors = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'Several cache purges failed');
  }
}
