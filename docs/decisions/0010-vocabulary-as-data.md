# 0010: The vocabulary as data

Status: Accepted, 2026-12-21. Revised the same day after a review of step 1: description pages, retirement, entry addresses and the build order.

## Situation

Pages are organized in four ways today:

- Page types are a fixed list in core.
- Place types are a flat list in each instance's configuration, only for places.
- Areas are a flat list in the configuration. Each area's wiki page owns the top-level slug that equals the area's slug ([decision 0006](0006-areas.md)).
- Tags are free text on each page, with no list, no aliases and no descriptions.

Each change to place types or areas needs a code change and a deploy, so moderators cannot act on their own. Free tags drift into variants over time.

This record names the words that classify pages the vocabulary. Each word is a vocabulary entry: an area, a group, a place type, an event category or a tag.

## Research

Four research agents studied the question on 2026-12-21. The findings that shaped this record follow.

### Facets work better than a deep category tree

- Wikipedia's categories are meant to form a tree. The graph has thousands of cycles, duplicate categories and inconsistent depth ([T263096](https://phabricator.wikimedia.org/T263096)). Its rules put a page only in the categories that say what it is ([Overcategorization](https://en.wikipedia.org/wiki/Wikipedia:Overcategorization)). Renaming a category means an edit to every page in it ([Categorization](https://en.wikipedia.org/wiki/Wikipedia:Categorization)).
- Foursquare, Overture Maps, Google and Yelp classify millions of places, with hundreds to thousands of categories. Most of Foursquare's categories sit two or three levels deep ([analysis](https://arxiv.org/html/2511.13369v1), second-hand counts). Google's list of place types is flat, with groups only in its documentation ([place types](https://developers.google.com/maps/documentation/places/web-service/place-types)).
- Overture added a "basic" layer of about 300 categories ([guide](https://docs.overturemaps.org/guides/places/taxonomy/)). Its full tree is too fine for people. A deep tree for data and a short list for people are two different jobs.
- OpenGuides used two facets: categories for what a place is, and locales for where it is. That matches place types and areas here.

### A place often has more than one category

- Overture stores one primary category plus alternates. Its example is a gas station that is also a sushi restaurant.
- Google stores one primary type plus other types. A Google business profile has one primary category and up to nine more ([help page](https://support.google.com/business/answer/7249669)).
- Foursquare stores a list of categories with no primary one (second-hand).

### Names change, so a name cannot be an identity

- Overture's redesign renamed 407 categories and moved 482 to new parents. It cut its top level from 22 groups to 13, and published a table from old categories to new ones.
- Foursquare's 2023 update renamed 174 labels ([FAQ](https://docs.foursquare.com/data-products/docs/places-categories-faqs)). Software that matched on label text broke, and software that used ids kept working.
- OpenStreetMap deprecates tags too, for example `amenity=nursing_home`.

### Commercial systems file civic places badly

Google files a park under entertainment and a farm under business, and its generic place-of-worship type is not a filter. Yelp puts historic landmarks under public services. A local wiki has many parks, churches, schools, monuments and civic buildings, and few chains. So those get first-class groups here.

Groups that recur across the four systems are food and drink, shops, lodging, health, education, community and government, and religion. Arts, culture and history recur too, with sports and recreation, parks and nature, transportation, and services.

### Free tags drift, and a few cheap tools keep them in order

- Stack Overflow's free tags produced many variant names. The fix that worked was a tag synonym. A variant maps to an existing tag without any notice to the author, and the target must already exist ([2010 post](https://stackoverflow.blog/2010/08/01/tag-folksonomy-and-tag-synonyms/)).
- LocalWiki offers existing tags as the author types, so editors reuse them. Each tag page lists the tagged pages, and an index shows every tag with its count ([LocalWiki tags guide](https://localwiki.org/santacruz/Wiki_Guide/Tags)).
- Suggestions of existing tags are the cheapest tool for consistent tags. LocalWiki, Stack Overflow and BookStack all have them.

### Search words for place types

The iD editor for OpenStreetMap gives each feature type a name, aliases and search terms ([id-tagging-schema](https://github.com/openstreetmap/id-tagging-schema), ISC license). Its terms are uneven for a small list: Restaurant lists "cafe" and "coffee". Its search order is a good model. See `search()` in the [iD source](https://github.com/openstreetmap/iD/blob/develop/modules/presets/collection.ts). The order is:

1. A match at the start of a name or alias, or after a space in it.
2. The same match on search terms.
3. Matches with one or two wrong letters.

An exact match sorts first, then shorter names.

### Structured data and listings

- Google still uses Event, Local business, Article and Breadcrumb markup ([gallery](https://developers.google.com/search/docs/appearance/structured-data/search-gallery)). It retired several other types in 2025 and 2026. No source shows a ranking gain from markup. Event markup applies only to a single public event at a physical place ([Event docs](https://developers.google.com/search/docs/appearance/structured-data/event)).
- Wikidata data is CC0 ([licensing](https://www.wikidata.org/wiki/Wikidata:Licensing)). Parks, churches and schools often have items, and most small shops do not.
- Google advises sites to keep search engines away from most combinations of filters, and to answer 404 for an empty combination ([faceted navigation](https://developers.google.com/search/docs/crawling-indexing/crawling-managing-faceted-navigation)).

### Taxonomy does not keep editors

DavisWiki and LocalWiki declined for social and tooling reasons. See the [DavisWiki article](https://en.wikipedia.org/wiki/DavisWiki). The reasons given are poor tools for editors to talk, an unpopular redesign, visible IP addresses, spam, and founders who moved away. No source blamed tags or categories. A good vocabulary helps readers find pages, but it does not keep editors.

## Decision

### The vocabulary is data in D1

The vocabulary lives in D1, and people with the right trust level change it in the admin pages. It is not part of the configuration. A vocabulary changes as residents use the site, and those changes do not wait for a deploy.

The configuration keeps the values that change how the code runs or what keeps the site secure:

- The origin and the locality's name.
- The map bounds and the geographic gates.
- The content license.
- The labels, and `areaPath`, the first segment of the area URLs.

### Every vocabulary entry works the same way

Areas, groups, place types, event categories and tags share one model:

- An entry has a permanent slug, a name and a plural name. Admin pages change the name, never the slug.
- An entry has a listing of every page marked with it.
- An entry can have a description page. Its text shows above the listing, and residents edit it like any page, with revisions and review. The page comes into being with its first edit, so a new entry adds no empty pages to recent changes or search.
- Each kind has an index page that lists its entries, with the summary of each description page.
- An entry that pages no longer need is retired, never deleted. A retired entry can point to a replacement. The section on retirement below has the rules.
- Every change to an entry writes a row to `audit_log`.

One D1 table, `vocabulary`, holds every entry, with a column for its kind. One set of code then handles names, retirement, aliases, description pages and the admin pages. The rules that differ between kinds stay small:

| Kind           | Pages name it                  | Who changes the list | URL of the listing   |
| -------------- | ------------------------------ | -------------------- | -------------------- |
| Area           | At most one per page           | Admins               | `/<areaPath>/<slug>` |
| Group          | Through the page's place types | Admins               | `/types/<slug>`      |
| Place type     | One primary, plus a short list | Admins               | `/types/<slug>`      |
| Event category | A short list, only on events   | Admins               | `/events/<slug>`     |
| Tag            | Any number per page            | Moderators           | `/tags/<slug>`       |

Groups and place types share the `/types/` path, so one slug cannot name both a group and a place type. The table enforces that.

### No entry claims a top-level slug

Every listing and every description page lives under the path of its kind. Top-level slugs belong to ordinary pages only, so the vocabulary never takes a page name away from authors.

- A description page has a storage slug with its kind in front, for example `tags/farm`, `types/cafe` or `areas/old-town`. An ordinary page slug never contains a slash, so the two never collide. If the instance sets another `areaPath`, the `areas/` storage prefix stays the same.
- The editor of a description page is at `/edit/tags/farm`, and its history is at `/edit/tags/farm/history`. The routes name the `areas`, `types`, `events` and `tags` prefixes explicitly, and a slug matches no other slash. Then `/edit/tags/history` edits the tag "history" and never means the history of a page. These four words are reserved slugs, so no ordinary page has them.
- A wiki link to an entry names its storage slug, for example `[[areas/old-town]]`, `[[types/cafe]]` or `[[tags/farm]]`. A link with no prefix always means an ordinary page. The editor suggests these paths while the author types a wiki link.
- The link leads to the entry's real URL. With `areaPath: 'neighborhoods'`, `[[areas/old-town]]` leads to `/neighborhoods/old-town`. Without a label, the link text is the entry's name. Links to entries are stored like links to pages, so a rename re-renders the pages that link to the entry.
- This replaces one part of decision 0006. Before step 2, an area's page owned the top-level slug that equals the area's slug, and `[[Old Town]]` led to the area. Step 2 below moved area pages to the `areas/` prefix, and links to areas use the full path.

### Place types and groups

- Place types have one level of groups above them, and no more. A group cannot belong to a group. A group's listing shows the places of all its types.
- The default groups make civic places first-class. They are food and drink, shopping, parks and outdoors, civic and community, religion, history and culture, and education. Then come health, agriculture, sports and recreation, lodging, services, and transportation. A group never has the name of one of its place types, so a heading never repeats the line below it.
- A place has one primary place type, in `placeType` as today, plus an optional short list in `otherPlaceTypes`. A constant in core caps that list. The page shows in the listing of every place type it names, and in the listing of the group of each of those types. A group lists a place once, even when two of its types are in that group. The primary type sets the page's label and its structured data. The page links its other types after the label.
- Each place type has search words: aliases and other terms, for example "coffee" and "espresso" for Café. The editor's place type picker searches names, plural names and search words, in the order of the iD editor above. The project writes its own words, with no copy of another project's data. The picker is a search box next to the menu, and a choice sets the menu. Without JavaScript, the menu alone does the job. The name of a retired entry finds its replacement.
- The search words are English. The project is English only for now. Other languages need a translation of the whole interface, which is out of scope.

### Event categories

- A page of type `event` or `event-series` can name event categories in `event_categories`. A constant in core caps that list. No category is the primary one, because nothing needs a single label for an event.
- The engine has no default event categories. A seed file can list them, and admins change them later. If a site has none, the editor shows no field for them.
- The path is `/events/`, so `events` is a reserved slug. The index at `/events` lists the categories that have events or a description page. The home page lists them too.
- Categories replace the unused `eventCategories` key of the configuration.
- The dates of an event are not part of this record. They arrive with the calendar feature, which uses these categories for its feeds.

### Structured data

- A place type can have a Schema.org type, such as `CafeOrCoffeeShop` for Café. Core holds the list of allowed types in `packages/core/src/schema-types.ts`. Each one is a kind of `Place`. An admin chooses it with the other fields of the place type. Without one, its places are a plain `Place`.
- The default place types come with a type. The type is never narrower than the place type. A place type that covers a cinema and a stage is a `CivicStructure`, for example.
- The page of a place has JSON-LD with that type, the title, the summary, the address of the page and the coordinates. Only the primary place type counts.
- A listing of an area, a group, a place type, an event category or a tag has JSON-LD that repeats its visible breadcrumb. The page of a place shows no breadcrumb, so it has no markup for one.
- Pages about people and groups have no markup, for privacy.
- The home page and the page of a photo have markup too ([decision 0026](0026-main-photo.md)).
- Events have no markup yet. Google needs a start date and a place for an event, and event pages hold neither as data. The markup waits for the dates.
- JSON-LD sits in a `script` element, but its type makes it data. A browser never runs it, so the rule of [decision 0009](0009-javascript-on-reading-pages.md) that nothing runs inline still holds. No `<` stays in the JSON, so the text of a page cannot end the element.
- A new Schema.org type renders the places again whose primary place type it is.

### Search

- The search index holds the names of a page's place types and event categories, in the singular and the plural. A search for "restaurants" then finds a place that never uses the word.
- These names count less than the title and the tags, and more than the summary and the text.
- A retired entry counts under the name of its replacement. A new name, a retirement or a return to use updates the search rows of the pages that name the entry, in the transaction of the change.
- The search words of a place type are not in the index. They are broad, such as "market" for a grocery store, and they help the editor's search only.

### Tags

- Moderators manage the list of tags, so the site does not collect thousands of them. Only moderators and admins approve, alias or reject a tag.
- The editor suggests approved tags while the author types, with the number of pages that use each.
- An editor can still type a new tag. When the edit publishes, the tag becomes a proposed tag. A proposed tag gets no listing, no index entry and no link on the page. Readers do not see it.
- Moderators review proposed tags on an admin page. They can approve a tag, which creates its listing. They can also make it an alias of an approved tag, or reject it.
- Search indexes only approved tags, and an alias under the name of its target. An approval, an alias or a rejection updates the search rows of the pages that use the tag.
- An alias is a retired tag with a replacement, so the rules for retirement below also apply to it. A rejected tag can still be approved later.
- A proposal writes no row to the audit log, because the revision already shows who typed the tag. Every decision of a moderator writes one.
- The description page of a tag cannot have tags of its own. It is about its tag already. The editor shows no tags field there, and a publish refuses tags.
- Tags sort by name, so moderators do not set their order.
- Tags that pages used before this step stay approved. The migration adds them to the vocabulary.
- A rejected tag stays in the page source, because the author's text never changes. The editor shows the author that the tag is not in use.
- Tags do not appear in the site navigation. Readers reach a tag from the tag links on pages and from the tag index at `/tags`.

### Retirement and replacements

- A replacement is an active entry of the same kind. A replacement never points to another replacement, so a lookup takes one step. Before an entry retires, entries that name it as their replacement move to its replacement in the same transaction. Triggers in D1 enforce these rules.
- Listings count a page that names a retired entry under the replacement. `planRender` maps the entries of the page before and after the edit through their replacements, so the replacement's listings stay current.
- Readers never touch D1, so a redirect cannot come from a query. When an entry retires with a replacement, the server stores a redirect record in R2 at the old URL's key. The static read path serves that record as a permanent redirect.
- A retired entry with no replacement loses its listing, and its URL answers 404.
- An admin can use a retired entry again. Its listing and its description page then come back.
- The description page of a retired entry keeps its history, but no list links to it and nobody can edit it, because its text shows nowhere.
- A page source that names a retired entry stays valid, because the author's text never changes. Page validation accepts every entry that exists, active or retired. A restore of an old revision and the approval of a waiting edit therefore keep working. The editor offers only active entries, and it marks a retired entry on the page as not in use.

### Engine defaults and the seed file

- Core ships a default vocabulary: groups, common place types and their search words. Its slugs are a contract. The engine never renames a default slug. It retires the slug and names a replacement.
- An instance repository can hold a seed file, `gazetteer.seed.ts`. It lists the instance's starting areas, groups, place types, event categories and tags, and it can remove or rename defaults. Without a seed file, the defaults apply, with no areas, no event categories and no tags.
- The seed is a starting point, not a live layer. The bootstrap command loads it into an empty database once. After that, D1 holds the vocabulary, and nothing merges two sources at runtime.
- When a later engine version adds defaults, an admin page lists the defaults that the instance does not have. An admin picks which ones to add.

### Bootstrap of an instance

1. `create-local-gazetteer` writes `gazetteer.config.ts` with the deploy-level values, and a seed file to edit.
2. The first deploy applies the migrations.
3. The bootstrap command loads the seed into D1. It also creates the first admin account and prints a sign-in link. It runs only once on a database.
4. From then on, admins and moderators change the vocabulary in the admin pages.

Local development stays local. `pnpm reset` runs the same bootstrap with the Anytown seed, and the tests load fixture seeds.

### Storage

- `vocabulary`: kind, slug, name, plural name, group, search words and Schema.org type (for place types), symbol (for groups and place types, [decision 0011](0011-survey-theme.md)), status and replacement. The statuses are active and retired for every kind, plus proposed and rejected for tags.
- `page_place_types`: every place type of each page, with a mark on the primary one. A publish replaces the page's rows in the same transaction, as it does for tags.
- `page_event_categories`: the event categories of each page, replaced in the same way.
- `page_tags` keeps the tags as the author wrote them. Listings join it with `vocabulary`, so an approval or an alias takes effect without a change to any page.
- Renders read the vocabulary from D1 and pass it to the render functions, which stay deterministic.

### Render targets

- New targets: the group listing, the tag index, the event category listings with their index, and listings for the place types that a page names in `otherPlaceTypes`.
- `planRender` renders the listings of every place type, group, event category and tag that a page names before or after an edit.
- A change to the vocabulary renders the listings and indexes that the change touches, and the pages that show the entry's name. A popular entry can appear on hundreds of pages. The change puts its targets in a queue table in D1, in its own transaction. The request renders the first part, and an admin continues with a button. One request thus stays inside the Worker limits, and a failed render leaves its pages in the queue.
- An entry gets a page when pages name it or its description page has text. Otherwise its URL answers 404, and the stored page is deleted.

### Build order

Each step ships with its tests, and the site works after each step.

1. The vocabulary table, the default vocabulary, the seed file and the bootstrap command. Place types and groups move from the configuration to D1, and the group listings and the grouped `/types` index appear. This step is built.
2. Description pages and areas. Storage slugs with a prefix, their editor routes, and wiki links to entries arrive. Groups and place types get description pages. Areas move to the vocabulary, and area pages move to the `areas/` prefix. `areaPath` and the labels stay in the configuration. The `tags/` prefix arrives with step 5. This step is built.
3. The admin pages for areas, groups and place types: names, order, retirement with redirects, and the page that offers new engine defaults. This step is built.
4. More than one place type per place, with the primary one in `place_type` and the others in `other_place_types`. This step is built.
5. Tags as vocabulary: proposed tags, the moderators' admin page, the tag index, aliases, and search that indexes only approved tags. This step is built.
6. The editor helpers: tag suggestions, the place type picker with search words, and suggestions of entry paths in wiki links. This step is built.
7. Event categories as a fifth kind, structured data for the primary place type, and the names of place types and event categories in the search index. This step is built.

Step 2 ships before any instance runs in production. Old revisions cannot change their slug, because revisions are append-only. With no live instance, no history and no links need to move. The Anytown content changes its area links to the full path, and `pnpm reset` loads it fresh. If an instance goes live before step 2, step 2 first needs its own decision on how to keep that instance's area history and links.

Steps 1, 2, 3 and 5 need Opus. They hold the data model, the move of area pages, retirement with redirects, and the review of proposed tags. Steps 4 and 6 follow patterns that already exist, so Sonnet can build them.

## Options we did not take

- The vocabulary in the configuration, with engine defaults and instance overrides. It gives typed checks at build time and review in Git, but each change needs a deploy, and moderators cannot act on their own.
- Description pages that own top-level slugs, as area pages do today. With them, each approved tag reserves a page name, and an approval can collide with an existing page.
- Wiki links with no prefix that fall back to an area or a tag. If no page had the slug, the link led to the entry. A new page with that slug then changes where old links lead.
- Free tags with no managed list. They drift into variants.
- A category tree of any depth, as on Wikipedia. It grew cycles and duplicates, and renaming a category meant an edit to every page in it.
- Several equal place types with no primary one. The label, the group and the structured data then need a rule to pick one.
- A copy of the iD editor's presets as search words. Its terms are uneven for a small list, and a copy brings a license notice.
- Approval of tags by trusted editors. Approval shapes the whole site, so it stays with moderators.
- A separate table for each kind. It repeats the same code four times.
- An empty description page for every new entry. The bootstrap then adds dozens of blank pages to recent changes and search, and their URLs answer 404 while no page names the entry.
- Redirects for retired entries from a query to D1. Readers never touch D1, so the redirect is stored in R2 like a page.
- Groups of tags, such as a heading "Accessibility" over related tags. They help people scan a long list, but they change no listings and no URLs. Tags stay one flat list.

## Consequences

- This record replaces two parts of decision 0006: the list of areas in the configuration, and area pages that own top-level slugs. 0006 has a note that says so.
- `validateConfig` no longer checks place types, and after step 2 it no longer checks areas. The database refuses a slug that breaks the slug rules of core, and a slug that another entry under the same path uses. Entry URLs sit under the path of their kind, so the engine's reserved top-level slugs do not limit them.
- The Git export writes the vocabulary to a file next to the pages, because D1 holds it.
- Each render reads the vocabulary from D1. That is one small query per publish.
- The default slugs become a public contract of the engine, like the configuration keys.
- Moderators gain power over the vocabulary, so how someone becomes a moderator matters more. Today a new account becomes trusted on its own after enough published edits. Only a change in the database makes someone a moderator or an admin. [Decision 0018](0018-roles.md) changed this: admins give the roles in an admin page.

## Later work

- Role management. The site needs a way to grant and remove the moderator and admin roles, and a rule for who gets them. Two models: the host grants roles by hand in an admin page, or editors earn them through points for accepted edits. [Decision 0018](0018-roles.md) chose the first one.
- Event markup for single public events, after event pages hold their dates and their place.
- An optional `wikidata` field on pages, emitted as `sameAs`.
