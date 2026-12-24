/** Bindings and secrets the Worker expects. An instance declares them in its wrangler config. */
export interface Env {
  /** Source of truth: pages, revisions, users, links. */
  DB: D1Database;
  /**
   * Rendered HTML (under `html/`), the map's tiles (under `map/`) and, later, media uploads
   * (under `media/`).
   */
  CONTENT: R2Bucket;
  /** Workers Static Assets: hashed CSS and JavaScript built at deploy time. */
  ASSETS?: Fetcher;
  /** Zone to purge from. Without it, purges reach only the local data center's cache. */
  CF_ZONE_ID?: string;
  /** API token with the Cache Purge permission for CF_ZONE_ID. Set with `wrangler secret put`. */
  CF_PURGE_TOKEN?: string;
  /**
   * "true" on a local development server only. With a local host name, it turns on the
   * development mailbox. Set it with `wrangler dev --var LOCAL_DEV:true`, never in a deploy.
   */
  LOCAL_DEV?: string;
}
