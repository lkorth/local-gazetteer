# Instances

An instance is one running gazetteer for one locality. It depends on the engine packages and adds only local things: configuration, content and theme overrides.

`apps/example` in this repository is the reference instance. Copy its shape to start a new instance.

## Layout of an instance repository

```
/
  gazetteer.config.ts     the instance configuration (see below)
  src/worker.ts           three lines: import the config, call createWorker, export it
  wrangler.jsonc          Cloudflare bindings and routes for this instance
  content/                optional seed and import content, as Markdown with frontmatter
  scripts/                build-assets, seed and reset, as in apps/example
  package.json            depends on @local-gazetteer/* at pinned versions
```

## The configuration

`gazetteer.config.ts` exports a `GazetteerConfig` through `defineConfig`. The type is in `packages/core/src/config.ts`. `createWorker` refuses to start with an invalid configuration and lists every problem.

| Key                            | What it sets                                                                       |
| ------------------------------ | ---------------------------------------------------------------------------------- |
| `site`                         | Name, canonical origin, language, IANA time zone, description, content license     |
| `locality`                     | The locality's name, its kind ("village," "county") and how it reads in a sentence |
| `map`                          | Center, zoom and bounds. Page locations outside the bounds are refused.            |
| `areas`                        | The areas inside the locality, with slugs and names. Can be empty.                 |
| `areaPath`                     | The first URL segment of area pages, for example `wards`. The default is `areas`.  |
| `formerAreaPaths`              | Earlier values of `areaPath`. They stay reserved and redirect to the current path. |
| `placeTypes`                   | The taxonomy for place pages, with singular and plural names                       |
| `eventCategories`              | Categories for events. No feature uses them.                                       |
| `geoGate.allowedRegions`       | ISO 3166-2 region codes. The configuration checks them, but no code uses them.     |
| `moderation.editsUntilTrusted` | Published edits before a new account is trusted                                    |
| `labels`                       | Display words for an area, so an instance can say "Wards" instead of "Areas"       |

Slugs in the taxonomies are permanent. Pages refer to them. Renaming the display name is safe. Changing a slug needs a content migration.

An area's slug is also the slug of its wiki page, which holds the area's text. When you add an area, `rebuildAll` creates its page with only a title. You can also write the page yourself first, with `type: area` and the area's name as the title.

The area's name in the configuration is also the title of its page, and editors cannot change that title. To rename an area, change `name` in the configuration and run `rebuildAll`. It publishes a new revision of the page with the new title. Keep the slug: the slug is permanent. If the instance has no areas, leave the list empty: the navigation and the home page then leave areas out.

To change `areaPath`, add the old value to `formerAreaPaths`, so that old links still work. Then run `rebuildAll`.

## Sign-in email

People sign in with a link sent by email, so a production instance needs a way to send email. Pass a mailer to `createWorker` in `src/worker.ts`:

```ts
import type { Mailer } from '@local-gazetteer/server';
import { createWorker } from '@local-gazetteer/server';
import config from '../gazetteer.config.js';

export default createWorker(config, {
  mailer: (env): Mailer => ({
    async send({ to, subject, text }) {
      // Call your email provider's API here, with a key from a Worker secret.
    },
  }),
});
```

Without a mailer, sign-in is off, and the sign-in page says so. A local development server started with `--var LOCAL_DEV:true` needs no mailer: it keeps each email in the development mailbox at `/login/dev-mailbox`.

## Adding features

The configuration keys above are the only way an instance changes the engine. When an instance needs something new, add a typed extension point to the engine with tests, then use it from the instance. Never add a special case for one locality.

## Keeping real names out of the engine

No tool scans the engine for real place names. Reviewers watch for them. Examples, fixtures and docs in the engine use the fictional locality Anytown.
