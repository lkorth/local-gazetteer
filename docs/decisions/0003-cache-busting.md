# 0003: Purge HTML by cache tag, hash asset names

Status: Accepted, 2026-12-19

## Situation

Rendered pages are cached at Cloudflare's edge. After an edit, readers must see the new version within seconds. Readers must also never get a page that points at a stylesheet that no longer exists.

## Decision

- HTML pages have stable URLs. Each stored page carries the cache tags `html` and `path:<path>`. A publish purges the `path:` tags of exactly the pages it rendered. A full rebuild purges `html`.
- The edge keeps a page for at most 24 hours. If a purge fails, the page is stale for at most that long.
- Browsers always revalidate with the ETag. The edge answers `304 Not Modified` from its cache, so this is cheap.
- CSS and JavaScript have content hashes in their file names. They are cached forever and never purged. `assets/manifest.json` tells the renderer the current names.

## Options we did not take

- Short cache lifetimes with no purge: simple, but every reader waits on R2 more often, and edits still take minutes to appear.
- A version number per page in KV, added to the cache key: no purge API needed, but every request costs a KV read. If tag purges do not reach Cache API entries, this is the fallback.

## Consequences

- Production needs a Cloudflare API token with the Cache Purge permission (`CF_PURGE_TOKEN`).
- A failed purge does not fail the edit. It is logged.
