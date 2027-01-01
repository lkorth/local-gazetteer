# Backups

For the person who runs a site on Cloudflare. The engine has no backup code of its own ([decision 0032](decisions/0032-backups.md)).

Run the commands in the folder of the instance (`apps/example` in this repository). They use `jq`, and [`rclone`](https://developers.cloudflare.com/r2/examples/rclone/) for files. Set these first in every new terminal, with your own bucket name and folder:

```sh
export WRANGLER_HIDE_BANNER=true
BUCKET=anytown-gazetteer-content
BACKUP=$HOME/gazetteer-backup
target=(--remote)
```

## What's protected without setting anything up

| What                 | Protected by                                                                                                                                    | Not protected against                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A bad edit           | The history of the page                                                                                                                         |                                                                                                  |
| The database         | [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/): any minute of the last 30 days on the Workers Paid plan (7 on Free) | Older damage, a lost account                                                                     |
| A deleted database   | [Undelete](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/undelete/), for 7 days                              | Anything after those 7 days                                                                      |
| Photos and map tiles | R2 [survives hardware failures](https://developers.cloudflare.com/r2/reference/durability/)                                                     | Deletion. [A deleted file is gone](https://developers.cloudflare.com/r2/objects/delete-objects/) |
| Rendered pages       | A [full rebuild](deploying.md#full-rebuild) makes them from the database                                                                        |                                                                                                  |

Cloudflare has no scheduled export of D1 that works without code (its [example](https://developers.cloudflare.com/workflows/examples/backup-d1/) is a Worker), and R2 has no object versions and no replication to a second bucket. [Super Slurper](https://developers.cloudflare.com/r2/data-migration/super-slurper/) copies a bucket once, [Sippy](https://developers.cloudflare.com/r2/data-migration/sippy/) only copies into R2 from other providers, [lifecycle rules](https://developers.cloudflare.com/r2/buckets/object-lifecycles/) only expire files or change their storage class, and [event notifications](https://developers.cloudflare.com/r2/buckets/event-notifications/) need code to act on them. So a copy that survives a deletion or the loss of the account is something you make yourself.

## Set up once

- Keep the instance in Git and push it somewhere outside Cloudflare. That covers the configuration, theme, vocabulary seed, content and `wrangler.jsonc`, which has the database id.
- Put the secrets in a password manager: `CF_PURGE_TOKEN`, `CF_ZONE_ID` and the mailer's key. Cloudflare doesn't show them again (`pnpm exec wrangler secret list` shows only their names). If one is lost, create a new token or key and set it again.
- Turn on two-factor login for the Cloudflare account and store the [recovery codes](https://developers.cloudflare.com/fundamentals/user-profiles/account-recovery/). Limit who can sign in to it.
- Create an [R2 API token](https://developers.cloudflare.com/r2/api/tokens/) with "Object Read only" for the site's bucket, and add it to `rclone` (`rclone config file` shows where):

  ```toml
  [r2]
  type = s3
  provider = Cloudflare
  access_key_id = <access key id>
  secret_access_key = <secret access key>
  endpoint = https://<account id>.r2.cloudflarestorage.com
  acl = private
  no_check_bucket = true
  ```

Don't add a [bucket lock](https://developers.cloudflare.com/r2/buckets/bucket-locks/) to the site's bucket. A locked file can't be deleted or replaced. A lock on the whole bucket stops the site from replacing pages and removing old secrets. A lock on `media-originals/` or `media/` breaks the promise that a deleted photo is gone ([decision 0024](decisions/0024-photos.md)): the scheduled job keeps trying to delete the files, and the site keeps saying that files remain.

## Once a month

Make a copy outside Cloudflare. It's the only thing that helps if the account is gone, if a file was deleted by mistake, or if damage is older than Time Travel.

It holds personal data: email addresses, passkeys (public keys), the audit log, rejected and hidden text, open and recently closed reports from readers, and photos that never became public. Keep it on an encrypted disk that only you can read.

### The database

Cloudflare's export [refuses a database with full-text search tables](https://developers.cloudflare.com/d1/best-practices/import-export-data/), and the [dump that includes them](https://developers.cloudflare.com/changelog/post/2026-11-12-d1-export-virtual-tables/) can't be loaded into D1. So export the data of the other tables. The block asks the database for their names, so tables from new migrations are included. It leaves out sessions, sign-in links and other short-lived rows. The export [blocks other database requests](https://developers.cloudflare.com/d1/best-practices/import-export-data/) while it runs, so pick a quiet hour.

```sh
(
set -euo pipefail
: "${BACKUP:?}" "${target:?}"
q() {
  out=$(pnpm --silent exec wrangler d1 execute DB "${target[@]}" --json --command "$1" | jq -r '.[0].results[].line') || exit 1
  [ -n "$out" ] || { echo "No result for: $1" >&2; exit 1; }
  printf '%s\n' "$out"
}
day=$(date +%F)
file="$BACKUP/db/$day.sql"
mkdir -p "$BACKUP/db"
: > "$file.part"
tables=$(q "SELECT '--table ' || name AS line FROM sqlite_master AS t
  WHERE type = 'table' AND name NOT LIKE 'sqlite%' AND substr(name, 1, 3) <> '_cf'
    AND name NOT IN ('sessions', 'email_tokens', 'passkey_challenges', 'rate_limits', 'render_queue')
    AND NOT EXISTS (SELECT 1 FROM sqlite_master AS v WHERE v.sql LIKE 'CREATE VIRTUAL%'
      AND (t.name = v.name OR substr(t.name, 1, length(v.name) + 1) = v.name || '_'))")
migration=$(q "SELECT name AS line FROM d1_migrations ORDER BY id DESC LIMIT 1")
pnpm exec wrangler d1 export DB "${target[@]}" --no-schema --output "$file.part" $(printf '%s\n' "$tables")
[ -s "$file.part" ]
mv "$file.part" "$file"
printf '%s\n' "$migration" > "$BACKUP/db/$day.migration"
git log -1 --format=%H > "$BACKUP/db/$day.commit"
LC_ALL=C awk 'length($0) > 100000 { long = 1 } END { if (long) print "WARNING: a line is over 100,000 bytes, so D1 will refuse to load this export" }' "$file"
echo "Exported to $file"
)
```

It's done only if the last line says `Exported to`. The two files next to the export record the last migration of the database and your checkout of the instance. Make sure that checkout is the deployed one. If the engine is a separate checkout, record its commit too. The warning is about D1's [limit on the length of a statement](https://developers.cloudflare.com/d1/platform/limits/). A page can't get that long anymore, but [older versions can be longer](deploying.md#after-a-deploy).

#### If Cloudflare refuses the export

This reads each table with normal queries, in parts to stay under the [limit on a result](https://developers.cloudflare.com/d1/platform/limits/), and writes the same files. Run it when nobody is editing, because the tables aren't read at one moment.

```sh
(
set -euo pipefail
: "${BACKUP:?}" "${target:?}"
r() { pnpm --silent exec wrangler d1 execute DB "${target[@]}" --json --command "$1" | jq -r '.[0].results[].line'; }
q() {
  out=$(r "$1") || exit 1
  [ -n "$out" ] || { echo "No result for: $1" >&2; exit 1; }
  printf '%s\n' "$out"
}
day=$(date +%F)
file="$BACKUP/db/$day.sql"
mkdir -p "$BACKUP/db"
: > "$file.part"
tables=$(q "SELECT name AS line FROM sqlite_master AS t
  WHERE type = 'table' AND name NOT LIKE 'sqlite%' AND substr(name, 1, 3) <> '_cf'
    AND name NOT IN ('sessions', 'email_tokens', 'passkey_challenges', 'rate_limits', 'render_queue')
    AND NOT EXISTS (SELECT 1 FROM sqlite_master AS v WHERE v.sql LIKE 'CREATE VIRTUAL%'
      AND (t.name = v.name OR substr(t.name, 1, length(v.name) + 1) = v.name || '_'))")
for table in $(printf '%s\n' "$tables"); do
  columns=$(q "SELECT group_concat('\"' || name || '\"') AS line FROM pragma_table_xinfo('$table') WHERE hidden = 0")
  values=$(q "SELECT group_concat('quote(\"' || name || '\")', ' || '','' || ') AS line FROM pragma_table_xinfo('$table') WHERE hidden = 0")
  offset=0
  while :; do
    rows=$(r "SELECT 'INSERT INTO \"$table\" ($columns) VALUES (' || $values || ');' AS line FROM \"$table\" ORDER BY $columns LIMIT 100 OFFSET $offset")
    [ -n "$rows" ] || break
    printf '%s\n' "$rows" >> "$file.part"
    offset=$((offset + 100))
  done
done
migration=$(q "SELECT name AS line FROM d1_migrations ORDER BY id DESC LIMIT 1")
mv "$file.part" "$file"
printf '%s\n' "$migration" > "$BACKUP/db/$day.migration"
git log -1 --format=%H > "$BACKUP/db/$day.commit"
echo "Exported to $file"
)
```

### Photos and map tiles

```sh
(
set -euo pipefail
: "${BUCKET:?}" "${BACKUP:?}"
day=$(date +%F)
for dir in media-originals media map; do
  rclone sync "r2:$BUCKET/$dir" "$BACKUP/files/$dir" --backup-dir "$BACKUP/removed/$day/$dir"
done
)
```

`sync` makes the copy match the bucket. Files that left the bucket move to `removed/<date>`. Delete the folders in `removed/` that are older than 30 days, so that deleted photos don't stay forever. Look into the newest one first: many files there can mean that something deleted them by mistake.

Delete database exports after six months. They still have the words that people removed since.

A site that wants automatic backups can add a scheduled job in its own repository.

## Before an engine update or a migration

Write down the current bookmark and the commit you're running:

```sh
pnpm exec wrangler d1 time-travel info DB
git log -1 --format=%H
```

To go back, restore that bookmark as below, check out that commit, run `pnpm install --frozen-lockfile` and then `pnpm run deploy`. Restore first: a deploy of the new code would apply the migration again. Between the two steps, parts of the site that need the migration fail.

## When something goes wrong

| What happened                                                | What to do                                                                |
| ------------------------------------------------------------ | ------------------------------------------------------------------------- |
| Someone damaged a page                                       | Restore an earlier version from its history                               |
| A migration or script damaged the data                       | [Time Travel](#go-back-in-time)                                           |
| The database was deleted                                     | [Undelete it](#undelete-the-database) within 7 days                       |
| The damage is older than Time Travel, or the account is gone | [Load an export](#load-an-export-into-a-new-database) into a new database |
| Photos or map tiles are missing                              | [Copy them back](#copy-files-back)                                        |
| A local site is damaged                                      | [Put the copied folder back](#a-local-site)                               |

### Go back in time

A restore overwrites the database, including everything people did since that moment. First save what you'll have to repeat (change the time):

```sh
(
set -euo pipefail
mkdir -p "${BACKUP:?}"
pnpm --silent exec wrangler d1 execute DB --remote --json --command "SELECT l.created_at, u.display_name, l.action, l.target, l.detail FROM audit_log AS l JOIN users AS u ON u.id = l.actor_id WHERE l.created_at > '2026-12-30T08:00:00Z' ORDER BY l.created_at" > "$BACKUP/since-then.json"
jq -e '.[0].success' "$BACKUP/since-then.json" > /dev/null
echo "Saved"
)
```

After it says `Saved`, find the bookmark for the minute before the damage, in UTC, and restore it:

```sh
pnpm exec wrangler d1 time-travel info DB --timestamp="2026-12-30T08:00:00Z"
pnpm exec wrangler d1 time-travel restore DB --bookmark=<bookmark>
```

The restore prints the bookmark from before it. Restore that one to undo. You can restore [10 times in 10 minutes](https://developers.cloudflare.com/d1/platform/limits/). Then continue with [After a restore](#after-a-restore).

### Undelete the database

Set the account id, the database id from `wrangler.jsonc` and an API token with D1 Write:

```sh
curl --fail-with-body -X POST "https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID:?}/d1/database/${DATABASE_ID:?}/undelete" \
  -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN:?}"
```

The answer has to say `"success": true`. Afterwards, Time Travel [can't go back to before the undelete](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/undelete/).

### Load an export into a new database

1. Check out the commit recorded next to the export, and run `pnpm install --frozen-lockfile`.
2. Create a database with a new name (`pnpm exec wrangler d1 create <name>`), and put its name and id in `wrangler.jsonc`. In a new account, follow [Deploying](deploying.md) for the bucket, zone, token, secrets and domain too, but don't load content.
3. Set `day` to the date of the export, and run the block. It creates the tables and stops unless the new database has the export's last migration and no pages. Then it drops the triggers, deletes the rows that the migrations added, loads the export, puts the triggers back and rebuilds the search index.

   ```sh
   day=2026-12-31
   ```

   ```sh
   (
   set -euo pipefail
   : "${BACKUP:?}" "${target:?}" "${day:?}"
   d1() { pnpm --silent exec wrangler d1 execute DB "${target[@]}" "$@"; }
   q() {
     out=$(d1 --json --command "$1" | jq -r '.[0].results[].line') || exit 1
     [ -n "$out" ] || { echo "No result for: $1" >&2; exit 1; }
     printf '%s\n' "$out"
   }
   export_file="$BACKUP/db/$day.sql"
   [ -s "$export_file" ] || { echo "No export at $export_file" >&2; exit 1; }
   pnpm exec wrangler d1 migrations apply DB "${target[@]}"
   migration=$(q "SELECT name AS line FROM d1_migrations ORDER BY id DESC LIMIT 1")
   [ "$migration" = "$(cat "$BACKUP/db/$day.migration")" ] || { echo "Wrong version: this checkout ends at $migration" >&2; exit 1; }
   [ "$(q "SELECT COUNT(*) AS line FROM pages")" = 0 ] || { echo "This database isn't empty" >&2; exit 1; }
   real="FROM sqlite_master AS t WHERE type = 'table' AND name NOT LIKE 'sqlite%' AND substr(name, 1, 3) <> '_cf'
     AND NOT EXISTS (SELECT 1 FROM sqlite_master AS v WHERE v.sql LIKE 'CREATE VIRTUAL%'
       AND (t.name = v.name OR substr(t.name, 1, length(v.name) + 1) = v.name || '_'))"
   drop=$(q "SELECT 'DROP TRIGGER ' || name || ';' AS line FROM sqlite_master WHERE type = 'trigger'")
   empty=$(q "SELECT 'DELETE FROM ' || name || ';' AS line $real")
   create=$(q "SELECT sql || ';' AS line FROM sqlite_master WHERE type = 'trigger'")
   index=$(q "SELECT 'INSERT INTO ' || name || ' (' || name || ') VALUES (''rebuild'');' AS line FROM sqlite_master WHERE sql LIKE 'CREATE VIRTUAL%'")
   triggers=$(q "SELECT COUNT(*) AS line FROM sqlite_master WHERE type = 'trigger'")
   {
     printf '%s\n' 'PRAGMA defer_foreign_keys=TRUE;' "$drop" "$empty"
     cat "$export_file"
     printf '\n%s\n' "$create" "$index"
   } > "$BACKUP/restore.sql"
   d1 --file "$BACKUP/restore.sql"
   broken=$(d1 --json --command "PRAGMA foreign_key_check" | jq '.[0].results | length')
   [ "$broken" = 0 ] || { echo "FAILED: $broken broken references" >&2; exit 1; }
   q "SELECT CASE WHEN (SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger') = $triggers
       AND (SELECT COUNT(*) FROM pages) > 0 AND (SELECT COUNT(*) FROM users) > 1
       AND (SELECT COUNT(*) FROM page_search_docsize) = (SELECT COUNT(*) FROM search_documents)
       AND EXISTS (SELECT 1 FROM page_search WHERE page_search MATCH (SELECT '\"' || replace(title, '\"', '') || '\"' FROM search_documents LIMIT 1))
     THEN 'LOADED: ' || (SELECT COUNT(*) FROM pages) || ' pages, ' || (SELECT COUNT(*) FROM users) || ' users, $triggers triggers'
     ELSE 'FAILED: check triggers, rows and search' END AS line"
   rm "$BACKUP/restore.sql"
   )
   ```

   A good run ends with `LOADED:` and numbers of pages and users that look right. With anything else, don't use that database: fix the cause and start again with another new one. `$BACKUP/restore.sql` stays for a look, and holds personal data.

4. Check out the version you want to run. Git won't switch while `wrangler.jsonc` has your change, so run `git restore wrangler.jsonc` first and make the change again after. Then run `pnpm install --frozen-lockfile` and `pnpm run deploy`, which applies any newer migrations. Commit `wrangler.jsonc`.
5. Continue with [After a restore](#after-a-restore).

Passkeys keep working if the site has the same host name.

### Copy files back

Do this after you've repeated the deletions of photos (step 4 of [After a restore](#after-a-restore)). Create a second `rclone` remote, `r2-restore`, with a temporary "Object Read & Write" token, and delete the token when you're done.

```sh
(
set -euo pipefail
rclone copy "${BACKUP:?}/files" "r2-restore:${BUCKET:?}" --ignore-existing
pnpm exec wrangler d1 execute DB --remote --command "INSERT OR REPLACE INTO photo_cleanup (photo_id, due_at) SELECT id, 0 FROM photos WHERE status = 'deleted'"
)
```

The copy can hold photos that were deleted after it was made. The site never shows a deleted photo, and the second command has the scheduled job remove the files of every deleted photo. It takes 50 an hour. It's finished when `SELECT COUNT(*) FROM photo_cleanup` gives 0.

If you loaded an export, the database doesn't know about deletions after it. A folder in `removed/` that's newer than the export shows files that left the bucket since, so delete those photos on the site if people meant them to go.

A file that was deleted by mistake may only be in `removed/<date>`. Copy that one photo, never a whole dated folder, because the rest of it was deleted on purpose:

```sh
date=2026-12-31
id=<photo id>
rclone copy "${BACKUP:?}/removed/${date:?}/media/${id:?}" "r2-restore:${BUCKET:?}/media/${id:?}"
rclone copyto "${BACKUP:?}/removed/${date:?}/media-originals/${id:?}" "r2-restore:${BUCKET:?}/media-originals/${id:?}"
```

A bucket can only be deleted [when it's empty](https://developers.cloudflare.com/changelog/product/r2/), and deleted files can't be brought back by Cloudflare.

### A local site

Its database and files are in `.wrangler/state`. Back it up by copying that folder while `pnpm dev` is stopped, and restore it by putting the copy back. `pnpm reset` deletes it.

## After a restore

1. Sign everyone out, because signed-out sessions, suspended accounts' sessions and used sign-in links can be back:

   ```sh
   pnpm exec wrangler d1 execute DB --remote --command "DELETE FROM sessions; DELETE FROM email_tokens; DELETE FROM passkey_challenges"
   ```

2. Sign in as an admin and run a [full rebuild](deploying.md#full-rebuild). Stored pages are newer than the database after Time Travel, and a new bucket has none. Wait until the page says that it's done. A local site renders everything when `pnpm dev` starts.
3. [Purge everything](https://developers.cloudflare.com/cache/how-to/purge-cache/purge-everything/) from the zone's cache, which otherwise keeps pages and photos for up to a day.
4. Repeat what was done since the restored moment, using `$BACKUP/since-then.json` (its `detail` says what changed) or your own notes:
   - Delete photos again.
   - Remove accounts again (`account.remove`), because their names and addresses are back.
   - Suspend accounts again, and take roles away again.
   - Remove passkeys again (`account.remove-passkey`), because the device may be lost: `DELETE FROM credentials WHERE id = '<passkey from detail>'`, run with `wrangler d1 execute`.
   - Take back added accounts again (`added-account.remove`), or those people can sign up with their old role.
   - Hide photos, questions and answers again, including ones that their authors withdrew, and protect pages again.
   - Close reports again (`report.fixed`, `report.dismissed`), because reports that were closed since are open again, and ones that were deleted can be back.
   - Hide old versions of pages again (`revision.hide`), because their text is public again.
   - Reject edits and photo corrections again that are back in the review queue, also withdrawn ones.
   - Tell people who changed their display name.
5. If the bucket is new or files are missing, [copy them back](#copy-files-back).

Edits published after that moment are gone from the site. Undoing a Time Travel restore brings them back.

## Practice restore

Twice a year, load your newest export into a new local database and look at the site. Set the target, then run step 3 of [Load an export](#load-an-export-into-a-new-database) from a checkout of the recorded version:

```sh
rm -rf .wrangler/practice
target=(--local --persist-to "$PWD/.wrangler/practice")
```

Then start the site on that database:

```sh
pnpm dev --persist-to .wrangler/practice
```

The pages render when it starts. Search for a page you know, and open its history. Photos are missing, because the local bucket is empty, so open a few files in `$BACKUP/files` instead. Afterwards, delete `.wrangler/practice` and set `target=(--remote)` again.

## Not tried on Cloudflare yet

The export and load were tried with a local database only. No command with `--remote`, `curl` or `rclone` has been run. Check these on a real deployment, before the site opens:

- The export of named tables works on a remote database that has full-text search tables. If Cloudflare refuses it, try the second block. It also needs `pragma_table_xinfo` to work there.
- The load into a new remote database works, with the triggers removed and added. Try it with enough data that D1 imports the file in several parts, because the load relies on foreign keys being checked at the end.
- Time Travel restores and undoes, and undelete brings back a deleted test database.
- Purge Everything also removes what the Worker put in the cache.
- The `rclone` commands work with the token as described, also when the site has no photos or no map.
