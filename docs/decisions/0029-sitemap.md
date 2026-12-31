# 0029: The sitemap

Status: Accepted, 2026-12-29

## Situation

Search engines find pages by their links. A new page, or one that few pages link to, can stay unknown for a long time. A [sitemap](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap) lists the addresses of a site and says when they changed.

## Decision

### What it lists

- `GET /sitemap.xml` lists every address that a search engine may index: the home page, the wiki pages, the listings that have pages or a description, the pages of public photos, and the pages of questions that are open or have an answer. The list of open questions is in it if there are any. Listings have their canonical path.
- It leaves out pages with `noindex`, missing pages, search, former paths that redirect, and whatever waits, was hidden or was removed.
- An index such as `/types` is in it only if it lists something. An empty one says nothing, and a new site may not have stored it yet.
- `sitemapEntries` in core decides which listings exist, by the rules of `renderTarget`. A test of the server compares the list with what the site answers with 200 and no `noindex`.

### Dates

- A wiki page has `lastmod`, the time when its last edit was published.
- Listings, the home page and the pages of photos and questions have none. A listing also changes when a page leaves it, and the page of a photo when the pages that show it change, and nothing records when. The page of a question changes with every answer and with the title of its page. Google uses `lastmod` only if it's [accurate](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap).
- It has no `changefreq` and no `priority`, because Google ignores them.

### When it's made

- The Worker makes it from the database when someone asks. It isn't a stored page, so a publish renders nothing more.
- The edge keeps it for an hour under `/sitemap.xml`, which no page can have, because no slug has a dot. Nothing purges it. So a new page can be missing for an hour, and a removed one can still be listed, which does no harm because its address already answers 404 or says `noindex`.
- Browsers and other caches ask again each time.
- One file can have 50,000 addresses and 50 MB. The server reads at most that many and logs a warning if a site has more. The addresses are short enough that the count is what limits. We left out an index of several files until a site needs one.

### Who gets it

- The [limit on reading](0028-limits-by-location.md) covers it like any other route, so a reader who is refused gets no list, and a named search engine does.
- The `robots.txt` that the engine makes names it, if it names at least one search engine. A site with a static `robots.txt` adds the line itself. A site with neither can give the address to a search engine in its console.

## Options we did not take

- A stored target like the other pages. Almost every publish would render it again, for a file that only search engines read.
- A date for a listing from its newest page. It would be wrong after a page leaves the listing.

## Consequences

- Making it reads one row for each wiki page, public photo and question, at most once an hour in each place of the edge.
