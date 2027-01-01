# Architecture

This document describes how Local Gazetteer serves pages, accepts edits and keeps the cache fresh.

## Summary

The site is static at heart. Readers get finished HTML files from Cloudflare's edge cache. There is no origin server. One Cloudflare Worker does all the dynamic work:

- It serves static pages.
- It provides a JSON API under `/api`. The API answers a health check, returns the source of a page and accepts revisions. The reading site needs no server-side code per request, and the API is separate from the pages.
- It serves the dynamic pages for editors and admins: sign-in, the editor, page history, the review queue, photos, questions, the vocabulary and the accounts. See "Editing" and "Changes to the vocabulary" below.
- After each published revision, it renders the affected pages again and purges them from the cache.
- Once an hour, a scheduled job renders the pages that a publish could not render, and checks some links to other sites. After an admin started a full rebuild, a job goes on with it every minute.

## Components

| Component                  | Role                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------- |
| Worker (`packages/server`) | Routing, the read path, the API, render-on-write                                                  |
| D1                         | The source of truth: pages, revisions, users, links, tags, audit log                              |
| R2                         | Rendered HTML under `html/`, the files of photos, and the secret of the rate limits               |
| Images binding             | Makes the sizes of a photo once, at the upload                                                    |
| Cron trigger               | Starts the scheduled job, which renders the pages that wait and removes files that no photo needs |
| Cache API                  | The edge copy of each rendered page                                                               |
| Workers Static Assets      | CSS, JavaScript, fonts, pictures and icons                                                        |
| `packages/core`            | Validation, Markdown sanitizing, moderation rules, render planning                                |
| `packages/render`          | HTML templates                                                                                    |

## The read path

1. A request arrives at the Worker. Workers Static Assets answers `/assets/*` and the other files in `public/`, such as `/favicon.ico` and a static `/robots.txt`, before the Worker runs.
2. If the site has a limit on reading and the request comes from outside, the Worker refuses it here. See [Limits by location](#limits-by-location).
3. The Worker maps the URL to a render target with `Routes.targetFromPath` in `packages/core/src/routes.ts`. URLs that are not targets get a 404 page. A URL that maps to a target with a different canonical path gets a 301 redirect to that path.
4. The Worker looks in the Cache API. On a hit, it answers from the cache.
5. On a miss, it reads `html/<path>.html` from R2 and answers. After the answer, it stores a copy in the cache. It then makes sure that R2 still has the same page, and deletes the copy if not. See [The order of renders](#the-order-of-renders).
6. The browser always revalidates (`Cache-Control: public, max-age=0, must-revalidate`). The ETag makes revalidation cheap: the edge answers `304 Not Modified` from its cache.

The listing of a retired entry that has a replacement is stored as a redirect record in R2, at the key of its old page. The Worker answers it with a 301 redirect. Browsers ask again each time, because an admin can put the entry back in use.

Readers of pages never touch D1, and the read path does no rendering. There are two exceptions. Search is described below. The 404 page of a listing reads the vocabulary: if the entry exists but no page names it, the page offers to write its description.

### Limits by location

A site can limit who reads and who edits by country and region, with `geoGate` in the configuration ([decision 0028](decisions/0028-limits-by-location.md)). `packages/core/src/geo-gate.ts` decides, and two middlewares in `packages/server/src/geo-gate.ts` apply it:

- `readGate` runs before every route. It lets through the paths in `OPEN_TO_ALL`, the privacy page at its exact address ([decision 0038](decisions/0038-privacy-page.md)), everyone inside, a named search engine at one of its own addresses, and anyone who is signed in. It looks at the session only for a request that it would refuse otherwise. What people inside get says `private` in place of `public`.
- `editGate` runs after the session is loaded. It lets through the forms in `isAllowedForm`, a preview, and the roles that edit from anywhere. It gives every other form back with its text. On the pages with a form, it leaves a notice, which `appContext` hands to the templates.

`packages/server/src/search-engines.ts` keeps the addresses of the search engines in R2, makes `/robots.txt`, and asks the other crawlers not to index. Renders and purges read R2 and the Cache API directly, not through a route, so no limit applies to them.

### Search

The header has a search form, which sends a plain GET request to `/search`, so it works without JavaScript. The search page leaves it out, because it has a form of its own with filters. The filters are in a `<details>`, which is open while one is in use, so the first results show on a phone. A description page isn't a kind to filter by, and a result of one says what it describes, such as "Tag" or the instance's word for an area.

1. The Worker normalizes the query and builds an FTS5 match expression with `searchMatchExpression` (`packages/core/src/search.ts`). Each word becomes a quoted prefix term, and every word must match. A word of one character must match whole, because as a prefix it matches too much of the index. If the query ends with the shared locality, region or postal code, a place also matches when its address has all the other words ([decision 0015](decisions/0015-addresses-and-the-picker.md)).
2. It looks in the Cache API under a key built from the normalized query and filters. On a hit, it answers from the cache.
3. On a miss, it counts the search for the client. Above the limit, it answers 429 and reads nothing from D1. See [Rate limits](#rate-limits).
4. It reads the areas from the vocabulary and runs one D1 query on the full-text index. It ignores an area filter that names no area. A filter that names a retired area becomes a filter for its replacement. The answer to either one is not cached. An exact title match comes first. Then `bm25` ranks matches in the title above matches in the tags, the kinds and the summary, those above matches in the address, and those above matches in the text. The same query finds the main photo of each result, if it's public ([decision 0026](decisions/0026-main-photo.md#search-results)). The kinds are the names of the page's place types and event categories.
5. It renders the results page, stores it in the cache for 60 seconds, and answers. Results can lag an edit by that long.

The index holds the plain text of each page, made by `plainText` from the same Markdown parse that renders the page. A pending or rejected edit never reaches the index, because only a publish writes it. The index holds the names of approved tags only. A retired entry counts under the name of its replacement. The address in the index is the street, and the locality if the page names one ([decision 0015](decisions/0015-addresses-and-the-picker.md)). A result shows the address if a word of the query is in it.

The reader script (`packages/reader`) adds suggestions to every search box. After a short pause in typing, it asks `/search/suggest` for a few matches. That endpoint runs the same query on the `page_suggest` index, with a shorter excerpt or the matched address, and answers with JSON. That index does not stem words: a stem can differ from the start of its word, as "shop" from "shopping", and a partly typed word would then find nothing. It is cached at the edge like the search page, under the lower-case query. It answers a query with fewer than two letters or digits with no suggestions. Arrow keys move through the list, and Enter opens the chosen page. With no choice, Enter submits the form as before.

### URL map

| Path                   | Target                                                                                                                                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                    | Home page                                                                                                                                                                                                        |
| `/<slug>`              | A page. Slugs that the engine owns (`api`, `assets`, `types` and others) are reserved.                                                                                                                           |
| `/<areaPath>`          | Area index. `areaPath` comes from the configuration. The default is `areas`.                                                                                                                                     |
| `/<areaPath>/<slug>`   | An area: the text of its description page, then the listing of the pages in it                                                                                                                                   |
| `/types`               | Place type index, with the place types under their groups                                                                                                                                                        |
| `/types/<slug>`        | A group or a place type: its description, then its places. They never share a slug.                                                                                                                              |
| `/tags`                | Tag index, with the approved tags that have pages or a description                                                                                                                                               |
| `/tags/<slug>`         | An approved tag: its description, then the pages with it                                                                                                                                                         |
| `/events`              | Event category index, with the categories that have events or a description                                                                                                                                      |
| `/events/<slug>`       | An event category: its description, then its events                                                                                                                                                              |
| `/offline`             | The page for no connection. See [Reading offline](#reading-offline)                                                                                                                                              |
| `/recent`              | Recent changes by day, each with a link to what the edit changed                                                                                                                                                 |
| `/sitemap.xml`         | The sitemap, from D1 and cached at the edge for an hour ([decision 0029](decisions/0029-sitemap.md))                                                                                                             |
| `/search?q=`           | Search results (dynamic, from D1). Optional filters: `type` and `area`                                                                                                                                           |
| `/search/entries`      | The vocabulary entries in use, as JSON for the editor script. Cached like search results                                                                                                                         |
| `/edit`                | The form that adds a page. It asks for the title, then opens the editor (dynamic). See [Adding a page](#adding-a-page)                                                                                           |
| `/edit/<slug>`         | The editor (dynamic), with `/history` and `/revisions/<id>` below it. The slug can name a description page, such as `areas/old-town`.                                                                            |
| `/report`              | The form to report a page, a photo, a question or a version, for example `/report?page=<slug>`, with the thanks at `/report/sent` (dynamic). See [decision 0041](decisions/0041-reports-from-readers.md)         |
| `/login`, `/logout`    | Sign-in by email link or passkey, and sign-out (dynamic)                                                                                                                                                         |
| `/account`             | The account page, with the form for the name at `/name` and all own edits at `/edits` below it (dynamic)                                                                                                         |
| `/account/photos`      | The photos of the person who is signed in, with the form for a new one at `/new` and a page for each photo below it, where its uploader can correct or delete it (dynamic). Moderators correct details there too |
| `/account/answers`     | The answers in plain words of the person who is signed in, with the form for a new one at `/new?question=<id>` and a page for each answer below it (dynamic)                                                     |
| `/account/questions`   | The questions of the person who is signed in, with the form for a new one at `/new?page=<slug>` and a page for each question below it, where its author can withdraw it (dynamic)                                |
| `/admin`               | The overview for moderation, with a menu that all pages below it share (dynamic)                                                                                                                                 |
| `/admin/review`        | The review queue for edits, photos, photo corrections, questions and answers that wait, and for reports (dynamic)                                                                                                |
| `/admin/reports`       | The closed reports, for moderators and admins, with a button that opens one again. The open ones are in the review queue (dynamic)                                                                               |
| `/admin/links`         | The links to other sites that no longer work, for everyone who reviews edits (dynamic). See [Links to other sites](#links-to-other-sites)                                                                        |
| `/admin/protected`     | The protected pages, for moderators and admins, with a form for each page below it (dynamic)                                                                                                                     |
| `/admin/photos`        | All photos, for moderators and admins, with a page for each photo below it, where reviewers decide about one that waits, or about a correction (dynamic)                                                         |
| `/admin/questions`     | All questions, for moderators and admins, with a page for each question below it, where reviewers decide about it (dynamic)                                                                                      |
| `/admin/answers/<id>`  | The page where reviewers decide about an answer. The page of its question under `/admin/questions` lists it (dynamic)                                                                                            |
| `/admin/vocabulary`    | Every vocabulary entry except tags, for admins, and the tags at `/tags` below it, for moderators too (dynamic)                                                                                                   |
| `/admin/versions/<id>` | The page where moderators and admins hide a version of a page, and where admins read a hidden one or show it again (dynamic)                                                                                     |
| `/admin/accounts`      | Accounts, their roles and suspensions, for admins, with a page for each account, its removal and the form that adds one, `/new`, below it (dynamic)                                                              |
| `/api/*`               | JSON API                                                                                                                                                                                                         |
| `/map/places.geojson`  | The places on the map, as GeoJSON. A stored target like the pages                                                                                                                                                |
| `/map/<file>`          | The tiles of the map, in parts, from R2                                                                                                                                                                          |
| `/media/<id>`          | The page of a photo. Its files are at `/media/<id>-<width>.webp` and `.jpg`, from R2. See [Photos](#photos)                                                                                                      |
| `/questions`           | The open questions of all pages (dynamic, from D1). Its filters: `type`, `area` and `show=answered`, or `about` for one page. A question is at `/questions/<id>`. See [Questions](#questions)                    |
| `/robots.txt`          | The rules for search engines, if the configuration names some. Otherwise a static file of the instance                                                                                                           |
| `/assets/*`            | Static assets                                                                                                                                                                                                    |

The area path is reserved like the engine's own slugs, and so is every earlier value in `formerAreaPaths`. An earlier area path redirects to the current one, for example `/neighborhoods/old-town` after a change to `wards`. Top-level slugs belong to ordinary pages only, so `/old-town` is free for a page.

### Description pages

Areas, groups, place types, event categories and tags are entries in the vocabulary. Each entry can have a description page, which residents edit like any other page. Its storage slug is the entry's slug under an explicit prefix: `areas/old-town` for an area, `types/park` for a group or a place type, `events/festivals` for an event category, and `tags/dogs` for a tag. The page has `type: description`, and only such a slug can hold that type. The page comes into being with its first edit, so a new entry needs no page.

- The text shows on the entry's listing, above the pages in it. The summary shows on the index of its kind.
- The title is the entry's name, and editors cannot change it: `submitRevision` refuses any other title. Before they render, `renderQueued` and the full rebuilds run `syncDescriptionTitles`, which uses the `system` account to give each page the current name of its entry.
- An entry gets a listing page when pages name it or its description page exists. The indexes and the home page list the same entries.
- A wiki link such as `[[areas/old-town]]` leads to the entry's real path, with the entry's name as its text. A link to an unknown entry shows as plain text. The database records the link either way, so the page renders again when someone adds the entry.
- A heading in a text has an id from its words, so `/elm-park#early-history` and `[[Elm Park#Early history]]` lead to it. The database records such a link as one to the page. [Decision 0039](decisions/0039-links-to-sections.md) has the rules for the ids.

Sometimes `syncDescriptionTitles` cannot rename a page, for example because someone edited the page at the same time. It then logs a warning, and the next publish or scheduled job tries again. See [decision 0010](decisions/0010-vocabulary-as-data.md).

### The summary of a page

The summary shows in lists, in search results and on the map. The `<meta name="description">` of the page and its JSON-LD hold it too. Without a summary, the `meta` element has the first paragraph of the text.

The page itself goes from its title straight to its text, because the first lines of a text say much the same. A page without a text shows the summary there, because it would be blank otherwise. The listing of an entry with a description page and the preview in the editor have the same rule.

`renderMarkdown` decides from the rendered result whether there is a text (`hasText`). An image or a table with words counts as one. A comment, raw HTML or a footnote that nothing refers to does not, because readers see nothing of it.

### Former places and ended events

A place with `former: true` has closed or is gone, and an event series with it no longer takes place. Both come last in the listings of areas, groups, place types, event categories and tags, each under a heading of its own. They still count in the numbers of the indexes. [Decision 0013](decisions/0013-map.md#the-map-starts-with-what-is-there-today) has the reasons.

### Structured data

The page of a place has JSON-LD with the Schema.org type of its primary place type, and each listing has its breadcrumb as JSON-LD (`packages/render/src/structured-data.ts`). The home page names the site as a `WebSite`, and the page of a public photo describes it as an `ImageObject`. Other pages have none, and neither has a former place. The main photo of a place is its `image`.

### Link previews

Every page that search engines may index has Open Graph tags and a card for X, from `previewTags` in `packages/render/src/main-photo.ts`, and lets them show large pictures. Only a page with a public main photo and the page of a public photo have a picture in them. A listing with no description of its own gets one from `packages/render/src/listing-descriptions.ts` ([decision 0026](decisions/0026-main-photo.md)).

### The map

The home page has a section with the center, the zoom and the bounds of the map in data attributes. A small script reads them and loads MapLibre GL if the browser can draw. The map then asks for two things:

- `/map/places.geojson`, which `renderMapPlaces` writes. It holds every page with a location, with the title, the summary, the place type and its symbol. History pages, events that happen once, and pages with `former` also have a `kind`, because the map leaves them out until the reader asks for them (`mapKind` in core). `planRender` renders the file for each new page, and when one of these changes.
- `/map/<file>`, the PMTiles file with the streets and the water. It is an R2 object under `map/`, and `basemap-route.ts` answers range requests for it. Only the file in `map.basemap` has a route.

The home page also has the number of these pages. The map script makes the checkbox "History" from it, and keeps the reader's choice on the device (`packages/map/src/layers.ts`). The script fetches the places once, and gives MapLibre only those that the map shows, because MapLibre makes groups of places that are close together and counts everything it has.

The page of a place has a small map with the same script. Its marker is in the data attributes, so it asks only for the tiles.

The editor has a map that sets the location (`packages/map/src/picker.ts`). It reads and writes the latitude and longitude fields of the form, and it sends an `input` event, so the draft script saves the change. When the draft script fills the form, it sends a `change` event, and the map moves its marker. [Decision 0015](decisions/0015-addresses-and-the-picker.md) has the reasons.

The map never reads D1, and it asks no other server for anything. [Decision 0013](decisions/0013-map.md) has the reasons.

### Reading offline

The reader script registers a service worker, `/assets/offline-worker.js` from `packages/offline`. It handles these requests of the browser and leaves the rest alone:

- A page: from the server. The service worker keeps a copy if the answer is a page without `no-store`. If the request fails, it shows the copy, or else `/offline`.
- A hashed asset, or a part of the map's tile file: from the device, or else from the server.
- A picture, or `/map/places.geojson`: from the server, or else from the device. It keeps only an answer of that type without `no-store`. If the size of a photo that the browser wants isn't there, another file of the photo stands in for it. With a page, it keeps a WebP file of a middle size of each photo, unless one that is at least as large is there.

The copies are in four browser caches: `gazetteer-pages`, `gazetteer-assets`, `gazetteer-files` and `gazetteer-map`. Each entry has the time it was stored, and the oldest ones go when a cache is full. When a page names other assets than the kept `/offline` page, there is a new release. The service worker then fetches `/offline` again and removes the assets that no kept page needs.

It does not see the first page that a reader opens, or a page that a form leads to. The reader script sends it the path of such a page. [Decision 0014](decisions/0014-reading-offline.md) has the reasons.

### Relative times

A stored page cannot say "5 minutes ago", because that is wrong a minute later. So templates write the exact date, and the reader script puts the words in front of it, as in "yesterday (December 24, 2026)". Without JavaScript, readers see the exact date.

- A template marks a time with `<time datetime="…" data-relative>` if it says when something happened, such as an edit. The date of an event never gets the mark.
- The words are for times less than seven days old. Days are calendar days in the time zone of the locality, like the exact dates. The script finds the zone in `data-time-zone` and the language in `lang`, both on `<html>`.
- The words change once a minute while the page is visible. They are also right when a reader comes back to a tab or a window, or opens a kept copy offline, because the script always compares with the clock of the device.
- The exact date stays alone if that clock is behind the time of an edit by a minute or more, or if the browser does not know the language or the time zone.

[Decision 0009](decisions/0009-javascript-on-reading-pages.md) says that the reader script does no work at page load. These words are an exception, because they have to be there when the page appears. They should not move the page either, so the lists of changes give the time a line of its own and a short month, with or without the script. In English, that line has room for the longest words on a screen of 320 pixels. On a phone, the review queue, the "last edited" line and the history can still get another line.

The code is in `packages/reader/src/relative.ts` and `times.ts`.

### Tables and code

A wide table or block of code scrolls sideways inside its own box, so the page never does. People who use a keyboard have to reach the box to scroll it. Chrome, Edge and Firefox make a box that scrolls a stop of the Tab key by themselves, but [Safari doesn't](https://bugs.webkit.org/show_bug.cgi?id=190870), so each box has `tabindex="0"` in the HTML. The reader script takes it away from a box that doesn't scroll, and checks again when the size of the box or of its content changes. A box that has the focus keeps it until the focus leaves. Without the script, every box stays a stop.

## Changes to the vocabulary

Admins change the areas, groups, place types and event categories at `/admin/vocabulary`. They can add, rename, order and retire entries. They can also add engine defaults that the site does not have. Moderators and admins manage the tags at `/admin/vocabulary/tags`. The routes are in `packages/server/src/vocabulary-routes.ts`.

A change runs in these steps (`packages/server/src/vocabulary-admin.ts`):

1. Core makes sure that the form is valid, and builds the vocabulary as it is after the change (`packages/core/src/vocabulary-changes.ts`).
2. `planVocabularyRender` compares the two vocabularies. It returns the listings and indexes that the change touches, and every page that shows a changed name, a changed Schema.org type or a changed symbol. A new name of an area or a place type also renders the listings whose rows show it.
3. One D1 transaction makes the change, writes the audit row and puts the targets in the `render_queue` table. If anyone changed the vocabulary first, the transaction fails, because the targets follow from all entries. Nothing changes then, and the admin gets the form back with its text. If only a page was published since step 2, the request goes back to step 2, because that page can name the entry too.
4. The request gives description pages the current names of their entries. Each new title is a revision that queues the pages that show it. The request then renders the first part of the queue.
5. If pages still wait, the overview says how many, with a button that renders the next part. Later publishes and the scheduled job render them too. If a render fails, its page stays in the queue.

If a change adds the first area or retires the last one, it renders every page, because the navigation links to the areas only when the site has some.

The transaction of a change to a place type, an event category or a tag also writes the names again in the search rows of the pages that name it.

### Tags

An editor can type any tag. If the vocabulary does not hold the tag, the publish adds it as a proposed tag. Readers do not see it, and the page source keeps it. A moderator then decides:

- Approve the tag. Its listing appears, and the pages that name it link to it.
- Use another tag instead. The new tag becomes an alias: a retired entry with a replacement.
- Reject the tag. It stays out of sight, and nobody has to decide again when an author types it.

Each decision is a change to the vocabulary, with the steps above. A proposal has no row in the audit log. The revision that names the tag shows who proposed it.

### Retired entries

An entry is retired, never deleted. Its slug stays taken, and a page source that names it stays valid.

- If the entry has a replacement, its pages count under the replacement everywhere: on listings, in search and in wiki links. Its old address redirects there.
- If it has no replacement, its listing is gone, and wiki links to it show as plain text.
- Its description page stays in the database with its history. No list or search result links to it, and nobody can edit it.
- If the replacement retires too, the entry moves to the next replacement in the same transaction. A lookup thus always takes one step.
- An admin can use the entry again. Its listing and description page then come back.

## Editing

The editor and the pages around it are dynamic: the Worker renders them for each request, for one visitor, and sends `Cache-Control: no-store`. They use the templates in `packages/render/src/app-pages.ts` and the layout of the reading pages. [Decision 0008](decisions/0008-editing.md) records the design.

- Every reading page links to `/edit/<slug>` and to its history. The 404 page offers to create the page, so red links lead to the editor, through `/edit`. A listing with no description page links to the editor of one.
- The editor is a form. Its fields hold the frontmatter, and a text area holds the Markdown body. `sourceFromForm` in core turns the fields into a page source. Preview renders the body with `renderMarkdown`. Publish calls `submitRevision` with the revision the form started from.
- Above the preview are the links in the text that lead nowhere on this site. `linkWarnings` in core finds links to addresses that the engine uses itself, to addresses that no page can have, to unknown entries, and to sections that the page doesn't have. For a section of another page, the preview reads that page. A link to a page that nobody has written yet is listed too, and `closeMatcher` suggests the page that the author may have meant. The author changes the text, and nothing of this stops a publish. `renderMarkdown` reports what the links name (`links`, `siteLinks`, `unlinked`).
- The form shows only the fields that the chosen kind of page can have. `theme.css` hides the others, and `sourceFromForm` ignores what they hold. `KINDS_WITH` in core says which kinds have which field. See [decision 0020](decisions/0020-fields-of-a-kind.md).
- If someone else published in the meantime, `mergePages` in core puts the changes of both together, and the author checks the result before it's published (`packages/server/src/editor-merge.ts`). If both changed the same part, the form asks which version to keep ([decision 0035](decisions/0035-edits-at-the-same-time.md)).
- After a problem, the form comes back with the author's text. The script from `packages/editor` also keeps drafts in the browser (`draft-session.ts`).
- The editor starts from the visitor's own edit that waits for review, if there is one, and says when edits by others wait (`packages/server/src/waiting-edits.ts`). A newer version by the same author replaces the older one, which leaves the review queue. Use `WAITING` and `REPLACED` from `d1-repository.ts` in a query, because the status `pending` alone also covers replaced edits.
- The list of problems takes the focus with `autofocus`, and each problem links to its field, so both work without the script. Core names the keys of the frontmatter in its messages, which is right for the API. `problemTexts` in `packages/render/src/editor-problems.ts` says the same with the labels of the form.
- The same script suggests entries of the vocabulary: tags in the tags field, place types in a search box next to their menus, and paths such as `areas/old-town` in a wiki link. It loads the entries in use once from `/search/entries`, and it searches them in the browser (`packages/editor/src/entries.ts`). The menus and fields hold the values, so the form is the same without the script.
- With JavaScript, a visual editor takes the place of the text box, unless the author chose Markdown in this browser (`packages/editor/src/visual`, [decision 0037](decisions/0037-visual-editor.md)). The editor script loads it from the address in `data-visual` on the form. It writes Markdown into the text box after each change, and only the blocks that the author changed are written anew. Everything else on this list works from the text box, so it doesn't know which way someone writes.
- The script also lists the references below the text, continues lists, gives hints about likely mistakes, and has the forms for a reference and for a link to a page, which open from the visual editor (`text-tools.ts`). A reference is a plain Markdown footnote. The logic that reads and writes the text is in core (`references.ts`, `text-edits.ts`, `text-hints.ts`), and the preview shows the hints without the script. [Decision 0036](decisions/0036-references-and-hints.md) records the design.
- The history of a page and each revision's diff are public, except the text and the summary of an edit that was rejected or that its author replaced, which only reviewers and its author see (`canReadEdit`). A page that isn't published has its title from the edit that waits, and no link to the page. A signed-in editor can restore an old version, which publishes it again as a new revision. If the page changed after the editor opened the old version, the restore fails as a conflict.
- At `/admin/review`, trusted editors approve or reject the edits of new accounts. Edits of protected pages show only to moderators and admins there. `approveRevision` publishes a pending revision the same way `submitRevision` publishes a new one. It refuses an edit whose page changed after the author started. Otherwise the approval undoes the newer edit. `approveCombinedEdit` publishes such an edit together with the newer changes, if they don't touch the same part ([decision 0035](decisions/0035-edits-at-the-same-time.md)).
- `POST /api/pages/<slug>/revisions` accepts a revision as JSON, with the session cookie. If the answer has the status `pending`, `needsModerator` says whether the page is protected.

### Protected pages

A moderator or an admin can protect a page, for example the writing guide. Edits by new and trusted accounts then wait, and only moderators and admins can review them. The pages for moderators use the word "protected". Editors read that every change to the page needs approval, because they don't need the term. [Decision 0023](decisions/0023-protected-pages.md) has the reasons.

- The rules are `decideRevisionStatus` and `canReviewPage` in `packages/core/src/moderation.ts`. Routes ask them first, so that the editor, the restore page and the review queue can say what will happen.
- The database decides in the end. A trigger on `revisions` refuses a published revision on a protected page if its author is no active moderator or admin at that moment, and `submitRevision` then stores the edit as one that waits. If the page changed too, the edit is a conflict. An approval or a rejection writes its audit row in the same transaction, and that row fails if the reviewer may not decide.
- The form is at `/admin/protected/<slug>`, and a moderator gets there from the history of the page. The routes are in `packages/server/src/page-protection-routes.ts`, and the queries are in `page-protection.ts` next to it.
- Stored pages don't show the protection, so a change renders nothing.

### Hidden versions

A moderator or an admin can hide the text and the summary of an old version, for example because it has someone's address. The history keeps the entry. [Decision 0031](decisions/0031-hidden-versions.md) has the reasons.

- The rules are in `packages/core/src/hidden-versions.ts`: who may hide, read and show a version, which other versions can have the same text, and which lines to look for in the rest.
- `getRevision` returns a hidden version without `source` and `summary`. Use `changesFrom` in `packages/server/src/revision-text.ts` to compare versions, because it returns null if the older one is hidden, and `loadPublished` to read the text of a page. A new query that returns a source or a summary of `revisions` uses `visible` from `d1-repository.ts`.
- The form is at `/admin/versions/<id>`, and a moderator gets there from the page of the version or from the review queue. The routes are in `packages/server/src/hidden-version-routes.ts`, and the transaction is in `hidden-versions.ts`. Only that page shows a hidden text, to an admin who asks for it with a button, and the audit log gets a row each time.
- Hiding a published version queues the home page and the recent changes, which show summaries. It changes no other stored page.

### Adding a page

`/edit` asks for a title and makes the slug from it with `slugify`. The footer of every page links to it. So does a line at the end of the lists of places and areas, where a reader notices that a page is missing. The header has no such link, because few readers add pages. The 404 page and the search lead to `/edit` too, with the words they know. The form uses GET because it changes nothing, so the title stays in the address through a sign-in, a failure or a reload.

- If the slug is in use, the visitor gets links to the page and its editor. If a first version waits for review, they get a link to its history, or to the editor if it's their own.
- If other pages have a similar title, they come first, with a link that goes on. The query looks for any word of the title, and for its shorter forms, in the titles of `page_suggest`, and `isSimilarTitle` in core chooses from the results. It counts for the search limit of the client ([decision 0017](decisions/0017-rate-limits.md)). Over the limit, or if the query fails, the visitor goes on without it.
- Otherwise the answer is a redirect to `/edit/<slug>?title=<title>`. The editor uses that title only if no page exists and no form was sent. Without a title, it uses the words of the slug in lower case, because the slug doesn't say which letters were capitals.

### Photos

`/account/photos/new` is the form for a new photo ([decision 0024](decisions/0024-photos.md)). An upload goes through these steps in `photo-routes.ts` and `photo-store.ts`:

1. `photo-form.ts` reads the text fields, which come before the file. The route checks the session, the CSRF token, the text and the length of the file, and takes a slot from the rate limiter.
2. `cleanPhoto` in core checks the type, takes out all metadata and finds the size of the picture.
3. The Images binding makes a WebP file for each width in `PHOTO_WIDTHS`, and one JPEG file with the width `PHOTO_JPEG_WIDTH`.
4. A note goes to `photo_cleanup`, then the files go to R2: the sizes under `media/<id>/`, and the original under `media-originals/`.
5. One transaction adds the row to `photos` and takes the note away. It also queues the photo's page if the photo is public at once.

If the upload stops between the last two steps, the scheduled job finds the note and removes the files (`cleanUpPhotos`). A deleted photo leaves a note too, so the job finishes a removal that failed halfway.

`photoActions` in core says which role may approve, reject, hide, show or delete a photo. The uploader can always delete it, with the action `delete-own`, which no role has. `remakePhotoSizes` makes the sizes of one photo again from its original. No page or job calls it yet: it's for a script after a change to the widths, or for a photo without its JPEG file.

`/account/photos/<id>/correct` is the form that corrects what the site says about a photo, for its uploader, moderators and admins (`photo-correction-routes.ts`). `photoCorrector` in core says who may use it, and `decidePhotoCorrection` whether the correction waits. One that waits is in `photo_corrections`, and reviewers decide about it at `/admin/photos/<id>/correction`. Both ways end in `D1PhotoRepository.correct`, which checks in its transaction that the account may do this.

`correctPhoto` (`photo-details.ts`) does the same for a script, such as one that adds the web addresses of originals. `checkPhotoCorrection` in core checks the new details with the rules of the upload. The pages wait in the render queue for the scheduled job.

Every photo is a `<picture>` with the WebP files as its source and the JPEG file for browsers without WebP. `photoSources` in core works out the addresses and sizes for `photoPicture` in `packages/render` and for the photos in a text. If the JPEG file isn't in R2, a WebP file answers in its place.

A text shows a photo with `![description](/media/<id>)` ([decision 0025](decisions/0025-photos-in-text.md)). `renderMarkdown` finds these images and asks a lookup what to show, and `photoInText` in `packages/render` answers it: the photo, the block "This photo was removed", a note, or nothing. A stored page has the answer for readers. The preview, the page of a revision and the review queue have the one for their visitor. The script of the editor (`photo-dialog.ts`) opens the form for a new photo in a dialog and puts the line into the text.

`main_photo: /media/<id>` in the frontmatter names the main photo of a page ([decision 0026](decisions/0026-main-photo.md)). `loadPageView` asks `photoInText` for it too, and `mainPhoto` in `packages/render/src/main-photo.ts` puts it above the text. If the text names the same photo, `renderMarkdown` leaves it out there. A page record from D1 doesn't have the main photo, because no listing needs it. Use `mainPhotoOf` in core to read it from a source.

### Links to other sites

The hourly job looks for links to other sites that no longer work ([decision 0034](decisions/0034-checking-links.md)). `checkExternalLinks` in `packages/server/src/link-checks.ts` has two steps:

1. It reads the pages whose current version isn't the one in `external_link_reads`, and stores the addresses that `renderMarkdown` finds in them (`externalLinks`). Then it removes the links that no page uses any more. A publish knows nothing about this.
2. It takes the next links that are due, one of each host, and opens them with `checkLink` in `link-fetcher.ts`. `afterCheck` in core turns the result into the new state and the time of the next check. A run has a limit for its requests, and the links that it doesn't reach are first in the next one.

`D1ExternalLinks` in `link-repository.ts` has the queries. A link is broken after `FAILURES_UNTIL_BROKEN` checks in a row that found a problem. Broken links are at `/admin/links`, and someone who reviews edits can say there that a link works.

The checks reach other sites only through a `LinkNetwork`. `createWorker` takes one in its options. Without it, a deployed site uses the internet, and a local development server opens nothing.

### Questions

Someone who is signed in can ask a question about a page ([decision 0027](decisions/0027-questions-on-pages.md)). The rules are in `packages/core/src/questions.ts`: the form, the states, and `questionActions`, which says what each role may do. In `packages/server`, `question-routes.ts` has the routes, `question-repository.ts` the queries, and `questions.ts` the two ways to write: `askQuestion` and `changeQuestion`. Both queue the page of the question in their transaction and then render it, as a publish does.

An edit answers questions through the boxes in the editor, whose names start with `answers_`. `submitRevision` stores the ids with the revision, and `closeAnsweredStatements` in `answering-edits.ts` closes the questions in the transaction that publishes it. That's the same for an edit that goes live at once and for one that a reviewer approves.

Someone can also answer in plain words. The rules are in `packages/core/src/answers.ts`, and `answer-routes.ts`, `answer-repository.ts` and `answers.ts` in `packages/server` have the same parts as for questions. An answer leaves the question open. `needsEdit` says whether a question has an answer that its page still lacks. It uses `answerCount`, which every query for questions fills with the number of published answers.

An instance can import a list of questions. `question-list.ts` in core reads and checks the YAML file, and `importQuestions` in `packages/server` calls `askQuestion` for each question, with `render: 'later'`. So each question queues its page in its own transaction, and the scheduled job renders it. [Instances](instances.md#importing-questions) says how to use it.

A site can therefore have thousands of open questions, most of them from one account. A query about answers starts from the answers, and one about a page starts from the page. A plus sign before a column, as in `+q.status`, keeps SQLite from choosing an index that leads through all questions or all answers. If you change such a query, look at it with `EXPLAIN QUERY PLAN`.

`/questions` and the page of a question read the database, and the edge keeps the answer for a minute. The site version is part of the cache key, so nothing has to purge these pages. If you add a page like this that shows data from another table, that table has to raise the site version.

### Accounts and sessions

People sign in with a link sent by email. The link works once, for 15 minutes, and the first sign-in creates the account. The Worker stores only SHA-256 hashes of link tokens and session ids. An instance passes a `Mailer` to `createWorker` to send the email. Without one, a local development server keeps the email in its development mailbox, and a production server turns sign-in off. [security.md](security.md) lists the protections.

Someone who is signed in can add passkeys on the account page and sign in with them from then on ([decision 0019](decisions/0019-passkeys.md)). A sign-in with a link also offers one at `/account/passkey-offer`, until the account has answered once. The routes are in `packages/server/src/passkey-routes.ts`, the queries in `passkeys.ts`, and the checks of the answers in `webauthn.ts`, which loads the WebAuthn library when a request needs it. The script from `packages/passkeys` gets a challenge from a route that ends in `/options`, lets the browser answer it, and sends the answer with the form of the page. `relyingParty` in `session.ts` decides whether passkeys can work at the address of the request. If not, the pages leave them out.

A session ends 30 days after its last use and one year after the sign-in at the latest ([decision 0021](decisions/0021-longer-sessions.md)). Only the paths that read the session count as a use, so reading pages don't. The rules are in `packages/core/src/auth.ts`. `loadSession` in `packages/server/src/session.ts` reads the session before the route, and renews it after the route if that's due.

`/account` holds only what belongs to its owner, and `/admin` holds everything about moderation ([decision 0022](decisions/0022-own-account-and-moderation.md)). The routes are in `packages/server/src/own-account-routes.ts`. `moderationFor` in `moderation.ts` says which parts of `/admin` an account may use and what waits there. `appContext` passes that to the templates, and `appLayout` makes the menu from it. Each route still checks the role itself.

A new display name goes through `changeDisplayName` in `display-name.ts`. The home page and `/recent` show names, so the change queues both in its transaction and then renders them, as a publish does. `storeName` in the same file does that part, also for the removal of an account.

Admins give and remove roles and suspend accounts at `/admin/accounts` ([decision 0018](decisions/0018-roles.md)). The routes are in `packages/server/src/account-admin-routes.ts`, and the queries are in `account-admin.ts` next to it. A change and its audit row are one D1 transaction. The transaction fails if the account changed after the admin opened the form, or if the admin lost the role. Triggers keep the last active admin.

An admin can also remove an account ([decision 0040](decisions/0040-removing-an-account.md)). `removeAccount` in `account-removal.ts` takes out the name, the address and every way to sign in, in one transaction. The row in `users` stays with `removed_at`, and everything that the person wrote stays and shows "Former editor".

An admin also adds people by email address there ([decision 0030](decisions/0030-accounts-that-an-admin-adds.md)). The routes are in `added-account-routes.ts` and the queries in `added-accounts.ts`. Until the person signs in, there's only a row in `added_accounts`. `createAccount` in `accounts.ts` then makes the account with the role from that row, and the limits by location let exactly these addresses through.

### When the database does not answer

If a request fails, `answerFailure` in `packages/server/src/failure.ts` answers a browser with a page, and the API and scripts with JSON. The page doesn't read the database. After a failed edit, `/edit/<slug>` shows the editor again, filled in, and `/edit` shows its form with the title. The form for a new photo comes back too, without the file. Forms on a list in `failure.ts` get a page that keeps the fields, with a button that sends them again.

Add a route to that list only if its form holds something a person typed or decided, and if sending it a second time changes nothing. A request can fail after its change is saved, for example while pages render. The listed forms are safe because they carry the version they started from, because the server refuses a repeat, or because the repeat asks for what is there already. One exception remains, for the editor and a restore, whatever the reason for the review is: an edit that waits for review doesn't change its page, so sending it again can store a second copy in the queue. After a reviewer approves one copy, the other can't be approved. Every other route gets a page without the fields. That includes the forms for signing in, which hold a token or an email address, and the buttons that move an entry, which have no version.

If the session lookup fails, the request ends with status 503 before any route runs, because the server can't tell whether the visitor is signed in. Any other failure has status 500, and the page then says that the change may not be saved, unless the form was a preview or the visitor is signed out.

### Rate limits

`packages/core/src/rate-limits.ts` holds the numbers, and `packages/server/src/rate-limiter.ts` does the counting. Cloudflare's rate limiting binding `SEARCH_LIMITER` counts searches and suggestions per client. D1 counts sign-in emails and tries with a passkey per client, and submitted edits, photo corrections and new passkeys per account, for each hour of the clock. New display names, photos, questions, answers and the emails to people whom an admin adds count per account and day. The routes for editing, restoring and the JSON API call `submitWithinLimit`, which takes a slot, calls `submitRevision`, and gives the slot back if the edit was refused. The seed and imports call `submitRevision` and `askQuestion` directly and have no limit. [Decision 0017](decisions/0017-rate-limits.md) has the reasons, and what happens when a limiter fails.

## The write path

`submitRevision` in `packages/server/src/publish.ts` runs these steps:

1. Make sure that the slug is valid and not reserved.
2. Parse the frontmatter, and make sure that it matches the instance configuration and the vocabulary. Make sure that `type: description` is used on the slug of an entry, and only there.
3. Decide the revision status with `decideRevisionStatus`. A trusted author publishes at once. A new account's edit waits for review. On a protected page, only moderators and admins publish at once. A suspended account is refused.
4. If the editor started from an older revision than the current one, refuse the edit as a conflict. Refuse an edit that changes nothing.
5. If the revision waits for review, store it and stop.
6. Read the site version, and then the vocabulary again, because an entry can change after step 2. Ask `planRender` which targets the change makes stale.
7. In one D1 transaction, store the revision and update the `pages` row, the outgoing links, the photos, the place types, the event categories and the tags, close the questions that the edit answers, and put the targets in the `render_queue` table. A tag that the vocabulary does not hold becomes a proposed tag. Revisions are append-only. D1 triggers refuse deletes and changes to revision content. If the site version is no longer the one from step 6, the transaction fails, and the request goes back to step 6. If someone protected the page after step 3, the transaction fails too. The edit is then stored as one that waits for review, or refused as a conflict if the page changed as well.
8. Render each target and write it to R2 with its ETag, its cache tags and the site version that the transaction left.
9. Purge the `path:` cache tags of the targets that did not fail, and take the targets off the queue.
10. After the answer, render a few pages that wait in the queue from earlier requests.

### Concurrent edits

Two edits to the same page can start from the same revision. Only the first one publishes. A unique index on `revisions (parent_revision_id)` for live revisions makes the second transaction fail, and nothing from it is stored. `submitRevision` then returns a conflict, and the editor shows the changes of both. A second creation of a page that already exists fails on the primary key in the same way.

### The order of renders

Edits to different pages can render a shared listing, such as the home page, at the same moment. The site version keeps the slower request from storing an older copy ([decision 0016](decisions/0016-render-order.md)):

- `site_version` in D1 is one number. Triggers raise it with every write to `pages` or `vocabulary`, with every change of a photo, a question or an answer that readers can see, with every published version that someone hides or shows again, and with every new display name, in the same transaction.
- A render reads the number before it reads anything else, and stores it with the page. The data of the page is then at least as new as the number.
- `R2HtmlStore` writes a page only if the stored copy has no higher version. It names the copy that it compared with in a conditional write (`onlyIf`), so R2 refuses the write if another one came between. It then starts again at once from the new copy.
- A removed page leaves a mark with its version, an R2 object with no text. Without the mark, a slow render can bring the page back.
- Full rebuilds, redirect records and `/map/places.geojson` go through the same store.

A reader's request can also be slow: it reads a page from R2, a publish replaces the page and purges the edge, and then the request stores the old page at the edge. So the request looks at R2 once more after it stored the copy.

Each row of `render_queue` holds the site version from the moment it was queued. A request takes a page off the queue only if it rendered with that version or a later one. So a page that a newer change queued stays, whatever a slower request finishes.

### Failures in the middle of a publish

D1 is the source of truth. After the transaction the edit is live, so the author sees a success, whatever happens to the renders. A page that could not be rendered or purged stays in `render_queue`, and the other pages go on. The author, or the reviewer who approved the edit, then reads that some pages will update later. The JSON API lists the storage keys of these pages in `waiting`.

Three things render the queue, with `renderQueued` in `packages/server/src/publish.ts`:

- the next publish, after its answer. It takes only a few pages.
- the scheduled job, once an hour. `createWorker` returns its handler, and the instance sets the cron trigger.
- the button on the vocabulary pages.

The pages of a [full rebuild](#full-rebuilds) are the exception. Only the rebuild takes them.

The targets are in the queue from the transaction on, so they are also rendered if the Worker stops halfway. While a request renders a page, `retry_at` keeps others from the same work. It also spaces out the attempts of a page that always fails, from ten minutes to a day. Pages with fewer attempts go first, and a page that the store refused without a call to R2 does not count as tried. So the pages that always fail never block the others.

`renderQueued` first gives description pages the current names of their entries, also if the queue is empty. The request that renamed an entry can stop before it does this. An edit with the old name is refused, because `publishParsed` checks the page again with the vocabulary that its transaction is planned from.

A publish renders at most `RENDERS_PER_REQUEST` pages before it answers. The rest waits in the queue for anyone to render. When several writes in a row give up, `R2HtmlStore` counts R2 as down and refuses the other writes of the request at once, so an outage holds a request for some seconds and not for minutes.

### What gets re-rendered

`planRender` in `packages/core/src/render-plan.ts` decides this. It is pure and fully tested. For a published change it returns:

- the page itself, the home page and recent changes. For a description page, that is the entry's listing, and the index of its kind too, because it shows the page's summary. For a place type, the listing of its group also changes, because the group links its place types.
- the area, place type, event category and tag listings that the page was in before or is in now, and the listing of the group of each place type. Their rows name the area, the primary place type or the street of the page, so they're rendered on every publish.
- for a new page, `/offline`, so that a new site has it before its first full rebuild
- for a new page, the area, place type and event category indexes. For a page that moved, the indexes that count it differently.
- for a page whose tags changed, the tag index
- pages that link to a new page, because their red links turn blue
- pages that gained or lost a link from this page, because their backlink lists changed
- after a title change, every page this page links to
- the pages of the photos that this page gained or lost, in its text or as its main photo, because they list the pages with the photo. For a new page or a new title, the pages of all its photos.

`planPhotoRender` does the same for a photo that is approved, hidden, shown again, deleted or corrected, or that gets other sizes: its own page, and every page that shows it. A photo that readers never saw renders nothing. `planNameRender` has the pages that show a person's display name: the home page, recent changes, the photos that the person made, and the pages with one of these photos.

A question or an answer makes only the page of the question stale.

A target with nothing to show loses its stored page, and its path is purged. An example is a group or place type listing that no longer has places, because an empty listing gets no page.

Incremental rendering scales with the number of edits, not the number of pages. A full site rebuild with a static site generator takes minutes on every edit and runs into build limits.

### Full rebuilds

A full rebuild renders every page again. Run one after a theme change, a change to the instance configuration, an engine update or a restore. [Deploying](deploying.md#full-rebuild) says how. Publishes can go on at the same time.

`rebuildAll` does it in one call, for local scripts. It first gives each description page the name of its entry. It raises the site version above the version of every stored page, and renders every target from D1. It then removes every stored page that no longer has a source. Examples are the listing of a tag that no page uses, an empty listing, or every area page after a change to `areaPath`. If a page already uses a slug that the area path or a newer engine reserves, `rebuildAll` refuses to start. Readers cannot reach a page at that slug. Last, it purges the `html` tag, which every page carries, and the path tag of each page. If a page fails, `rebuildAll` still renders the others, puts the failed one in the queue and throws the error at the end. The same goes for a page that it could not remove. If the purge fails, it puts every page in the queue and throws.

Each page takes about ten calls to D1, R2 and the Cache API, and a request can make only a limited number of them. So on a deployed site, an admin presses a button at `/admin/update-pages`, and `continueRebuild` in `packages/server/src/site-rebuild.ts` does the same work in parts ([decision 0033](decisions/0033-rebuild-in-parts.md)). The press starts it, and the scheduled job goes on until it's done. The row in `site_rebuild` says which step comes next: put every page in the render queue, render them, fill the search index, and remove the pages without a source. Both ways share the code of each step.

Pages of a rebuild have a mark in the queue, and publishes leave them alone. The rebuild ends when each one had its first attempt, although a page always fails. The scheduled job then goes on trying the pages that failed. A write that fails because R2 is down doesn't count as an attempt, so an outage only makes the rebuild wait.

After D1 is restored to an earlier state, the stored pages have higher versions than the database. A full rebuild replaces them all. A publish before that can notice it when it loses to such a page. It then raises the site version and leaves all its pages to the queue. It cannot notice a stored page whose version the database has passed again, and it never looks at pages that it does not render, so a restore always needs a full rebuild.

## Caching and cache busting

There are two kinds of content, and each has its own strategy.

HTML pages have stable URLs. Each response carries cache tags: `html` and `path:<path>`. The edge keeps a page for up to 24 hours (`EDGE_TTL_SECONDS`). A publish purges the exact paths it rendered, so readers see an edit within seconds.

The files of photos have stable URLs too. The edge keeps them like pages, with a `path:` tag for each file, and a purge of a photo's page includes them. Browsers keep them for a few minutes only, so that a removed photo goes away there too.

Assets have content-hashed file names, such as `/assets/theme-3f9a1c2e.css`. The build writes `assets/manifest.json`, and the renderer reads the current names from it. A changed file gets a new name, so assets are cached forever and never purged. Pages must be re-rendered to point at the new names. Two files have no hash, because browsers ask for them by name: the service worker at `/assets/offline-worker.js`, and `/favicon.ico`, which has a short cache lifetime.

### Purging

`createPurger` combines two purgers:

- `LocalCachePurger` deletes entries from the Cache API in the current data center. It works in local development. The Cache API cannot purge by tag, so it uses only the `path:` tags.
- `CloudflareApiPurger` purges by tag across the whole network through the zone purge API. If `CF_ZONE_ID` and `CF_PURGE_TOKEN` are set, it runs. Otherwise it is skipped. When the `html` tag is in the list, it sends that tag alone, because it covers every page.

Each page has one cache entry, keyed by the configured `site.origin` and the page's canonical path. A reader on `localhost`, on a LAN address or on a `www` host name shares that entry, so a purge always finds it.

`/questions` and the pages of questions need no purge. Their key at the edge holds the site version, so any change leads to a new copy.

If a purge fails, the edit still succeeds, because the new HTML is already in R2. The error is logged, and the pages stay in the queue, so a later run renders and purges them again. If every purge fails, the stale copy at the edge lasts until its 24-hour lifetime ends. One failed purger does not stop the others.

Purge by tag assumes two things that no production deploy has proven: the Cache API honors tags for entries that `cache.put` stored with a `Cache-Tag` header, and the zone's plan allows tag purge. Cloudflare long kept tag purge for the Enterprise plan, then announced it for every plan.

## Storage model

Migration `0001_initial.sql` creates these tables, and `0002_accounts.sql` adds `sessions` and `email_tokens`. Later migrations add triggers:

- `users`: accounts, trust levels and status. A `system` account owns seeded and imported content. Email addresses are unique without regard to case. `passkey_offer_answered_at` is the time that an account said no to a passkey or added its first one, and null until then. `removed_at` is the time when an admin removed the account. After that, a trigger refuses every change of its name, address, role and suspension.
- `added_accounts`: the email addresses that an admin added and that have no account yet, with the role that the account will get and what became of the email. Triggers remove the row when an account gets the address, and refuse one for an address that has an account.
- `pages`: the current published state of each page, keyed by slug. The columns of the address hold only what the page itself says, and `fullAddress` in core adds the parts from the configuration. `former` is 1 for a place that has closed or is gone, and for an event series that has ended.
- `revisions`: every edit, keyed by id, with the full source (frontmatter and Markdown). `published_at` is the time that a revision went live. For an approved edit, it is later than `created_at`. Recent changes sort by it. `question_ids` has the questions that the author ticked, and never changes. `hidden` is 1 if a moderator hid the source and the summary. Triggers allow that only with a row in `audit_log`, and never for the current version.
- `page_links`: outgoing links of each current revision. `to_slug` can name a page that does not exist yet.
- `page_photos`: the main photo of each current revision and the photos in its text, whatever their status. An id without a photo isn't there. `is_main` marks the main photo.
- `page_place_types`: the place types of each current revision, with a mark on the primary one.
- `page_event_categories`: the event categories of each current revision.
- `page_tags`: tags of each current revision, as the author wrote them.
- `audit_log`: privileged actions, such as sign-ups, people whom an admin added or removed before they signed in, new and removed passkeys, review decisions, changes to the vocabulary, changes of roles and suspensions, new display names, removed accounts, the start and end of a page's protection, and broken links that someone called working. The `detail` column holds the old and new values of a change to the vocabulary, a role, a suspension, a name or a protection, and the reason that someone gave for a role, a suspension or a protection.
- `protected_pages`: the slugs of the pages whose changes need approval. The reason and the person are in `audit_log`.
- `photos`: who sent each photo, what they said about it, its size, the widths of its WebP files, and its status. The files are in R2. A deleted photo keeps its row without the words about it. A CHECK makes sure of that, and for `source_url` a trigger. Other triggers refuse to delete a row, and allow only the changes of the status that `ACTIONS` in core has, so nothing brings back a deleted photo. The decisions and their reasons are in `audit_log`, and so are the names of the details that a correction changed.
- `photo_corrections`: the correction of a photo that waits for review, with the new values of the details that change. The row goes with the decision, and a trigger removes it when the photo is deleted.
- `photo_cleanup`: photos whose files in R2 may not match their row, with the time when the scheduled job compares the two.
- `questions`: who asked each question, on which page, its text, type and section, and its status. Triggers refuse to delete a row or to change the words, and allow only the changes of the status that `ACTIONS` in core has. The decisions and their reasons are in `audit_log`.
- `question_answers`: the answers in plain words, with their author, their text and their status. Triggers refuse to delete a row or to change the words. Readers see a published answer only while they can see its question, so every query for them has to check both.
- `question_edits`: which edit answered which question, with a copy of the question's text. It never changes, by trigger.
- `reports`: reports from readers, with what each one is about, the reason, the text, the time and the account of a sender who was signed in. `closed_at` is null while a report is open. Closing one also deletes the rows that were closed at least 30 days earlier. Who closed it is in `audit_log`.
- `external_links`: the addresses of other sites in published pages, with the checks in a row that found a problem and the time of the next check. `external_link_uses` has the pages that use each one, and `external_link_reads` the version of each page that these rows come from. Only the scheduled job fills them, and no stored page shows them.
- `vocabulary`: the areas, groups, place types, event categories and tags (decision 0010). A place type can have a Schema.org type in `schema_type`. A group or a place type can have a symbol in `symbol`. An entry is in use or retired. A tag can also be proposed or rejected. A generated `path` column and a unique index keep a group and a place type from sharing a slug under `/types/`. Triggers refuse deletes and changes to a slug, keep every active place type in an active group, and keep every replacement an active entry of the same kind. Each request that renders or checks pages reads the entries once.
- `vocabulary_state`: one number that every write to the vocabulary raises, through triggers. A change commits only if the number is still the one it started from.
- `site_version`: one number that every write to `pages` and `vocabulary`, every change of a photo, a question or an answer that readers can see, every published version that someone hides or shows again, and every new display name raises, through triggers. Stored pages carry it.
- `render_queue`: pages that a publish, a change to the vocabulary, a photo, a question, an answer or a new display name made stale and that are not rendered yet, with the site version at that moment, the number of attempts and the time of the next one. `rebuild` marks the pages that only a full rebuild asked for.
- `site_rebuild`: one row for the full rebuild that runs or the last one, with its step and its site version.
- `instance_bootstrap`: one row, written by the bootstrap. Its primary key makes a second bootstrap fail.
- `sessions`: signed-in browsers. Only the hash of each session id is stored, with a CSRF token and an expiry time.
- `email_tokens`: sign-in links. Only the hash of each token is stored, with its expiry time and the time it was used.
- `credentials`: passkeys. Each row has the public key, the signature counter, the host name that the passkey works for, and the name that its owner gave it. Triggers keep a passkey with its account.
- `passkey_challenges`: challenges that wait for an answer, each with the hash of the browser's cookie or of the session, and an expiry time.
- `rate_limits`: how many sign-in emails and challenges for a passkey a client asked for, and how many edits, photo corrections and new passkeys an account asked for, in the current hour, and how many new names it took, photos it sent, questions it asked and answered, reports it sent and people it added today. It also counts the reports without an account today, per client and together. A client is a keyed hash, never an address.
- `search_documents`: the searchable text of each page, from its current published revision, with its address and the names of its tags, place types and event categories. The descriptions of photos are left out. Every publish replaces the row in its own transaction.
- `page_search` and `page_suggest`: two FTS5 full-text indexes of `search_documents`. They store no second copy of the text, and triggers keep both in step with that table. `page_search` stores the stem of each word, so the search page matches other forms of a word. `page_suggest` stores words as written, so a suggestion matches a word that is only partly typed.
- A full rebuild writes every search row again, marks the main photo of each page in `page_photos`, and removes rows of pages that no longer exist. Search keeps working meanwhile. A row is written only while its revision is still the page's current one, so a publish during the rebuild is never overwritten.

Pages are keyed by slug, not by a separate id. A page cannot be renamed.

## Platform limits to keep in mind

- CPU time: render-on-write runs the Markdown pipeline once per target. The Workers Free plan allows 10 ms of CPU per request, which is too little. Plan on the Workers Paid plan for editing. Reading needs almost no CPU.
- D1 takes SQL statements of at most 100,000 bytes, and an export of the database has one for each row. So the source of a page has at most 40,000 bytes (`MAX_SOURCE_BYTES`), and `statement-length.test.ts` checks that the longest row fits. Pages from before this limit can be longer. They still open, but the next edit has to make them shorter, and a longer old version can't be restored.
- D1 binds at most 100 parameters per statement. `D1PageRepository.existingSlugs` works in chunks of 90.
- R2 takes one write per second to a key and refuses the others. The store waits and tries again, and a page that still fails goes to the queue.
- A Worker can make a limited number of subrequests per request. `rebuildAll` renders every page in one call, so a Worker must not call it. See [Full rebuilds](#full-rebuilds).
