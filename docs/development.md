# Development

This guide explains how to run Local Gazetteer on your own machine. The whole stack runs locally. You do not need a Cloudflare account, a login or network access after `pnpm install`.

## Requirements

- Node.js (see `.nvmrc`). Node.js 25 and later don't include Corepack, so install it there with `npm install -g corepack`.
- pnpm through Corepack. Run `corepack enable` once per machine. The version is pinned in `package.json`.
- Wrangler installs the workerd binary for your development platform.

## First run

```sh
corepack enable
pnpm install
pnpm reset
pnpm dev
```

Open http://localhost:8787. To see your changes while the server runs, read [Working on the engine](#working-on-the-engine). To open the site from a phone or another computer on your network, run `pnpm dev --ip 0.0.0.0` and use this machine's address. Anyone on the network can then open it. [Reading offline](decisions/0014-reading-offline.md) works only at `localhost`, because browsers need HTTPS for it at any other address.

## What runs locally

`pnpm dev` runs `wrangler dev` in `apps/example`. Wrangler starts workerd, the open-source runtime that Cloudflare Workers use, and simulates every binding on disk:

| Binding        | Local copy                                                        |
| -------------- | ----------------------------------------------------------------- |
| D1 (`DB`)      | SQLite files in `apps/example/.wrangler/state/v3/d1`              |
| R2 (`CONTENT`) | Files in `apps/example/.wrangler/state/v3/r2`                     |
| Cache API      | `apps/example/.wrangler/state/v3/cache`                           |
| Rate limiter   | `apps/example/.wrangler/state/v3/ratelimit`                       |
| Static assets  | `apps/example/public`                                             |
| Email          | The development mailbox, stored in the local R2 under `dev-mail/` |

The local configuration never contacts Cloudflare. `wrangler.jsonc` turns telemetry off with `send_metrics: false`. The placeholder D1 database id is used only for local files.

## Signing in and editing

`pnpm dev` starts the server with `LOCAL_DEV=true`. The server then sends no email. It keeps each message in the development mailbox instead.

1. Open http://localhost:8787/login and enter an email address.
2. Open http://localhost:8787/login/dev-mailbox and click the sign-in link.
3. For a new address, choose a display name.

A new address creates an account with the `new` trust level, so its first edits wait for review. To edit at once or to review, sign in as one of the fictional seed editors:

| Address                     | Trust level |
| --------------------------- | ----------- |
| `dot@anytown.example`       | moderator   |
| `millrat@anytown.example`   | trusted     |
| `extension@anytown.example` | admin       |
| `newbie@anytown.example`    | new         |

`apps/example/scripts/content/users.ts` lists every seed editor. The Account link in the header of every page opens http://localhost:8787/account. For anyone who can review, that page links to http://localhost:8787/admin, which leads to the review queue, the protected pages, the tags, the vocabulary and the accounts, as far as the role allows.

The mailbox works only on a local host name, so it also works from a phone on your network with `pnpm dev --ip 0.0.0.0`. On this development server over plain HTTP, the session cookie is called `session`, because browsers refuse `Secure` cookies on HTTP from a network address.

### Limits by location

A local server treats everyone as inside the [limits by location](decisions/0028-limits-by-location.md). To see a page as someone from elsewhere, set a cookie in the console of the browser, with a country or a region:

```js
document.cookie = 'local-location=CA-ON; path=/';
```

`T1` stands for Tor. Anytown has no limits. The server of the end-to-end tests also has a version of Anytown with limits at `http://limited.localhost:<port>`. To run that server on the data of `pnpm dev`:

```sh
cd apps/example
pnpm exec wrangler dev e2e/worker.ts --var LOCAL_DEV:true
```

### Passkeys

[Passkeys](decisions/0019-passkeys.md) work at `http://localhost:8787`, because browsers allow them there without HTTPS. They can't work at a network address such as `http://192.168.1.20:8787`, so the pages leave them out there. If the server runs on another computer, forward its port to your own with SSH and open http://localhost:8787 there:

```sh
ssh -L 8787:localhost:8787 <user>@<server>
```

The port on your side can be another one. `localhost` is a host name of its own for the browser, so you have to sign in again there. A passkey for `localhost` works at every port of it, but after `pnpm reset` the site no longer knows it. Delete it in the settings of your browser or device.

The first sign-in of each account with a link offers a passkey, also for the seed editors, until you answer. `pnpm reset` brings the offer back.

To test without a real device, open the WebAuthn tab in the developer tools of Chrome and turn on the virtual authenticator.

### Rate limits

The [rate limits](decisions/0017-rate-limits.md) work locally too, except those for sign-in emails: an email that stays in the mailbox does not count. If you reach a limit, wait for the next full hour (for display names, the next day in UTC), or empty the counts:

```sh
cd apps/example
pnpm exec wrangler d1 execute DB --local --command "DELETE FROM rate_limits"
```

## Seed data

`pnpm reset` deletes `.wrangler/state` and then runs `pnpm seed`. It takes about a minute. The seed script does these things:

1. It builds the assets: it copies the theme stylesheet, its fonts and the icons, and bundles the reader, editor, visual editor, map and passkey scripts into `public/assets`, each with a content hash in its name. It also builds the service worker, and writes `manifest.json`. `favicon.ico` goes to `public/`, without a hash.
2. It applies the D1 migrations to the local database.
3. It builds a seed plan from the hand-written pages in `apps/example/content` and generated places.
4. It runs the bootstrap: it loads the vocabulary from `apps/example/gazetteer.seed.ts` and prints a sign-in link for the admin editor.
5. It submits every revision, oldest first, through `submitRevision` with rendering turned off. This is the same write path that production uses, so seeding also tests validation, moderation and link tracking. The photos come before the revisions. The questions and their answers in plain words come after them, followed by the edits that answer a question, and the reports.
6. It draws the streets of Anytown, from `apps/example/scripts/basemap`, and stores them in the local R2 as the tiles of the map.
7. It renders every page once with `rebuildAll`. One render at the end takes seconds. A render after each historical revision renders most pages many times and takes minutes.

The plan is deterministic, except that timestamps are relative to the current time, so recent changes always look recent. It contains:

- hand-written pages
- generated places across all neighborhoods and the place types that the generator knows
- a stub first revision for most pages, expanded later by a different editor
- small recent edits on about a quarter of the pages
- two edits by a new account, which wait in the review queue
- questions of every type and in every state, some with answers in plain words, listed in `apps/example/scripts/content/questions.ts`
- a person whom the admin added and who hasn't signed in yet, `juniper@anytown.example`
- a protected page, the writing guide, with an edit by a trusted account that waits for a moderator
- two hidden versions in the history of the statue of Cornelius Pratt
- reports from people with and without an account, one of them closed, listed in `apps/example/scripts/content/reports.ts`

To add a demo page, add a Markdown file to `apps/example/content`. The file name is the slug. `pnpm --filter @local-gazetteer/example test` makes sure that it is valid and that every wiki link names a page that exists.

If you run `pnpm seed` on a database that already has pages, it stops. Run `pnpm reset` instead. Stop `pnpm dev` before a reset, because the seed cannot purge the running server's cache.

## Working on the engine

The packages export their TypeScript source directly, so there is no build step between packages. Wrangler and Vitest compile on the fly.

- Change templates in `packages/render`. Then run `pnpm --filter @local-gazetteer/render test`. If the change is intended, update the golden files with `pnpm --filter @local-gazetteer/render exec vitest run -u` and review the diff.
- Change the Survey theme, which every theme starts from, in `packages/theme-default/src/theme.css`. The other themes are in `src/themes`. To see one of them, set `base` in `apps/example/gazetteer.theme.ts`. `pnpm themes:sheet` shows all themes next to each other ([Testing](testing.md#theme-sheets)).
- Add a migration as a new numbered file in `packages/server/migrations`. Never edit a merged migration.

### Seeing a change

Keep `pnpm dev` running, save the file, and reload the page in the browser. The browser doesn't reload by itself.

Pages are [stored when they're published](decisions/0016-render-order.md), so `pnpm dev` renders all of them again after each change that reloads the Worker or rebuilds the assets. That takes about 10 seconds with the demo content, and a page that you load meanwhile waits for it. It also renders them when it starts, which covers changes that you made or pulled while it was stopped. Your local edits and accounts stay.

| What you change                                   | What `pnpm dev` does                                 |
| ------------------------------------------------- | ---------------------------------------------------- |
| Templates, server code, `gazetteer.config.ts`     | Wrangler reloads the Worker                          |
| The theme, its files, a browser script or the map | Builds the assets again, then wrangler reloads       |
| A file in `apps/example/content`                  | Saves it as an edit of its page, by the seed's admin |

Only Anytown saves its content files like this, because the demo starts from them again with every `pnpm reset`. On a real site, the pages live in the database once they're loaded. A content file replaces the text of its page, also one that you edited in the browser. The older text stays in the history. The terminal says if a file isn't valid. Removing a file does nothing, and so does a change that you made while the server was stopped.

These changes still need `pnpm reset`: `gazetteer.seed.ts`, the seed's scripts and the drawn map. A new migration needs one too, or `pnpm exec wrangler d1 migrations apply DB --local` in `apps/example`. Restart `pnpm dev` after you add a `theme/` folder or change `scripts/dev.ts`.

All of this is in `apps/example/scripts/dev*.ts`. The Worker in `dev-worker.ts` wraps the site's own, and `wrangler deploy` never sees it, because `main` in `wrangler.jsonc` names `src/worker.ts`.

## Useful URLs on the local server

- http://localhost:8787/: home page
- http://localhost:8787/recent: recent changes
- http://localhost:8787/great-anytown-pumpkin-weigh-off: a page with a table
- http://localhost:8787/api/pages/senior-rock: the JSON API
- http://localhost:8787/api/health: health check
- http://localhost:8787/edit: add a page (sign in first)
- http://localhost:8787/edit/luckys-diner: the editor (sign in first)
- http://localhost:8787/edit/luckys-diner/history: a page's history
- http://localhost:8787/login/dev-mailbox: the development mailbox

## The scheduled job

In production, a job renders the pages that a publish could not render, once an hour. Wrangler never starts it on its own. Start it by hand:

```sh
curl http://localhost:8787/cdn-cgi/local/scheduled
```

It also goes on with an update of all pages that you started at `/admin/update-pages`. Right after the press, the site works on that for some seconds, which is enough for most of Anytown. In production, a second trigger runs every minute for the rest.

To see the job repair something, make a render fail. An invalid date breaks the home page and recent changes:

1. While `pnpm dev` runs, change one revision in `apps/example`:

   ```sh
   pnpm exec wrangler d1 execute DB --local --command "UPDATE revisions SET published_at = 'broken' WHERE id = (SELECT current_revision_id FROM pages WHERE slug = 'senior-rock')"
   ```

2. Sign in as `millrat@anytown.example` and publish an edit of another page. The answer says that some pages will update later.
3. Repair the date, and start the job:

   ```sh
   pnpm exec wrangler d1 execute DB --local --command "UPDATE revisions SET published_at = created_at WHERE published_at = 'broken'"
   curl http://localhost:8787/cdn-cgi/local/scheduled
   ```

The home page then shows the edit. The table `render_queue` lists the pages that wait.

The job never opens a link to another site on a local server. The two broken links at `/admin/links` come from `apps/example/scripts/content/links.ts`. To see more, add a link to a page and its answer to that file, then run `pnpm reset`.

## Inspecting local data

```sh
cd apps/example
pnpm exec wrangler d1 execute DB --local --command "SELECT slug, title FROM pages LIMIT 10"
pnpm exec wrangler d1 execute DB --local --command "SELECT page_slug, status FROM revisions WHERE status = 'pending'"
```
