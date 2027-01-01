# Instances

An instance is one running gazetteer for one locality. It depends on the engine packages and adds only local things: configuration, content and theme overrides.

`apps/example` in this repository is the reference instance. Copy its shape to start a new instance.

## Layout of an instance repository

```
/
  gazetteer.config.ts     the instance configuration (see below)
  gazetteer.seed.ts       the starting vocabulary (see below)
  theme/                  optional stylesheet and icons of the instance, see themes.md
  src/worker.ts           three lines: import the config, call createWorker, export it
  wrangler.jsonc          Cloudflare bindings (also for photos), routes, the search limit and the cron triggers
  content/                optional seed and import content, as Markdown with frontmatter, and a list of questions
  scripts/                build-assets, seed, reset and dev, as in apps/example
  test/                   a test of the configuration and the content (see below)
  public/_headers         headers of the assets and the service worker, as in apps/example
  package.json            depends on @local-gazetteer/* at pinned versions
```

## The configuration

`gazetteer.config.ts` exports a `GazetteerConfig` through `defineConfig`. The type is in `packages/core/src/config.ts`. `createWorker` refuses to start with an invalid configuration and lists every problem.

| Key                            | What it sets                                                                                                                                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `site`                         | Name, canonical origin, language, IANA time zone, description, content license                                                                                                                    |
| `site.writingGuide`            | The page that explains how to write for the site. Optional. See [The writing guide](#the-writing-guide).                                                                                          |
| `site.privacyPage`             | The page that says what the site stores about people. Optional. See [The privacy page](#the-privacy-page).                                                                                        |
| `site.footerText`              | The sentence in the footer that says who writes the site. Optional. See [The sentence in the footer](#the-sentence-in-the-footer).                                                                |
| `site.contactEmail`            | An email address for readers. The form for a report shows it. Optional.                                                                                                                           |
| `locality`                     | The locality's name, its kind ("village," "county") and how it reads in a sentence                                                                                                                |
| `map`                          | Center, zoom and bounds. Page locations outside the bounds are refused.                                                                                                                           |
| `map.basemap`                  | The file with the streets and the water, and its credit. Optional. See [The map](#the-map).                                                                                                       |
| `address`                      | What every address on the site shares: `locality`, `region`, `postalCode` and `country`. Optional. The locality defaults to `locality.name`. Leave out the postal code if there is more than one. |
| `areaPath`                     | The first URL segment of area pages, for example `wards`. The default is `areas`.                                                                                                                 |
| `formerAreaPaths`              | Earlier values of `areaPath`. They stay reserved and redirect to the current path.                                                                                                                |
| `geoGate`                      | Limits by location for reading and for editing, and the search engines that may index the site. Optional. See [Limits by location](#limits-by-location).                                          |
| `checkExternalLinks`           | `false` turns off the checks of links to other sites. Optional. The default is `true`. See [Links to other sites](#links-to-other-sites).                                                         |
| `moderation.editsUntilTrusted` | Published edits before a new account is trusted                                                                                                                                                   |
| `moderation.reports`           | Who can report a problem: `everyone`, `accounts` or `off`. Optional. The default is `everyone`. See [Reports from readers](#reports-from-readers).                                                |
| `labels`                       | Display words for an area, so an instance can say "Wards" instead of "Areas". Also the labels of the locality and the postal code in the editor.                                                  |
| `labels.areasMenu`             | The link to the areas in the site menu, for example "Areas". Set it if `labels.areas` is too long for a menu on one line of a phone. Optional. The default is `labels.areas`.                     |

The passkeys of your editors belong to the host name of `site.origin`, and they stop working if you change it. See [Deploying](deploying.md#after-a-deploy).

To change `areaPath`, add the old value to `formerAreaPaths`, so that old links still work. Then run a [full rebuild](deploying.md#full-rebuild). A change to `address` or `labels` needs one too.

## The writing guide

If a page of the site explains how to write for it, for example what belongs there and how to name sources, name the page in the configuration:

```ts
site: {
  // name, origin and the rest
  writingGuide: { slug: 'writing-for-the-gazetteer', label: 'Writing for the Gazetteer' },
},
```

The editor then links to the page above the text field, in a new tab, so authors keep what they have typed. The footer of every page links to it next to "Add a page". `label` is the text of the links, and the default is "Writing guide". A new title of the page doesn't change it.

The guide is an ordinary page, so residents can edit it. To have a moderator read every change first, protect the guide: open its history as a moderator or an admin and choose "Protection". That works for any page.

Write the guide before you add the setting, because until the page exists, the links lead to the "not found" page. `apps/example/content/writing-for-the-gazetteer.md` is an example.

Every stored page has the footer, so deploy the change and then run a [full rebuild](deploying.md#full-rebuild).

A script that imports content with `submitRevision` follows the same rules as the editor, because it names an author for each edit. On a protected page, an edit in the name of a trusted account waits for review, and the result has the status `pending`. To publish there, the script names a moderator, an admin or the `system` account with its trust level `admin`.

## The privacy page

If you take sign-ins, people should be able to read what you store about them. Write a page about it and name it in the configuration:

```ts
site: {
  // name, origin and the rest
  privacyPage: { slug: 'privacy', label: 'Privacy Policy' },
},
```

The footer of every page then links to it, and so do the sign-in form, the form for a new account and the email to someone whom an admin added. `label` is the text of the links, and the default is "Privacy Policy".

The engine has no text for this page, because it depends on your mail provider, your backups and the law where you are. `apps/example/content/privacy.md` is the page of the made-up Anytown, so don't copy it without checking each sentence. [Personal data](personal-data.md) lists what the engine stores, for how long, and who can see it.

1. Publish the page. Until it exists, the links lead to the "not found" page, the scheduled job logs a warning, and "Update all pages" at `/admin/update-pages` shows a notice.
2. Protect it, so that a moderator or an admin approves every change: open its history and choose "Protection".
3. Add the setting, deploy, and run a [full rebuild](deploying.md#full-rebuild), because every stored page has the footer.

Everyone can read this page, also from outside a [limit on reading](#limits-by-location) ([decision 0038](decisions/0038-privacy-page.md)). Everything else stays closed to them, so write nothing that they need another page for. Put no photo on it, and no main photo either: they'd see a broken picture, but also its description, its caption and who made it. A link on it shows them whether its target exists. It shows no questions and no list of pages that link to it. If you add `geoGate.read` to a site that is open so far, do the full rebuild for the privacy page first.

## The sentence in the footer

The footer says "{site.name} is written by people who live in {locality.label}." If that isn't true for your site, write your own sentence:

```ts
site: {
  // name, origin and the rest
  footerText: 'Volunteers from the historical society write this site.',
},
```

It's one line of plain text, so Markdown and HTML show as typed. With `footerText: false`, the footer has no such sentence. The sentence is in every stored page, so run a [full rebuild](deploying.md#full-rebuild) after you change it.

Without `site.description`, the description of the home page for search engines also says that people who live there write the site. Set that key too.

## Reports from readers

Readers can report a page, a photo, a question or an old version to the moderators ([decision 0041](decisions/0041-reports-from-readers.md)). The reports are in the review queue, for moderators and admins. The engine sends no email about them, so someone has to look there.

`moderation.reports` says who can send one:

- `everyone`: everyone who can read the site, also without an account. This is the default.
- `accounts`: only people who are signed in. Everyone else gets to the sign-in page first.
- `off`: nobody. The links and the form are gone. Reports that are still open stay in the queue.

Someone without an account gets no answer. Set `site.contactEmail` if people can write to you. The form shows the address, and so does the message for someone who reached a limit. Everyone can read it there, also programs that collect addresses.

If you turn reports off or on again, run a [full rebuild](deploying.md#full-rebuild), because the link is in the stored pages.

## Limits by location

A site is open to everyone, and we recommend leaving it that way. `geoGate` can limit reading, editing or both:

```ts
geoGate: {
  read: { countries: ['US'], label: 'the United States' },
  edit: { regions: ['US-XX', 'US-YY'], label: 'Anytown and the two states around it' },
  searchEngines: ['google', 'bing', 'duckduckgo'],
},
```

Leave out what you don't need. Each key works without the others.

- `read` limits who can read without an account. Someone who is signed in reads from anywhere. Everyone can read the [privacy page](#the-privacy-page).
- `edit` limits who can send edits, photos, questions and answers, change their name or make an account. Moderators, admins and trusted editors can do it from anywhere. With `trustedFromAnywhere: false`, trusted editors can't. Everyone with an account can always sign in, use a preview, delete their own photos and withdraw their own questions, answers and photo corrections.
- `countries` has ISO 3166-1 codes, and `regions` has ISO 3166-2 codes with the country, as in `US-XX`. With a region, the rest of its country is outside. Some places that belong to a country have a code of their own, such as `PR`, so add it to `countries`. For the United Kingdom, the code is `GB`, and its regions are `GB-ENG`, `GB-SCT`, `GB-WLS` and `GB-NIR`.
- `label` says what these places are together, as it reads in "only from …". The default is "the area around" and the name of the locality.

Without `edit`, anyone can make an account from anywhere and then read the site. If only `read` is set, it is thus more of a hurdle than a limit.

With `edit`, an admin can still give someone outside an account: "Add an account" at `/admin/accounts` takes an email address, and the person then signs in from anywhere ([decision 0030](decisions/0030-accounts-that-an-admin-adds.md)). As a trusted editor they can edit from anywhere too, unless `trustedFromAnywhere` is `false`.

### What a limit can't do

- It doesn't keep anyone out who wants in. A VPN is enough.
- It keeps out people who belong. The location comes from the address of the connection, which is often wrong for phones, and for people at work. The country is mostly right, and the region less so. For a region, add the ones next to it.
- It keeps out travelers without an account, former residents, and people who think about moving to the place, unless an admin adds them.
- With `read`, chat services that fetch a link from their own servers show no preview, and the Internet Archive keeps no copies.
- It is no legal advice. If a law is the reason for a limit, ask a lawyer whether this is enough.

### Search engines

`searchEngines` names the engines that may read and index the site: `google`, `bing`, `duckduckgo` and `apple`. With `read`, their crawlers can also read from outside, if they come from an address that the engine publishes. The scheduled job fetches these addresses, so the site needs its [cron trigger](#the-scheduled-job).

All other crawlers are asked to stay away, in `/robots.txt` and with a header, also the ones that come from inside the limit. That includes services that show previews of links and follow `robots.txt`. An empty list asks everyone to stay away. The engine makes `/robots.txt` then, so delete `public/robots.txt`, which would hide it. If it names an engine, it also says where the [sitemap](#the-sitemap) is.

- DuckDuckGo gets most of its results from Bing, so name both.
- An engine that you leave out can still show the address of a page, without its text, if another site links to it.
- If you set `read` without `searchEngines`, crawlers are treated like other visitors. [Google crawls mostly from the United States](https://developers.google.com/search/docs/specialty/international/locale-adaptive-pages), so a site that is open there stays in Google, and a site that is only open elsewhere mostly disappears from it.
- Google's advice is to treat its crawler like other visitors from the same country. With `read` and `google`, the crawler sees pages that people in its place don't. Google's [rule about cloaking](https://developers.google.com/search/docs/essentials/spam-policies) is about sites that want to deceive, but nobody can promise that Google sees it your way. If your limit includes the whole United States, the crawler rarely needs the exception.
- Search results show parts of your pages to everyone.

## The sitemap

The engine lists the pages that search engines may index at `/sitemap.xml` ([decision 0029](decisions/0029-sitemap.md)). If your site has a `public/robots.txt` of its own, add this line to it, with your origin:

```
Sitemap: https://anytown.example/sitemap.xml
```

## The theme

`gazetteer.theme.ts` exports the look of the site through `defineTheme`. The asset build reads this file, so the Worker never needs it. [Themes](themes.md) explains the keys:

- `base`: one of the built-in themes.
- `stylesheet`: a stylesheet of the instance, on top of the theme.
- `logo`: a picture in the header, with `file`, `darkFile` for dark mode, and `replacesName` for a logo that has the name in letters.

## The map

The home page has a map with every page that has a location. History pages, events that happen once, places that have closed or are gone, and event series that have ended show only after the reader checks "History" below the map. An editor marks such a place or event series with a checkbox, which is `former: true` in the frontmatter. Without `map.basemap`, the places lie on an empty sheet, the pages of places have no map, and the editor has no map to choose a location on. To put streets and water under them:

1. Install the [`pmtiles` command](https://docs.protomaps.com/pmtiles/cli).
2. Choose a daily build from https://maps.protomaps.com/builds, and cut out the region. The numbers are `map.bounds`: west, south, east, north. This reads only the parts it needs.

   ```sh
   pmtiles extract https://build.protomaps.com/<date>.pmtiles anytown-2026-12.pmtiles \
     --bbox=-100.07,39.95,-99.93,40.05
   ```

3. Upload the file to the bucket of the instance, under `map/`:

   ```sh
   pnpm exec wrangler r2 object put anytown-gazetteer-content/map/anytown-2026-12.pmtiles \
     --file anytown-2026-12.pmtiles --remote
   ```

   For the local site, use `--local` in place of `--remote`. `pnpm reset` deletes the local copy, so let the seed script upload it, as `apps/example/scripts/seed.ts` does.

4. Name the file in the configuration, deploy, and run a [full rebuild](deploying.md#full-rebuild):

   ```ts
   map: {
     // center, zoom and bounds
     basemap: { file: 'anytown-2026-12.pmtiles' },
   },
   ```

Browsers keep the file for a year. For newer streets, cut a file with a new name and change the configuration. Upload before you deploy, and delete the old file later.

The map data comes from OpenStreetMap, which requires a credit. The engine shows it below the map. Set `credit` only if the data comes from someone else.

Anytown is fictional, so `apps/example/scripts/basemap` draws its streets and packs them into a file. An instance does not need that folder.

## The vocabulary and the bootstrap

The vocabulary is the list of areas, groups, place types, event categories and tags that classify pages. It lives in D1, not in the configuration, so it can change without a deploy. [Decision 0010](decisions/0010-vocabulary-as-data.md) explains this choice.

Core ships a default vocabulary in `packages/core/src/default-vocabulary.ts`. The default slugs are permanent. An instance changes the defaults in `gazetteer.seed.ts`, which exports a `VocabularySeed` through `defineSeed`:

```ts
import { defineSeed } from '@local-gazetteer/core';

export default defineSeed({
  areas: [{ slug: 'old-town', name: 'Old Town' }],
  remove: ['golf-course'],
  placeTypes: [{ slug: 'mill', name: 'Mill', group: 'history-and-culture', terms: ['sawmill'] }],
  eventCategories: [{ slug: 'festivals', name: 'Festival' }],
  tags: [{ slug: 'dogs', name: 'dogs' }],
});
```

- `areas` lists the areas inside the locality, in display order. The engine has no default areas. If the instance has no areas, leave it out. The reading pages, the search page and the editor then leave areas out.
- `remove` leaves out default groups and place types.
- An entry in `groups` or `placeTypes` with a default slug changes the fields it sets.
- An entry with a new slug adds a group or a place type. A new place type needs a name and a group. Its `schemaType` is optional. It tells search engines what its places are, and `packages/core/src/schema-types.ts` has the list.
- `symbol` chooses the symbol of a group or a place type. It is optional, and `packages/core/src/symbols.ts` has the list. Without one, a plain dot shows.
- `eventCategories` lists the categories for events, in display order. The engine has no default ones. If the instance has none, leave it out, and the editor shows no field for them.
- `tags` lists the tags that are approved from the start. The engine has no default tags. A tag that is only in the content waits for a moderator, and readers do not see it.
- `defaults: false` starts from an empty vocabulary.

`bootstrapInstance` in `packages/server` loads the seed into an empty database once. It also makes the given address an admin and returns a sign-in link that works once, for 15 minutes. It runs only once on a database, and it refuses a database that holds a vocabulary. It never makes a suspended account an admin. A failure changes nothing. After the bootstrap, a change to the seed file has no effect. The first admin makes other people admins and moderators at `/admin/accounts`. Admins then change the vocabulary at `/admin/vocabulary`, and moderators manage the tags at `/admin/vocabulary/tags`. The first page also offers engine defaults that the instance does not have, for example after an engine update. `apps/example/scripts/seed.ts` shows how to call it on the local database.

Every slug in the vocabulary is permanent. Pages refer to them. Each area, group, place type, event category and approved tag can have a description page, with the storage slug `areas/<slug>`, `types/<slug>`, `events/<slug>` or `tags/<slug>` and `type: description`. Residents write it like any other page, and its title is always the entry's name. In an instance repo, put such a page in a folder named for its prefix, for example `content/areas/old-town.md`.

## Checking the content

`checkContent` in core finds mistakes in the pages of the `content` folder before they reach the site. Call it in a test of the instance:

```ts
import { checkContent, validateConfig, vocabularyFromSeed } from '@local-gazetteer/core';
import path from 'node:path';
import { expect, it } from 'vitest';
import config from '../gazetteer.config.js';
import seed from '../gazetteer.seed.js';
import { loadContentDir } from '../scripts/content/load.js';

const pages = loadContentDir(path.join(import.meta.dirname, '..', 'content'));

it('has a valid configuration', () => {
  expect(validateConfig(config)).toEqual([]);
});

// It reads every page, which can take longer than the usual limit on a busy machine.
it('has no mistakes in the content', { timeout: 60_000 }, () => {
  const problems = checkContent(pages, config, vocabularyFromSeed(seed), {
    wantedPages: ['old-mill'],
    approvedTagsOnly: true,
  });
  expect(problems).toEqual([]);
});
```

Core reads no files, so copy the loader from `apps/example/scripts/content/load.ts`. Each problem has the slug of a page and a message that says what to fix. The check reports:

- errors in the frontmatter and in the name of a page, and a name that two pages have. A page with errors in its frontmatter gets no other checks until they are fixed.
- an area without a description page
- a link to a page that doesn't exist, or to an entry that the vocabulary doesn't have. It checks wiki links to both, and Markdown links such as `[the park](/elm-park)` to pages.
- a footnote reference without a definition, a definition that nothing refers to, and a second definition with the same name

Both options can be left out:

- `wantedPages` lists the slugs that pages may link to before someone writes them. A slug that has a page by now, or that nothing links to, is a problem, so the list stays current.
- `approvedTagsOnly` also reports tags that aren't approved in the vocabulary, because readers don't see them.

Rules that only one site has, such as a fixed list of place types, belong in tests of that instance.

## Importing questions

If you have a list of things that nobody could answer so far, put them on the site as open questions about its pages. Write them in a YAML file, for example `content/questions.yaml`:

```yaml
- page: anytown-depot
  type: missing
  section: The end of it
  text: Who took the photos of the wrecking crew in 1967?

- page: areas/old-town
  type: source
  text: 'Two dates for the first house: which one is right?'
```

- `page` is the slug of the page, as for a file in `content/`.
- `type` is `missing` (something is missing), `source` (needs a source), `wrong` (looks wrong) or `memories` (memories or photos wanted).
- `section` is a heading of the page, as readers see it. Leave it out for a question about the whole page.
- `text` is plain text of up to 500 characters.

Put a text or a section in quotes if it has a colon or a `#`, or if it starts with a symbol, because YAML reads these as something else.

The file follows the rules of the form on the site. A test of the instance can check it against the content folder, with `pages` from the test above:

```ts
it('has no mistakes in the questions', () => {
  const file = path.join(import.meta.dirname, '..', 'content', 'questions.yaml');
  const list = parseQuestionList(readFileSync(file, 'utf8'));
  expect(checkQuestionList(list, pages, config, vocabularyFromSeed(seed)).problems).toEqual([]);
});
```

A script loads the file with `importQuestions`, after the pages are on the site. This one is for the local site, and sits in the `scripts` folder. Stop `pnpm dev` before you run it.

```ts
const root = path.join(import.meta.dirname, '..');
const { env, dispose } = await getPlatformProxy<Env>({
  configPath: path.join(root, 'wrangler.jsonc'),
  persist: { path: path.join(root, '.wrangler/state/v3') },
  remoteBindings: false,
});
try {
  const deps = await createPublishDeps(env, config, { origin: config.site.origin, cache: null });
  const { added, skipped } = await importQuestions(env.DB, deps, {
    source: readFileSync(path.join(root, 'content', 'questions.yaml'), 'utf8'),
    authorId: 'system',
  });
  console.log(`${added} questions added, ${skipped} were there already`);
} finally {
  await dispose();
}
```

- It checks the whole list against the pages on the site first. If anything is wrong, it throws an error that names every problem with its line, and adds nothing.
- `authorId` is the account that asks. The pages name no author for questions from `system`, and tell reviewers that they were imported. You can name another account that is at least trusted. Its name then shows, and that person can withdraw the questions. In any case, a trusted editor can close them and a moderator can hide them.
- You can run it again with the same file, also if it stopped halfway. It skips every question that the page has or had with exactly the same text, also one that was closed, hidden or withdrawn. If you change even one letter of a text in the file, that's a new question, and the old one stays on the site until someone closes or hides it.
- It doesn't render the pages. `/questions` has the questions at once, but the pages wait in the render queue.

The [scheduled job](#the-scheduled-job) renders the pages, because it has the assets of the site and can purge the old copies:

- On the local site, start `pnpm dev` again and then [start the job by hand](development.md#the-scheduled-job).
- On Cloudflare, leave the pages to the job. It renders a limited number in each run (`RENDERS_PER_SCHEDULED_RUN` in `packages/server/src/publish.ts`), so a long list can take a few hours.

Don't call `rebuildAll` from this script. Without the `assets` option, `createPublishDeps` can't find the stylesheet and the scripts, and the pages would be stored without them. On Cloudflare, the asset names would also have to be those of the deployed version, and without the secrets for the purge, readers would keep getting old pages. If your own script loads the pages and the questions of a local site together, do it as `apps/example/scripts/seed.ts` does: it builds the assets first, passes their manifest, calls `rebuildAll` once at the end and then deletes the local cache.

The engine has no script for the database of a site on Cloudflare. The import needs only the `DB` binding, so the script has to reach only that one. In Wrangler, that takes `"remote": true` on the binding and `remoteBindings: true` in the script. With only one of the two, it can still use the local database, so look at `/questions` on the site afterwards. We haven't tried this, because the engine is developed without a Cloudflare account.

## The development server

`pnpm dev` in `apps/example` [shows changes](development.md#seeing-a-change) to the theme and the configuration when you reload the page. An instance that was copied before this works as it did. To get it, copy from `apps/example`:

- `scripts/dev.ts`, `scripts/dev-worker.ts` and `scripts/dev-watch.ts`
- the `dev` script in `package.json`, which needs `tsx` and `wrangler`, as the seed does
- `scripts/build-assets.ts`, which now leaves unchanged files alone, so that wrangler doesn't reload for nothing

In Anytown, `pnpm dev` also saves a changed content file as an edit of its page. Leave that out on a real site, because a file would replace what people wrote since. Remove the import and the call of `watchContent` from `dev.ts`, and the import from `dev-content-worker.ts` and the `route` from `dev-worker.ts`.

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

The site uses the same mailer to tell people about a passkey that was added to their account or removed, and to tell someone that an admin added them.

If sending fails, the server logs the error of the mailer. The error must not contain the address, the subject or the text of the email. Many providers repeat the address in their answers, so report only the status of the answer.

Without a mailer, nobody can get a link, and the sign-in page says so. A local development server started with `--var LOCAL_DEV:true` needs no mailer: it keeps each email in the development mailbox at `/login/dev-mailbox`.

## The scheduled job

`createWorker` returns a `scheduled` handler next to `fetch`. It renders the pages that a publish could not render, removes files that no photo needs, and checks [links to other sites](#links-to-other-sites). `export default createWorker(config)` in `src/worker.ts` exports both, and the instance sets the times in `wrangler.jsonc`, as `apps/example/wrangler.jsonc` does:

```jsonc
"triggers": { "crons": ["17 * * * *", "* * * * *"] }
```

The second trigger only goes on with a [full rebuild](deploying.md#full-rebuild), and has to be written exactly like this.

If `src/worker.ts` builds its own handler object around `createWorker`, pass `scheduled` on too. Without the first trigger, these pages wait for the next publish. The editor tells authors that a page can take about an hour, so run the job once an hour.

## Links to other sites

Once an hour, the scheduled job opens a few of the links to other sites that your pages have, each one about once a month. Only the first 300 links of a page count. A link that fails in three checks over about a week is listed under "Broken links" in the moderation pages, where trusted editors, moderators and admins fix it. After the first start, it takes some days until every link had its first check.

The job asks Cloudflare's public DNS resolver about the host of each link, and the other sites can see the domain of yours in a header that Cloudflare adds. If you don't want that, set `checkExternalLinks: false` in `gazetteer.config.ts`. The list and its menu entry are then gone too. [Security](security.md#links-to-other-sites) has the rules for what the job opens.

## Photos

People can add photos if `wrangler.jsonc` has the Images binding, as `apps/example/wrangler.jsonc` does:

```jsonc
"images": { "binding": "IMAGES" }
```

Without the binding, the site works as before, and the form says that it takes no photos. Photos that exist already stay. [Deploying](deploying.md#photos) has the costs, and what to do about a photo that breaks the law.

Someone's own photo gets the license in `site.contentLicense`, with a link to it. Without that key, the form only asks for the permission to show the photo on the site. The editor has a button for new photos, and a photo shows in a page with a line such as `![description](/media/<id>)`. An editor can also choose the main photo of a page, which is `main_photo: /media/<id>` in the frontmatter. It shows at the top of the page and in link previews. Tell your editors in the writing guide which photos you want. The form itself asks people not to send photos of children or of private homes without permission.

For a picture that someone else made, such as an old map, the form also has a field for the web address of the original. Nobody has to fill it in. The photo's page links to that address. A script that stores photos with `storePhoto` can set it as `sourceUrl`, next to `author` and `license`. It has to be a full `http` or `https` address, and `author` can't be null.

`storePhoto` checks all details with the rules of the form, and throws an error before it stores anything. A picture by someone else needs a `license`, which can also say who gave permission.

### Correcting the details of a photo

The person who uploaded a photo, moderators and admins can correct what the site says about it, with the link “Correct the details” on the photo's page. If a new account corrects its public photo, someone has to approve that in the review queue first. For many photos at once, a script can do the same with `correctPhoto`. Get `env` and `deps` as in the script for [importing questions](#importing-questions):

```ts
const { changed } = await correctPhoto(env.DB, deps, {
  id: 'e81c3f5a7b9d42068fa1c2d3e4b59677',
  changes: { sourceUrl: 'https://maps.example.org/anytown/1912/sheet-4' },
  actorId: 'system',
});
console.log(changed); // ['sourceUrl'], or [] if the photo had it already
```

- `id` is the last part of the address of the photo's page, `/media/<id>`.
- `changes` can have `description`, `caption`, `author`, `license`, `licenseUrl` and `sourceUrl`. Everything that you leave out stays as it is. `null` takes away the source or the address of the license. With `author: null`, the photo counts as the uploader's own, so it can't have a source.
- If you change `license` and the photo has a `licenseUrl`, give the new `licenseUrl` too, or `null`.
- If you give an `author` to a photo that had none, give the `license` too.
- `actorId` is the account that is responsible: a moderator, an admin or `system`. The list of past changes at `/admin/photos/<id>` names it, with the details that changed.
- The new details have to pass the checks of the upload form. If they don't, or if the photo is deleted, it throws an error and changes nothing.
- You can run it again with the same values. It then does nothing.
- If the text of a page has its own description of the photo, that one stays. Edit the page to change it.
- It doesn't render the pages. They wait for the [scheduled job](#the-scheduled-job), as after an import of questions.

## Adding features

The configuration keys above are the only way an instance changes the engine. When an instance needs something new, add a typed extension point to the engine with tests, then use it from the instance. Never add a special case for one locality.

## Keeping real names out of the engine

No tool scans the engine for real place names. Reviewers watch for them. Examples, fixtures and docs in the engine use the fictional locality Anytown.
