/** Bindings and secrets the Worker expects. An instance declares them in its wrangler config. */
export interface Env {
  /** Source of truth: pages, revisions, users, links. */
  DB: D1Database;
  /**
   * Rendered HTML (under `html/`), the map's tiles (under `map/`), the secret of the rate
   * limits (under `rate-limit/`), the sizes of photos (under `media/`), their originals (under
   * `media-originals/`) and the addresses of search engines (under `search-engines/`).
   */
  CONTENT: R2Bucket;
  /** Makes the sizes of a photo (decision 0024). Without it, the site takes no photos. */
  IMAGES?: ImagesBinding;
  /** Workers Static Assets: hashed CSS and JavaScript built at deploy time. */
  ASSETS?: Fetcher;
  /**
   * Counts searches per client. Its limit and period must be those of `RATE_LIMITS.search` in
   * core. Without it, searches have no limit.
   */
  SEARCH_LIMITER?: RateLimit;
  /** Zone to purge from. Without it, purges reach only the local data center's cache. */
  CF_ZONE_ID?: string;
  /** API token with the Cache Purge permission for CF_ZONE_ID. Set with `wrangler secret put`. */
  CF_PURGE_TOKEN?: string;
  /**
   * "true" on a local development server only. With a local host name, it turns on the
   * development mailbox and lets a cookie say where the visitor is. Set it with
   * `wrangler dev --var LOCAL_DEV:true`, never in a deploy.
   */
  LOCAL_DEV?: string;
}
