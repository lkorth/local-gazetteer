# Local Gazetteer

Local Gazetteer is an open-source engine for local wikis. It suits a village, a township, a city, a county or a region. People browse it by place: areas such as neighborhoods or wards, place types, tags and what is new. It does not use a folder tree. Pages are fast and built for phones first.

This repository holds only the engine. Each running site is an instance and every real place, name, and setting lives in a separate instance repository. The demo instance here describes Anytown, a fictional village.

> Status: early development, please open an [issue](https://github.com/lkorth/local-gazetteer/issues) to discuss a request or idea.

## How it works

Pages that people read are static HTML files. After each edit, a Cloudflare Worker writes them again. The Worker serves them from Cloudflare's edge cache. Readers never touch the database, except when they search. The Worker does four jobs:

1. It serves static pages, first from the edge cache and then from R2 (object storage). It also serves search results from D1.
2. It serves the editor, sign-in by email link or passkey, page history and the review queue. The editor is a form that works without JavaScript.
3. It provides a JSON API that returns the source of a page and accepts edits.
4. It publishes revisions. It re-renders the changed page and the pages that depend on it, writes them to R2, and purges them from the cache by tag.

```
            read                                  write
 reader ──► Worker ──► edge cache ──► R2      revision ──► submitRevision ──► D1
                          ▲                                   │
                          └──── purge by tag ◄── render ◄─────┘
```

The full design is in [docs/architecture.md](docs/architecture.md).

## Quick start

The local stack runs in workerd, Cloudflare's open-source runtime, with local copies of D1, R2 and the cache. No Cloudflare account is required.

```sh
corepack enable          # once per machine: makes the pinned pnpm available
pnpm install
pnpm reset               # create local data and load the Anytown demo content
pnpm dev                 # serve it at http://localhost:8787
```

To reach the server from other devices on your network, run `pnpm dev --ip 0.0.0.0`.

The demo has a number of pages along with a revision history by several fictional editors. To edit, sign in at http://localhost:8787/login. The email goes to the development mailbox at http://localhost:8787/login/dev-mailbox. [Development](docs/development.md) lists the seed editors you can sign in as.

## Commands

| Command               | What it does                                                       |
| --------------------- | ------------------------------------------------------------------ |
| `pnpm dev`            | Run the Anytown demo locally at http://localhost:8787              |
| `pnpm reset`          | Delete all local data, then seed the demo content                  |
| `pnpm seed`           | Seed an empty local database                                       |
| `pnpm test`           | Run every unit and integration test                                |
| `pnpm test:coverage`  | Run the tests with coverage thresholds                             |
| `pnpm e2e`            | Run Playwright tests against a freshly seeded local stack          |
| `pnpm typecheck`      | Type-check every package                                           |
| `pnpm lint`           | Run ESLint                                                         |
| `pnpm check:locality` | Make sure that engine code uses "locality", never "town" or "city" |
| `pnpm check:all`      | Run everything CI runs, except the end-to-end tests                |

## Repository layout

```
packages/
  core/            Domain logic: config, content model, Markdown sanitizer, moderation,
                   render planning. No I/O and no Cloudflare APIs.
  render/          HTML templates. Deterministic output.
  server/          The Cloudflare Worker (Hono): serving, editing, sign-in, API, render-on-write,
                   D1 migrations.
  theme-default/   The built-in themes and the theme check.
  editor/          The editor's browser scripts: drafts and other additions to the form, and the visual editor.
  map/             The maps on the home page and on places: their scripts and style.
  reader/          The script that every page loads: search suggestions and other additions.
  offline/         The service worker that keeps the pages a reader opened.
  passkeys/        The browser script that signs in with a passkey and adds one.
apps/
  example/         The Anytown demo instance: config, content, seed tools, end-to-end tests.
docs/              Architecture, guides and decision records.
scripts/           Repository checks.
```

## Documentation

The [documentation index](docs/README.md) lists the design documents, decision records, and documentation. For more details about running the stack, start with [Development](docs/development.md).

## Contributing

Read [AGENTS.md](AGENTS.md) before changing code, it outlines conventions.

## License

The engine is released under the [MIT License](LICENSE). Each instance chooses a license for its own contributed content, shown in the page footer. CC BY-SA 4.0 is the recommendation. See [decision 0005](docs/decisions/0005-licensing.md).
