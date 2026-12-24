# Testing

Every feature ships with tests, and bug fixes start with a failing test. This document describes the test layers and the rules for each one.

## Layers

| Layer       | Where                                                               | Runs in                                  | Command     |
| ----------- | ------------------------------------------------------------------- | ---------------------------------------- | ----------- |
| Unit        | `packages/*/test` for core, render, editor, reader, map and offline | Node.js                                  | `pnpm test` |
| Integration | `packages/server/test`                                              | workerd, with local D1, R2 and Cache API | `pnpm test` |
| Content     | `apps/example/test`                                                 | Node.js                                  | `pnpm test` |
| End-to-end  | `apps/example/e2e`                                                  | Chromium against a seeded local stack    | `pnpm e2e`  |

All layers run without a Cloudflare account.

## Coverage thresholds

If a package drops below its threshold, `pnpm test:coverage` fails. The thresholds are in each package's `vitest.config.ts`.

| Package              | Lines | Branches |
| -------------------- | ----- | -------- |
| core                 | 95%   | 90%      |
| render               | 95%   | 90%      |
| editor               | 95%   | 90%      |
| map                  | 95%   | 90%      |
| offline              | 95%   | 90%      |
| server               | 90%   | 80%      |
| example (seed tools) | 90%   | 80%      |

Do not lower a threshold to make a change pass. If code cannot be reached by a test, delete it or explain why in a comment.

## What each layer covers

### core

- Every validation rule in the configuration and frontmatter, with one test per error message.
- The sanitizer against known attacks: script tags, event handlers, `javascript:` and `data:` links, iframes, SVG and forms. Add a case for every new attack you learn about.
- Wiki links: resolution, labels, red links, and code blocks that must stay untouched.
- `planRender` for each kind of change: new page, body edit, move, link change and title change. `planVocabularyRender` for each kind of change to the vocabulary.
- The line diff, the conversion between form fields and page sources, and the sign-in rules (tokens, display names, redirect paths).

### render

- Golden files in `packages/render/test/golden` pin the full HTML of a page and of the home page. Review every diff to them like code.
- Escaping of every value that comes from users.
- Determinism, and dates in the locality's time zone.
- The editor, sign-in, history and review templates: escaping, including a body that tries to close the text area.

### editor

- The draft store over a fake storage: save, load, damaged drafts, a full storage and the cleanup at sign-out. `main.ts` connects the drafts to the page. The end-to-end tests cover it.

### map

- The style is valid MapLibre, takes every color from the theme and names no other server.
- Each of the three scripts stays within its size budget, and they name each other by hash.
- The point of the picker stays inside the bounds of the map.
- `start.ts`, `map.ts`, `controls.ts`, `icons.ts` and `picker.ts` draw on the page, so the end-to-end tests cover them.

### offline

- Which requests the service worker handles, and which pages it keeps, over fake browser caches: replaced pages, pages that are gone, the limits, a new release and a full device.
- The size budget of the service worker. `worker.ts` connects the logic to the browser, so the end-to-end tests cover it.

### theme-default

- Every built-in theme builds and keeps the rules of `checkTheme`. The starter stylesheet in [Themes](themes.md) does too.
- Every class in `theme.css` is in a template or a browser script, and every class in another theme is in `theme.css`. A renamed class then fails a test, and no rule stops working in silence.

### server

Tests run inside workerd through `@cloudflare/vitest-plugin`. Before each test, `test/apply-migrations.ts` resets all storage and applies the migrations again, so tests never share data.

- The write path end to end: revision storage, publishing, review holds, refusals, and the exact list of rendered and purged targets.
- Changes to the vocabulary. For each kind of change, the stored pages must equal the pages of a full rebuild.
- The read path through the real Worker (`exports.default.fetch`): headers, ETags and 304 responses, HEAD requests, the edge cache and purging, redirects and 404 pages.
- The append-only rules in the schema.
- The Cloudflare purge client against a fake `fetch`.
- Sign-in through the development mailbox, expired and reused links, and refused cross-site requests.
- The rate limits: 429 above each limit, the next period with a fake clock, requests at the same moment, the daily secret, a limiter, R2 or D1 that fails, and no IP address in D1, in R2 or in the log. The search tests count with a stand-in for the binding that uses the fake clock, and one test uses the real binding.
- Roles and suspensions: who may change them, the audit log, forms that are out of date, open sessions, and the last active admin, also when two changes come at the same moment.
- The editor: preview, publish, review holds, conflicts, lost sessions that keep the author's text, history, restore, the review queue and the JSON API.

### example

- The Anytown configuration is valid, and its Wrangler configuration has the search limit of the engine and does not log requests.
- Every hand-written page is valid, and every wiki link in them names a page that exists.
- The generator and the seed plan are deterministic and produce valid pages.
- The tiles of Anytown are an archive that the PMTiles reader accepts.

### End-to-end

Playwright starts its own server on port 8788, with its own state in `.wrangler/e2e-state`, after a fresh reset and seed. It never touches the data that `pnpm dev` uses. To run the tests in two worktrees at the same time, give one of them another port with `E2E_PORT`. Most tests run on a desktop and a mobile viewport with JavaScript turned off, because every page must work without it. The tests of the scripts run in a third project with JavaScript turned on: the editor's browser drafts and suggestions, the reader script's search suggestions, the map and the picker in the editor. The suggestion, map and picker tests also fail on any Content Security Policy violation.

`offline.spec.ts` has a project of its own, the only one where the service worker runs. In the others it is blocked, because its requests do not reach the handlers that a test sets with `page.route`. The tests cut the connection with `context.setOffline(true)`.

`themes.spec.ts` opens one page of each layout in every built-in theme. It swaps the stylesheet in the browser, so one seeded site shows them all. It fails if a page is wider than the screen, or if axe finds an accessibility problem. When you add a page with a layout of its own, add it to `THEME_PAGES` in `theme-pages.ts`.

The tests share one database and run in parallel. A test that edits creates its own page with a unique slug, and signs in with a unique `next` path to find its own link in the development mailbox. They also share one client address, and with it the limit for searches. A test that searches many times sends its own `cf-connecting-ip` header, which only a local server believes.

### Theme sheets

Tests cannot tell if a theme looks good. `pnpm themes:sheet` writes one picture for each of the same pages to `apps/example/theme-sheets`, with the themes next to each other: light, dark and a phone. Look at them after a change to `theme.css` or to the markup of a page.

The command starts and seeds the same local stack as the end-to-end tests, so do not run both at the same time. After a change to a stylesheet only, you can use a site that already runs and skip the seed:

```sh
SITE_URL=http://localhost:8787 pnpm themes:sheet
```

No test compares pictures with saved ones. Fonts look different from machine to machine, and each wanted change would replace the pictures of every theme.

### Browser

The first run of the end-to-end tests or the theme sheets needs a browser: `pnpm --filter @local-gazetteer/example exec playwright install chromium`.

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request and every push to `main`. The `check` job runs the commands of `pnpm check:all` and `pnpm audit`, and the `e2e` job runs `pnpm e2e`. If the end-to-end tests fail, the run keeps the Playwright report as an artifact.

`.github/workflows/codeql.yml` scans the code with CodeQL, on the same events and once a week. Its results are in the Security tab of the repository.

The repository is public, so pull requests from forks run both workflows. Keep them safe for that:

- Use no secrets, and never run on `pull_request_target`.
- Give each workflow only the `permissions` it needs.
- Pin every action to a full commit SHA, with the version in a comment. Take the SHA from the action's own repository. For an annotated tag, that's the commit (`refs/tags/<version>^{}` in `git ls-remote`), not the tag object.

Both jobs of `ci.yml` cache the pnpm store, and `e2e` also caches the Playwright browsers. To test in another browser, add a project for it to `apps/example/playwright.config.ts`, and add the browser to `PLAYWRIGHT_BROWSERS` in `ci.yml`.

Dependabot proposes updates of actions and npm packages (`.github/dependabot.yml`). Packages that have to move together are in one group. Update Node (`.nvmrc`) by hand. Check the pnpm version in `packageManager` by hand too, because we haven't seen whether Dependabot updates it.
