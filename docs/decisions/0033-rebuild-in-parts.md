# 0033: An admin rebuilds the site in parts

Status: Accepted, 2026-12-31

## Situation

After a new theme, a new engine version, a change to the configuration or a restore, every stored page has to be rendered again. `rebuildAll` does that in one call, and only the local scripts called it. A deployed site had no way to do it, and a site that was restored into an empty bucket had no pages at all.

One request can't do the work for a large site. A Worker on the Paid plan can make 10,000 calls to D1 and R2 per request, 1,000 of them to the Cache API, and work after an answer ends after 30 seconds.

## Decision

### A button, and the render queue

An admin presses a button at `/admin/update-pages`. The press writes one row in `site_rebuild` and one in the audit log. `continueRebuild` then does the work in steps, and the row holds the current one:

1. `queue`: raises the site version above every stored page, and puts every target in `render_queue`. The targets and the new step are one transaction.
2. `pages`: renders the queued pages in parts.
3. `search`: writes the rows of the search index again, in parts.
4. `remove`: removes the stored pages that have a lower version than the rebuild and are not in the queue. They have no source anymore.

`rebuildAll` stays for local scripts and uses the same functions for each step. A test compares the pages of both.

The rebuild starts right after the press, in the same request, which is enough for a small site. A cron trigger that runs every minute goes on with the rest (`REBUILD_CRON`). Without a rebuild it makes one query and ends. The hourly job goes on with a rebuild too, so an instance without the new trigger only needs longer.

### Pages of a rebuild have a mark

A page that only the rebuild asked for has `rebuild = 1` in the queue. Publishes and the hourly job leave these pages alone, so an edit never waits behind them. The mark stays over retries and a second press. It goes when a change asks for the page, which then waits like any other, or when the page is done. A new rebuild first clears the marked rows of an earlier one, because they can name pages that the site doesn't have anymore.

The step `pages` ends when every marked page had its first attempt, so a page that always fails doesn't hold up the rebuild. It waits for first attempts that are still running, because nothing may be in flight when the last step looks for pages without a source. The pages that failed keep their mark after the end, and the trigger tries them again with the usual pauses, after any edits. The admin page counts them, also while a request renders them.

### An outage doesn't count as an attempt

`R2HtmlStore` counts storage as down after several failed writes in a row. A part with fewer pages can't reach that number. So if a part has failed writes and no successful one, the rebuild writes the page `/offline`, which needs no data. If that fails too, storage is down. The run then stops, and the failed pages go back to the queue as untried. The last step follows the same rule, so a rebuild never ends because of an outage.

### One purge for the pages of a run

Zones on the Free plan can purge 5 times per minute, with a reserve of 25. A run purges once for all the pages that it rendered and at most once more for those that it removed, which leaves room for edits. The `html` tag covers them all. This also empties the edge of pages that didn't change yet, and the next reader gets those from R2. Nothing is purged if nothing was stored or removed. If the purge fails, the pages stay in the queue, and their next attempt purges the same tag.

The purge comes in each run and not once at the end of the rebuild, because pages from before a deploy name a stylesheet that the new version may not have.

The Cache API of the data center has no tags, so it needs one call for each page, and one for each file of a photo that isn't public anymore. All steps of a run share one budget of calls, below the limit of Workers.

### Why nothing goes back or gets lost

The rules of [decision 0016](0016-render-order.md) hold, because the rebuild writes pages only through the queue and `HtmlStore`:

- A publish during the rebuild has a higher version, so the rebuild can't replace or remove its pages.
- Each step is safe to run twice. It ends with an update that names the run and the step, so of two requests only one moves the rebuild on.
- A page leaves the queue only after it was rendered and purged. If a Worker stops, the pages that it held are free again after five minutes.
- A second press starts from the beginning with a new version. The form names the run that the admin saw, so a form that comes twice starts only one.

### A reminder

The row holds a hash of the configuration and of the asset names that stored pages show. If it differs from the current one, `/admin` reminds admins to update all pages. It can't notice new templates in the engine or a restore, and it knows nothing before the first rebuild, so the guide still says when to press the button.

### No rebuild without the stylesheet

Pages take the name of the stylesheet from `assets/manifest.json`. If a site has that file but the Worker can't read it, a rebuild would store every page without a design. The run then does nothing, logs why and leaves the work to the next one. The button says that nothing happened.

### How long it takes

We measured local sites whose pages have about 4,000 characters, on a machine that was busy with other work. With 100 pages, the work right after the press was enough. With 2,000, each run rendered 300 to 500 pages, and the search index took another four runs, because its text comes from parsing every page again. That makes about ten minutes. Each page took about six calls to D1, two to R2 and one to the Cache API, so time limits a run before the number of calls does.

A run starts no new part after 20 seconds (15 after the press). Nearly all of the time is CPU time, and a job has 30 seconds of it. If a run is stopped anyway, the pages that it held follow five minutes later.

## Limits we looked up

On 2026-12-31, and not tried in production:

- [Workers](https://developers.cloudflare.com/workers/platform/limits/): 10,000 subrequests per request and 1,000 calls to the Cache API, 30 seconds for `waitUntil`, 15 minutes for a scheduled run. The CPU time is 30 seconds by default for requests and for triggers that run more often than once an hour. Memory is 128 MB.
- [D1](https://developers.cloudflare.com/d1/platform/limits/): a batch counts as one query, a value has at most 2 MB, and a result at most 50 MB. The search index is therefore read in parts, also by `rebuildAll`.
- [Purges](https://developers.cloudflare.com/cache/how-to/purge-cache/): the limits above for Free. Pro has 5 per second.

## Options we did not take

- Cloudflare Queues, Workflows or a Durable Object with an alarm. They fit this kind of work, but each instance would need another resource for something that happens a few times a year, and the render queue already has the retries and the order.
- Only the hourly job. 2,000 pages would take about eight hours.
- The page for admins does a part each time it's loaded. A GET would then change data, and the work would stop when the admin closes the page.
- A rebuild that starts on its own after a deploy. The Worker can't tell when the old version has stopped answering, and a deploy that changes no page would render all of them.

## Consequences

- It works for a site with up to about 10,000 pages, which takes about 45 minutes at the speed above. The steps that handle all pages at once aren't the limit: with 30,000, each took a few seconds. The limit is the listings, because they have no pages of results. With 30,000 pages that share a tag, the listing of the tag had 7 MB. A site of that size needs pages of results first.
- The queue has an index for the order in which requests take pages, because a rebuild puts every page of the site in it.
- An instance adds the trigger `* * * * *` to `wrangler.jsonc`.
- A change that adds something to stored pages needs nothing new here, as long as `allTargets` has the page.
- A new kind of work in a rebuild goes into both `rebuildAll` and `continueRebuild`.
