# 0016: A stored page never goes back to an older state

Status: Accepted, 2026-12-24

## Situation

A publish renders its pages from D1 and writes them to R2 inside the author's request. Many publishes write the same pages: the home page, recent changes and the listings. Nothing ordered these writes, so the slower of two publishes could store a home page without the other edit. It stayed wrong until another publish wrote it again. The same happened to two edits of one page, and to a `rebuildAll` while someone published.

Two other problems belong to the same path:

- A reader's request could store a page in the edge cache after a publish replaced and purged that page. The old copy then stayed for up to 24 hours.
- If a render failed after the edit was stored, the author got an error although the edit was live. The page stayed old until someone ran `rebuildAll`.

## Decision

### Every stored page has a version

- D1 holds one number, the site version. Triggers on `pages` and `vocabulary` raise it, so every publish and every vocabulary change does so in its own transaction, and no code can forget to.
- A render reads the number before it reads anything else, and stores it with the page. The page can hold newer data than its version says, but never older data.
- A write replaces a stored page only if that page has no higher version. An equal version may be replaced.

After every change, each page that it made stale is either rendered with a version at least as high as the change, or in the queue. The stored copy with the highest version wins, so it holds every change. For a moment, a page can still show an edit and then lose it again: a render with a low version can read an edit that commits meanwhile, and another one with a higher version, but older data, can replace it. This ends when the publish of that edit writes the page itself.

### The check and the write are one step

R2 has conditional writes. `R2HtmlStore` reads the version of the stored copy with `head`, and then writes with `onlyIf` and the ETag of that copy, or with `If-None-Match: *` if there was none. If the condition fails, it starts again at once, because the other write can already hold everything. If R2 refuses the write, it waits longer than the one second for which R2 limits writes to a key.

A request with many pages must not wait for each of them while R2 is down. After six writes in a row that gave up, the store refuses the others of the same request without a call to R2.

The ETag of R2 is a hash of the body alone. When an edit is undone, the page has its earlier text and its earlier ETag again. A slow write that read the earlier copy would then pass the check and replace the newer one. So the stored body ends with a line that holds the version, and `get` takes the line off.

### A removed page leaves a mark

R2 cannot delete on a condition. A slow request could delete a page that a newer publish wrote, or write an old page back after a delete. So nothing is ever deleted. A removal writes an object with no text, a version and a `removed` flag, under the same rule as any other write, and the read path treats it as missing. The marks stay for good, because a delete of an old mark has the same race. There is at most one for each path that ever had a page, so they cost next to nothing.

### `rebuildAll` raises the version first

`rebuildAll` raises the site version above its own value and above every stored version. It then replaces every page from before it, for example one rendered with the old configuration, and it never replaces the page of a publish that commits later. It reads the page list after the version. A page that is not in the list is thus newer than the rebuild, and the rebuild cannot remove it.

This also covers a restore of D1. The database then has a lower site version than the stored pages, and without this step every publish would lose to them. A publish that loses to a page with a higher version than the database raises the version too. The pages in the queue get the new version in the same transaction, so no request that already renders with a lower one can take its pages off. No request holds a page any longer either, and a first attempt that was lost this way does not count. This covers the pages of that publish and of others at the same time. It is only a safety net. A restore needs a `rebuildAll`, because a publish cannot recognize a stored page from the lost time once the database has passed its version.

If a page fails, or cannot be removed, `rebuildAll` queues it and then clears the rest of the queue in one transaction. If the purge fails, it queues every page and takes nothing off the queue, because the edge can still hold a page that an earlier request removed.

### The transaction queues the renders

A publish puts its targets in `render_queue` in the transaction that stores the edit, and takes them off after it rendered and purged them. The queue existed for changes to the vocabulary. So nothing is lost if the Worker stops between the commit and the renders, which leaves no error to catch.

The list of targets must be complete at that moment. It follows from the vocabulary and from the links to a new page, and both can change while the request works it out. So the request reads the site version first, and the transaction fails if the site has another version by then. The request then works out the list again. The same goes for a change to the vocabulary, whose list follows from the pages. The transaction returns the site version that it left, and the publish renders with this one.

This costs a second request to D1 per publish, for the delete, and a few written rows per target. A publish has between 5 and 15 targets, and D1 includes millions of written rows per month, so the cost does not matter.

- The next publish renders a small part of the queue after its answer. A scheduled job renders a larger part once an hour. An admin can also render the next part with a button.
- A request takes pages from the queue with one `UPDATE` that also sets the time of the next attempt. Two requests at once get different pages. If a page is rendered twice anyway, the versions keep the result right.
- An attempt counts when it starts, so a page that stops the Worker counts too. Pages past the limit of a request count as never tried. The first retry comes with the next publish or job. After the second attempt the wait is ten minutes, and it doubles with each further one, up to a day. Pages with fewer attempts go first.
- A page that the store refused without a call to R2 was not tried, so its attempt does not count. Otherwise a few pages that always fail would hold back the pages that a request takes with them.
- A page whose purge failed stays in the queue as well.

One rule decides when a page leaves the queue: every page that a request takes off was queued before the request read its version. Each row therefore holds the site version of the moment it was queued, and the delete only matches rows whose version is not higher than the one of the render. The id of the change that vocabulary changes used before could not say this, because a slow request can queue a page again under its own id and then lose to a newer copy.

### A new title is a change of its own

When an entry gets a new name, its description page gets that name as its title, in a revision of its own. This revision queues its pages like any other edit. The rows of the vocabulary change are not enough, because a publish in between can render those pages with the old title and take them off.

The change of the entry and the new title are two transactions, and a request can stop between them. So `renderQueued` looks for titles that differ from the names each time, also with an empty queue.

A slow request must not write an old name back. The check that a description page has the name of an active entry therefore runs again with the vocabulary that the transaction is planned from. An edit or an approval that fails this check stores nothing, and the author gets the form back with the text and the current name. If someone else changed the page as well, the answer is a conflict, but only while the entry is in use. Nobody can save the page of a retired entry.

### The author sees a success

The edit is live after the transaction, so the answer is a success. If pages have to wait, the author and the reviewer read that some pages will update within about an hour. The JSON API answers 200 with the storage keys of these pages in `waiting`.

### The edge copy is checked after it is written

After a reader's request stores a page at the edge, it asks R2 if the page is still the current one, and deletes the edge copy if not. If the delete fails, it tries once more. The order closes the gap. If R2 has not changed at the time of the check, a later publish purges after the copy was written, and that removes it. The check costs one `head` request for each miss of the edge cache, and the reader does not wait for it.

This works for both purgers. The Cache API holds a copy only in the data center of the request, so the request that wrote an old copy can also delete it there. A purge through the Cloudflare API reaches every data center.

We accept one gap. If the Worker stops between the write and the check, or if both deletes fail, an old copy can stay in that data center until it expires, which takes up to a day. The next purge of the page that reaches this data center also removes it. A row in the queue for each miss of the edge cache would close the gap, but every such read would then write to D1.

## What we verified

In local workerd, with tests:

- `onlyIf` with `etagMatches` and with `If-None-Match: *` refuses a write by returning null. Of many conditional writes at once, exactly one wins.
- The ETag depends on the body alone. Without the version line, the test with an edit and its undo fails.
- Every race above, by stopping one request in the middle. The tests of overlapping publishes, of `rebuildAll` and of the slow reader failed before the change.
- The rules together, with several requests at once in a random order, with random failures and Workers that stop halfway ([testing.md](../testing.md)).
- The scheduled handler runs in `wrangler dev` through `/cdn-cgi/local/scheduled`. Wrangler does not start it on its own.

Only read in Cloudflare's documentation on 2026-12-24, and not tried in production:

- R2 is strongly consistent. The condition of a write is evaluated when the write commits, and competing conditional writes to a key are serialized ([conditional operations](https://developers.cloudflare.com/r2/api/s3/conditional-operations/), [consistency](https://developers.cloudflare.com/r2/reference/consistency/)). The first page describes the S3 API. The [Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/) says that a failed condition returns null and stores nothing, and that `onlyIf` takes conditional headers. We assume that both APIs commit in the same way.
- R2 takes one write per second to a key and answers others with error 429 ([limits](https://developers.cloudflare.com/r2/platform/limits/)). Local workerd has no such limit. The store waits at least 1.1 and 2.2 seconds before two more tries, and then the page goes to the queue.
- A Worker on the Paid plan has 10,000 subrequests per request, 30 seconds for work after the answer, and 15 minutes for a scheduled run ([limits](https://developers.cloudflare.com/workers/platform/limits/)).
- The Cache API does not copy entries to other data centers ([Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)). Purge by tag for its entries is still unproven ([decision 0003](0003-cache-busting.md)).

## Options we did not take

- One Durable Object that runs every render. The order is simple, but every render of the site waits in one line, and a full rebuild blocks every edit.
- A Durable Object that collects stale pages and renders each once. This saves work when edits are frequent, but it does not order writes by itself. It can come later, on top of the versions.
- Cloudflare Queues. They deliver at least once and in no fixed order, so they need the versions too.
- The time of the last publish as the version. The clocks of two Workers can disagree.
- `uploadedBefore` in the condition, in place of the version in the body. It compares times, and two writes can have the same one.
- A second purge a few seconds after each publish, for the edge cache. A slower reader still wins against it, and plans limit the number of purges.
- A look for stale pages after the transaction, in place of the check inside it. If the Worker stops before that look, those pages stay old, and nobody knows about them.
- A lowest valid version next to the site version, for a restored database. New versions for the queued pages have the same effect with one rule less.
- Rendering without the queue, and adding only failed pages to it. A Worker that stops halfway then leaves old pages that nobody knows about.

## Consequences

- Each stored page costs one more R2 request, the `head` before the write.
- Files under `html/` in R2 end with a version line. Read them through `R2HtmlStore`.
- An instance needs a cron trigger in `wrangler.jsonc`. Without one, pages wait for the next publish.
- Pages from before this change have no version and count as the oldest. A Worker from before this change does not look at versions. While it still runs during the first deploy, it can replace a newer page, so that deploy needs a `rebuildAll`.
- A publish works out its pages again each time another change goes live in between. After 20 times it refuses the edit, and the author gets the form back.
- Renders must read D1 without read replication, or with a session that starts at the primary. A replica can lag behind the version that the render read.
- If pages start to show data from another table, that table needs a trigger that raises the site version.
