# Apps

This directory holds instances. An instance is a complete gazetteer site for one locality, built from the engine packages in `packages/`. Real instances live in their own repositories. The only instance here is `example`.

## The Anytown example

`apps/example` is a working demo gazetteer for the made-up village of Anytown. The site has the full reading experience like a real local wiki. Any resemblance to reality is purely coincidental.

## What it's used for

- Reference instance. It shows the configuration that a real instance repository copies. Details are available in [docs/instances.md](../docs/instances.md).
- Local development. `pnpm dev` serves it at http://localhost:8787. Contributors can browse real-looking pages while changing the engine.
- Demo data. The seed fills the local database with enough pages, history and links to exercise every listing, backlink and red link.
- End-to-end tests. Playwright runs against a separately seeded copy for tests.
- The home for local details. Anytown names, places and people are allowed here and nowhere else in the engine. The one exception is the minimal test fixture in `packages/core/src/testing/`.

In development everything runs locally on your machine.

## What is inside

| Path                  | Contents                                                             |
| --------------------- | -------------------------------------------------------------------- |
| `gazetteer.config.ts` | The instance configuration: locality, map, area path and labels      |
| `gazetteer.seed.ts`   | The starting vocabulary: the areas and changes to the place types    |
| `gazetteer.theme.ts`  | The look of the site: a built-in theme, or one of your own           |
| `content/`            | Hand-written pages in Markdown. `content/areas/` holds descriptions. |
| `scripts/content/`    | The generator for extra fictional places and their edit history      |
| `scripts/`            | `build-assets`, `seed` and `reset`                                   |
| `src/worker.ts`       | The Worker entry point: the engine plus this configuration           |
| `public/`             | Static files, the `_headers` rules and the built theme assets        |
| `test/`               | Unit tests for the configuration, the content and the generator      |
| `e2e/`                | Playwright tests for reading, editing, review and browser drafts     |
| `wrangler.jsonc`      | Bindings for D1, R2 and static assets                                |

## Demo content

The seed combines two sources:

1. The hand-written pages in `content/`. These carry the stories and the links between pages.
2. Generated places, such as shops, parks and churches, spread across the neighborhoods. A fixed random seed makes them the same on every run.

The seed gives every page an edit history over about 400 days. Each page starts as a short stub and grows through later edits by fictional editors. Two edits by a new account wait in the review queue. The writing guide is protected, and an edit of it by a trusted account waits for a moderator. Several pages have open questions, and others were answered, closed, hidden or withdrawn. One edit has answered a question, another one waits with its answer, and a question by the new account waits too. Some questions have answers in plain words, and one of those answers waits for review. The result is pages and published revisions.

Every revision goes through the real write path, `submitRevision`. The seed therefore also exercises validation, moderation and link tracking. It renders each page once at the end with `rebuildAll`.

## Commands

Run these from the repository root.

| Command      | What it does                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm dev`   | Build the assets and serve the site at http://localhost:8787, with the development mailbox for sign-in. It shows changes to code and content when you reload |
| `pnpm reset` | Wipe the local database, storage and cache, then seed the demo again                                                                                         |
| `pnpm e2e`   | Seed a separate copy and run the Playwright tests against it                                                                                                 |
| `pnpm test`  | Run the unit tests, including the content tests here                                                                                                         |

To reach the site from another device on your network, add `--ip 0.0.0.0` to `pnpm dev`. Stop `pnpm dev` before you run `pnpm reset`, because the seed cannot clear the cache of a running server.

## Rules for changes

- Keep everything fictional. Use no real localities, businesses or people.
- If you add a wiki link, also add the page it names. A test fails on any red link in the hand-written content.
- If you change the configuration, run `pnpm reset`. The stored pages still show the old configuration until you seed again.
- If you change the seed file, run `pnpm reset`. The bootstrap loads the seed only into an empty database.
- If you need a new feature for the demo, add it to the engine as a typed extension point with tests. Never special-case Anytown in the engine.
