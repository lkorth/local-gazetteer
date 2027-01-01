# AGENTS.md: Local Gazetteer engine

Instructions for making changes to this repository.

Read `docs/README.md` first. It lists the documentation and says which documents to read for which task.

## Keep core and content separate

- This repo is the open-source engine. It must never contain real locality names, places, people or instance config.
- Every local detail comes through `gazetteer.config.ts`, the vocabulary seed `gazetteer.seed.ts`, the theme `gazetteer.theme.ts`, content, or theme overrides in a separate instance repo.
- Demo content uses the fictional locality Anytown and lives only in `apps/example`. The only exception is the minimal Anytown fixture in `packages/core/src/testing/` that unit tests share.
- When an instance needs a feature, add a typed extension point (config hook, page type, render component). Never special-case one place.
- Vocabulary: the place an instance covers is a `locality`. Its parts are `areas`. Never use `town`, `city` or `neighborhood` in code, config keys or the schema. Display labels come from instance config (`labels`).
- `pnpm check:locality` enforces the vocabulary rule. No tool scans for real place names, so agents and reviewers must watch for them.

## Stack

- TypeScript (strict, `noUncheckedIndexedAccess`) everywhere, pnpm workspaces (run `corepack enable` once).
- Cloudflare Workers + Hono 5, D1, R2, the Cache API, the Images binding (for the sizes of photos).
- unified (remark, rehype) with `rehype-sanitize` for Markdown.
- Vitest. Server tests run in workerd through `@cloudflare/vitest-plugin`. Playwright runs the end-to-end tests.

## Package boundaries

- `packages/core`: pure domain logic. No Cloudflare APIs, no I/O, no `fetch`. ESLint enforces this. Storage goes through the interfaces in `src/storage.ts`. `src/testing/` holds the shared fixture config and in-memory fakes, for tests only.
- `packages/server`: the Worker. The only package that touches D1, R2, the Cache API, the Images binding, KV or `request.cf`.
- `packages/render`: HTML templates shared by static output and edit preview. Output is deterministic: no clocks, no randomness, dates formatted in the locality's time zone. Use the `html` tagged template. Use `raw()` only for HTML that came out of the core sanitizer. The one exception is `structuredDataScript`, which escapes its JSON.
- `packages/theme-default`: the built-in themes, their fonts and the theme check. `theme.css` is Survey, and every other theme is a small stylesheet on top of it. Colors come from custom properties, each with a light and a dark value. `checkTheme` enforces the rules, also for the theme of an instance. Decisions 0011 and 0012 have the design rules. If you add or rename a custom property, update `docs/themes.md`. After a change to `theme.css` or to the markup of a page, run `pnpm themes:sheet` and look at the pictures, because Anytown shows only one theme.
- `packages/reader`: the reader script, which every page loads. It adds features, such as search suggestions, to pages that work without it. It has a size budget, enforced by a test.
- `packages/editor`: the editor's browser script, a progressive enhancement of the form that `render` builds. The editor works without it. `src/visual` is the visual editor, a script of its own that opens by itself, unless someone chose Markdown. It writes into the text box, and only the blocks that someone changed. Each script has a size budget, enforced by a test. Decision 0037 has the rules, and how to update Milkdown.
- `packages/map`: the map on the home page and the small one on the page of a place, drawn with MapLibre GL. `start.ts` is the small script that the page loads, and `buildMapScripts` builds all three files. The style reads its colors from the theme and names no other server. Each file has a size budget, enforced by a test. Decision 0013 has the rules.
- `packages/offline`: the service worker, which keeps the pages that a reader opened. With a connection, pages always come from the server. It keeps any page without `no-store`, so a page that depends on the visitor must send that header. Its file name has no hash and must never change. Decision 0014 has the rules.
- `packages/passkeys`: the script that uses and adds passkeys, on the sign-in page, the account page and the page that offers one after a sign-in. The forms are hidden until it shows them, and everything else on these pages works without it. It has a size budget, enforced by a test. Decision 0019 has the rules.
- `apps/example`: the Anytown instance. It is the reference for how an instance repo looks.

## Conventions

- Revisions are append-only. Rollback is a new revision. Never delete content. D1 triggers refuse `DELETE` on `revisions` and changes to revision content. Photos are the one exception: the uploader or an admin can delete one for good, and only its row stays (decision 0024). A moderator can hide the text of an old version, which keeps it in the database (decision 0031). Code that reads `source` or `summary` from `revisions` has to handle a hidden version.
- All Markdown goes through `renderMarkdown` in `core`. Raw HTML in Markdown is dropped. Extend `SANITIZE_SCHEMA` only with tests that prove the new allowance is safe.
- Use CSS for interactions where it can do the job. JavaScript is a progressive enhancement: every page must work without it. Reading pages load one script, the hashed reader script from `packages/reader`, as a module. Nothing runs inline (JSON-LD is data, not a script), and the CSP allows scripts only from `/assets/`. A large feature, such as the map or passkeys, gets its own script on the pages that need it. Decision 0009 has the rules.
- Render-on-write: a publish renders exactly the targets that `planRender` returns, then purges their `path:` cache tags. When you add a page or listing that shows data from other pages, add it to `planRender` with a test.
- A stored page never goes back to an older state (decision 0016). A render reads the site version before it reads anything else, and `HtmlStore` refuses a page or a removal with a lower version than the stored one. Write and remove pages only through `HtmlStore`, and never delete one from R2 directly. A change queues the pages it makes stale in its own transaction, and that transaction fails if the site version changed since the pages were worked out (`withFreshPlan`). The site version is raised by triggers on `pages`, on `vocabulary`, on `photos`, on `questions`, on `question_answers`, on `hidden` in `revisions` and on the display name in `users`. If pages start to show data from another table, that table needs a trigger too.
- Cache busting: HTML has stable URLs and is purged by tag. Assets have content-hashed file names and never need purging. The exceptions are the service worker and `/favicon.ico`. Changing the theme means re-rendering every page (`rebuildAll`).
- Database migrations live in `packages/server/migrations`, numbered. Never edit one after merge.
- Every feature ships with tests. Bug fixes start with a failing test. Coverage thresholds are in each package's `vitest.config.ts`. Do not lower them to make a change pass.
- No personal data in URLs or logs.
- A change that stores new personal data, in the database, in R2 or in the browser, or sends it to another service, updates `docs/personal-data.md`.
- The local Anytown site is a sandbox. Its data in `apps/example/.wrangler` never needs a backup, and nobody has to keep it. If a change needs fresh data, run `pnpm reset` without asking. This rule is only for Anytown, never for a real instance.
- Everything must run locally with no Cloudflare account. Never add a step that needs remote resources to `dev`, `seed`, `test` or `e2e`.
- Dynamic pages (`/edit`, `/login`, `/logout`, `/account`, `/admin`, `/report`) never let a problem lose the author's text: show the form again, filled in.
- Avoid over specifying numbers and details where they are not relevant, can change at any time (file counts), or they repeat overly specific information in secondary locations or far away from the usage or implementation of that information.

## Text on the site

- Write what a person would say out loud, in plain English with contractions: "Your edit is waiting for review" instead of "Your edit waits for review".
- Give a link or button a short verb and name the thing it acts on, because screen readers list links without the text around them: "Keep this photo" instead of "Keep it". If a list repeats a button, its accessible name says which item it's for.
- Don't announce who a link is for ("For moderators: …").
- Say what happened and what to do next. Leave out how the site works, unless people need it to decide.
- Write errors as full sentences, with a capital letter and a period. Some templates match the words of an error to link it to its field, so change both together.
- Use the word the site already uses: people "upload" photos, "review" edits and have a "display name". A page has a "web address", because "address" means a street address.

## Commands

- `pnpm install`
- `pnpm dev`: run `apps/example` locally at http://localhost:8787. It shows your changes when you reload the page (add `--ip 0.0.0.0` to reach it from other devices, or `--port` for another port)
- `pnpm reset`: wipe local D1, R2 and cache, then seed the Anytown demo
- `pnpm test` / `pnpm test:coverage`
- `pnpm e2e`: Playwright against a separately seeded stack on port 8788 (state in `.wrangler/e2e-state`)
- `pnpm themes:sheet`: pictures of the main pages with all built-in themes next to each other, in `apps/example/theme-sheets`
- `pnpm typecheck`, `pnpm lint`, `pnpm format`, `pnpm check:locality`
- `pnpm check:all`: everything CI runs, except the end-to-end tests

## Working in parallel

Several agents can work at the same time, each in its own git worktree and on its own branch. One session coordinates: it agrees the work with the maintainer, assigns the shared resources and reviews the results.

The coordinator gives each agent a slot number, a branch name and, if the work needs them, the next free migration number and decision number. The slot sets the ports:

| Checkout           | `pnpm dev` | Inspector | `pnpm e2e` |
| ------------------ | ---------- | --------- | ---------- |
| Main checkout      | 8787       | 9229      | 8788       |
| Worktree, slot `n` | `88n0`     | `88n2`    | `88n1`     |

To set up a worktree, for example for slot 1:

```sh
git worktree add -b <branch> ../local-gazetteer-worktrees/<branch> main
cd ../local-gazetteer-worktrees/<branch>
pnpm install --frozen-lockfile
pnpm reset
pnpm dev --port 8810 --inspector-port 8812
```

- Keep worktrees outside the repository folder, because `pnpm lint` and `pnpm format` in the main checkout would also process them.
- Always pass `--inspector-port`. Without it, servers that start at the same moment pick the same inspector port, and one fails with "Address already in use".
- Each worktree has its own `node_modules` and its own data in `apps/example/.wrangler`, so `pnpm reset` in one doesn't affect the others. Untracked files from the main checkout are missing in a worktree.
- Work only in your own worktree, and stop only the servers that you started.
- Use only the migration and decision numbers you were assigned. Ask the coordinator if you need another one.

The commands that drive a browser, `pnpm e2e` and `pnpm themes:sheet`, slow down everything else on the machine, so agents hardly run them:

- An agent runs only the browser tests that it added or changed, by name, for example `E2E_PORT=8811 pnpm e2e search.spec.ts -g "<name>" --project no-js-desktop`. It does that once the work is otherwise finished, and again only to check a fix.
- An agent never runs the full suite, the `themes` and `usability` projects or the theme sheet. It reports which spec files its change could affect, and whether someone should look at the theme sheet. The coordinator makes those pictures.
- The coordinator runs the full suite once, when the maintainer wants to merge, on the version that will be merged. If tests fail, it runs only those spec files again after the fix.
- Unit tests and `pnpm check:all` are fine as often as they help.
- A change to docs, comments or a commit message needs only `pnpm format:check`.

Agents take turns with the heavy commands, which are `pnpm e2e`, `pnpm check:all`, tests over all packages, `pnpm install` and `pnpm reset`. Start them with `flock <file>`, on a lock file that the coordinator names. Don't keep a server running behind the lock.

An agent is done when its work is committed on its branch, and `pnpm check:all` and its new browser tests pass. It reports what it changed, what it left out, the spec files that its change could affect and any decision the maintainer should look at.

The coordinator then brings the branch up to date with `main`, resolves conflicts, reviews the change, gets a second review from another model and has the problems fixed. If another branch took the same migration number first, renumber the unmerged one. Run `pnpm check:all` again after that. The maintainer reviews every change before it's merged, and the full `pnpm e2e` runs between that review and the merge. After the merge, remove the worktree and its branch.

## Gotchas

- Vitest's Workers plugin does not isolate storage between tests here. `packages/server/test/apply-migrations.ts` calls `reset()` and re-applies migrations before each test. It then loads the test vocabulary and empties the audit log.
- Prettier runs with `embeddedLanguageFormatting: off`. Otherwise it reformats the HTML inside `html` templates and changes the rendered output. The render golden files catch this.
- rehype-stringify encodes `&` in text as `&#x26;`. Assert on that, not on `&amp;`.
- remark-rehype already prefixes generated ids with `user-content-`, so the sanitizer's `clobberPrefix` is empty. Changing either one breaks footnote links.
- Headings in a text get their ids from the words of the author. If you add an id to a page for readers, in a template or a script, add it to `RESERVED_SECTION_IDS` in core (decision 0039). No id of the engine starts with `section-`.
- Submit buttons in the editor are named `action`. In the browser that hides `form.action`, so scripts read `form.getAttribute('action')`.
- Browsers send `Origin: null` with form posts from a page with `Referrer-Policy: no-referrer`. The dynamic pages use `same-origin` for that reason.
- The seed script talks to local bindings through wrangler's `getPlatformProxy`. It never purges a running dev server's cache, so stop `pnpm dev` before `pnpm reset`.
