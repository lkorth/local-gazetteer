# 0032: Backups use Cloudflare's own features

Status: Accepted, 2026-12-31

## Situation

A site needs a way back from damage to its database, photos and configuration. The maintainer decided that the engine gets no backup code where configuration is enough.

## Decision

The engine has no backup code. [Backups](../backups.md) tells the person who runs a site what Cloudflare protects and which commands to run.

What Cloudflare covers:

- The database: [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) for 30 days on the Paid plan, and [undelete](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/undelete/) for 7 days after a deletion.
- Files: [durability](https://developers.cloudflare.com/r2/reference/durability/) against hardware failure only.

What it doesn't cover, and what the guide does about it:

- A deleted or overwritten file in R2, a lost account, and damage older than Time Travel. Someone copies the database and the photos outside Cloudflare once a month.
- Cloudflare's export refuses a database with full-text search tables. The guide exports the data of the tables that the database lists, and loads it over a schema made by the migrations. If Cloudflare refuses that export too, the guide reads the tables with normal queries.

The site's bucket gets no [bucket lock](https://developers.cloudflare.com/r2/buckets/bucket-locks/). A lock would stop the deletion that [decision 0024](0024-photos.md) promises, and the site replaces and removes pages in the same bucket. The copy outside Cloudflare follows deletions and keeps removed files for 30 days. After files are copied back, the guide has the scheduled job remove those of deleted photos.

## Options we did not take

- A nightly job that writes to a second bucket with a lock. It's code to keep up to date, and the second bucket is in the same account.
- A page at `/admin` that shows the backups and offers a download. A download holds every email address and all hidden text.
- A restore command. The guide's commands build the same file, but they're long, and a tested script would be easier to trust.

## Consequences

- The copy outside Cloudflare depends on someone remembering it, so losing the account loses up to a month of changes, or more if someone forgets.
- D1 limits the length of a statement, so an export with a page text near 100,000 bytes can't be loaded. Edits have a lower limit for that reason, but versions from before that limit can be longer.
- A restore needs a full rebuild, which an admin starts on the site ([decision 0033](0033-rebuild-in-parts.md)).
- The export and the load have only run against a local database.
