# Testing

Every feature ships with tests, and bug fixes start with a failing test. This document describes the test layers and the rules for each one.

## Layers

| Layer       | Where                                        | Runs in                                  | Command     |
| ----------- | -------------------------------------------- | ---------------------------------------- | ----------- |
| Unit        | `packages/core/test`, `packages/render/test` | Node.js                                  | `pnpm test` |
| Integration | `packages/server/test`                       | workerd, with local D1, R2 and Cache API | `pnpm test` |
| Content     | `apps/example/test`                          | Node.js                                  | `pnpm test` |
| End-to-end  | `apps/example/e2e`                           | Chromium against a seeded local stack    | `pnpm e2e`  |

All layers run without a Cloudflare account.

## Coverage thresholds

If a package drops below its threshold, `pnpm test:coverage` fails. The thresholds are in each package's `vitest.config.ts`.

| Package              | Lines | Branches |
| -------------------- | ----- | -------- |
| core                 | 95%   | 90%      |
| render               | 95%   | 90%      |
| server               | 90%   | 80%      |
| example (seed tools) | 90%   | 80%      |

Do not lower a threshold to make a change pass. If code cannot be reached by a test, delete it or explain why in a comment.

## What each layer covers

### core

- Every validation rule in the configuration and frontmatter, with one test per error message.
- The sanitizer against known attacks: script tags, event handlers, `javascript:` and `data:` links, iframes, SVG and forms. Add a case for every new attack you learn about.
- Wiki links: resolution, labels, red links, and code blocks that must stay untouched.
- `planRender` for each kind of change: new page, body edit, move, link change and title change.

### render

- Golden files in `packages/render/test/golden` pin the full HTML of a page and of the home page. Review every diff to them like code.
- Escaping of every value that comes from users.
- Determinism, and dates in the locality's time zone.

### server

Tests run inside workerd through `@cloudflare/vitest-plugin`. Before each test, `test/apply-migrations.ts` resets all storage and applies the migrations again, so tests never share data.

- The write path end to end: revision storage, publishing, review holds, refusals, and the exact list of rendered and purged targets.
- The read path through the real Worker (`exports.default.fetch`): headers, ETags and 304 responses, HEAD requests, the edge cache and purging, redirects and 404 pages.
- The append-only rules in the schema.
- The Cloudflare purge client against a fake `fetch`.

### example

- The Anytown configuration is valid.
- Every hand-written page is valid, and every wiki link in them names a page that exists.
- The generator and the seed plan are deterministic and produce valid pages.

### End-to-end

Playwright starts its own server on port 8788, with its own state in `.wrangler/e2e-state`, after a fresh reset and seed. It never touches the data that `pnpm dev` uses. The tests run on a desktop and a mobile viewport with JavaScript turned off, because reading pages must work without it.

The first run needs a browser: `pnpm --filter @local-gazetteer/example exec playwright install chromium`.
