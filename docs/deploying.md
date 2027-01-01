# Deploying an instance to Cloudflare

Local development needs none of this. Read this guide only to put an instance on the internet. The steps use `apps/example` as the instance. A real instance runs the same commands in its own repository.

## Requirements

- A Cloudflare account with the Workers Paid plan. Render-on-write needs more CPU time than the Free plan allows per request. See "Platform limits" in [architecture.md](architecture.md).
- A domain on Cloudflare, for the Cache API and cache purging. They do not work on `workers.dev` addresses.

## Steps

1. Sign in to Cloudflare from the command line:

   ```sh
   cd apps/example
   pnpm exec wrangler login
   ```

2. Create the database and the bucket:

   ```sh
   pnpm exec wrangler d1 create anytown-gazetteer
   pnpm exec wrangler r2 bucket create anytown-gazetteer-content
   ```

   Keep the bucket private. Never turn on its `r2.dev` address or connect a public domain to it, because it also holds the originals of photos, photos that wait for review, and the secret of the rate limits ([decision 0017](decisions/0017-rate-limits.md)). The Worker serves everything that readers need from it.

3. Put the database id from step 2 in `wrangler.jsonc`, in place of the zero placeholder.

4. Keep the `ratelimits` section of `wrangler.jsonc`, which limits searches. The `namespace_id` is any whole number. If another Worker in the same Cloudflare account uses that number, choose a different one. An instance that was set up before this section existed must copy it from `apps/example/wrangler.jsonc`. Without it, searches have no limit, and the server logs a warning. Copy the `observability` section too: with `invocation_logs` on, which is the default, Cloudflare logs the IP address of every reader.

   Keep the `images` section too, or remove it if the site shouldn't take photos. See [Photos](#photos).

5. Add a route for your domain to `wrangler.jsonc`, for example:

   ```jsonc
   "routes": [{ "pattern": "gazetteer.example.org", "custom_domain": true }]
   ```

6. Keep the cron triggers in `wrangler.jsonc`. The first one starts the job that renders the pages that a publish could not render, and the second one goes on with a [full rebuild](#full-rebuild):

   ```jsonc
   "triggers": { "crons": ["17 * * * *", "* * * * *"] }
   ```

   Once an hour is enough for the first one, and the minute does not matter. Write the second one exactly like this, because the engine compares it. It makes one query a minute while there's nothing to do.

7. Create an API token with only the Zone, Cache Purge permission for that zone. Set it and the zone id as secrets:

   ```sh
   pnpm exec wrangler secret put CF_PURGE_TOKEN
   pnpm exec wrangler secret put CF_ZONE_ID
   ```

8. Give the Worker a mailer for sign-in links. See "Sign-in email" in [instances.md](instances.md). Set the provider's key as a secret, for example `pnpm exec wrangler secret put MAIL_API_KEY`. Without a mailer, nobody can sign in to edit.

9. If the configuration names a `map.basemap`, upload that file to the bucket. See "The map" in [instances.md](instances.md).

10. Deploy. The script builds the assets, applies the migrations to the remote database, and deploys the Worker:

    ```sh
    pnpm run deploy
    ```

11. Load content. If you have a list of open questions, [import it](instances.md#importing-questions) after the pages.

## After a deploy

- Open `/api/health`. It answers `{"ok":true}`.
- Open a page twice and look at the response headers. The second response comes from the cache. After an edit, the page changes within seconds.
- A theme change gives the stylesheet a new name. Pages still point at the old name until they are rendered again. Run a [full rebuild](#full-rebuild) after a theme change, and also after you choose another theme. A new icon or logo needs one too, because every page names them.
- Migration 0012 removes a column that the old Worker uses, so changes to the vocabulary fail from the migration until the new Worker is live. After the first deploy of a version with this migration, run a full rebuild. The old Worker can still answer requests for a moment during the deploy. It stores pages without a version and does not look at the version of the page that it replaces, so it can leave an old page behind.
- Migration 0022 marks no main photos, because only the engine can read them from the pages. Run a full rebuild after the first deploy of a version with it. Until then, search results show the photo only for pages that were published since. The old Worker keeps working with the new column.
- Passkeys belong to the host name of `site.origin`. If you change it, every passkey stops working. Tell people to sign in with a link and to add a new one. The account page marks the old ones, and their owners can remove them.
- An instance that was set up before passkeys needs three things from `apps/example`: the `@local-gazetteer/passkeys` package, its script in `scripts/build-assets.ts` (`passkeyScript` in the manifest), and the rule for `/assets/passkeys-*` in `public/_headers`. Without the script, the pages show no way to use a passkey. With it, every account gets one offer of a passkey at its next sign-in with a link. Migration 0015 only adds tables and columns, so the old Worker keeps working during the deploy, and no rebuild is needed.
- An instance that was set up before the visual editor needs two things from `apps/example`: the script in `scripts/build-assets.ts` (`buildVisualScript`, and `visualScript` in the manifest), and the rule for `/assets/visual-*` in `public/_headers`. Without the script, the editor has only the Markdown text box. No rebuild is needed.
- An instance that was set up before logos needs `logo: theme.logo` in the manifest in `scripts/build-assets.ts`, and the rules for `/assets/logo-*` in `public/_headers`, before it can [add a logo](themes.md#add-a-logo). Without a logo nothing changes.
- Set up [backups](backups.md#set-up-once) before the site opens.
- After you restore the database to an earlier state, run a full rebuild. The stored pages are newer than the database then. Photos that were deleted since that state have a page again, without their files, so delete them again. Versions that were hidden since that state show their text again, so hide them again. The log of the newer state is gone too, so ask the moderators which ones they were.
- Migration 0029 adds the mark for hidden versions, and the old Worker keeps working with it. The old Worker doesn't know the mark, though, and shows a hidden text. Don't hide anything until the new Worker is live everywhere. If someone did, run a full rebuild, because the old Worker can have stored the home page or the recent changes with a hidden summary. Otherwise this migration needs no rebuild. The same goes for a return to an older Worker: it shows every hidden version again.
- Look at the log of the scheduled job now and then. It names each page that fails to render, and says how many still wait.
- An engine update can change the HTML of every page or add an index page. Run a full rebuild after an update too. Until then, a stored page keeps its old HTML, such as links to other sites that open in the same tab, the summary above the text, or rows in lists that don't say where a place is.
- Run a full rebuild after the update that adds links to sections. Until then, stored pages have no ids on their headings, and a link such as `/elm-park#history` opens the page at the top. A wiki link that starts with a `#`, or has one right after a letter, now names a section, so look for links such as `[[#1 Diner]]`.
- An instance that was set up before migration 0030 needs the trigger `* * * * *` from step 6. Without it, a full rebuild goes on only once an hour. The migration adds a table and a column, so the old Worker keeps working during the deploy.
- Migration 0032 adds a column for edits that went live together with newer changes, and the old Worker keeps working with it. Until the new one is live, it shows such an edit as replaced by a newer version.
- A page can have at most 40,000 bytes, which is about 40,000 letters of English text. Older pages can be longer, and their rows may not fit in an export of the database that D1 can load. To find the edits over the limit, run `SELECT page_slug, id FROM revisions WHERE length(CAST(source AS BLOB)) > 40000`. Revisions can't be changed, so a shorter new edit doesn't help the export with the old ones.
- If the configuration has the old key `geoGate.allowedRegions`, the Worker doesn't start, and the error says what to write now. The key never had an effect.
- Never set `LOCAL_DEV` in `wrangler.jsonc` or as a secret. It is only for `wrangler dev`.
- `public/_headers` lets the service worker serve the whole site, with `Service-Worker-Allowed: /`. Without that line, pages do not open offline ([decision 0014](decisions/0014-reading-offline.md)).
- `public/_headers` gives theme, icon, logo and script files a one-year `immutable` cache lifetime, and `/favicon.ico` one day. Workers Static Assets serves these files without running the Worker, so the Worker's own headers do not apply to them.

## Full rebuild

A full rebuild renders every stored page again, fills the search index and removes pages that have no source anymore. Run one where this guide says so:

1. Wait until the deploy or the restore is done.
2. Sign in as an admin, open `/admin/update-pages` and press "Update all pages". That works without any stored page, so also after a restore into an empty bucket. If the page says that an update is running, press "Start again from the beginning". A restored database can hold an update that ran when the backup was made.
3. Look at the page again later. It says how far the update is, and at the end if pages still wait.

People can read and edit meanwhile, and readers get the old pages until the new ones are there. A site with about 100 pages is done in less than two minutes, and one with 2,000 takes about ten minutes. We measured that on a local machine, so Cloudflare can be faster or slower.

If some pages still wait at the end, the site tries them again by itself, and the log names the error of each one.

After you used the button once, `/admin` reminds admins when the theme, the scripts or the configuration have changed since. It doesn't notice a restore, or an engine update that changes only the HTML.

## Questions

An instance from before the questions on pages needs a full rebuild after the update. The stored pages then get their questions, and the stylesheet has a new name. Migrations 0023 and 0024 only add tables and a column, so the old Worker keeps working during the deploy.

### If the site already has a page named "questions"

The engine now uses the address `/questions` itself, so readers can't reach a page with the slug `questions` anymore, and a full rebuild refuses to start until that page is gone. Look for one before you update: open `/questions` on the site. If there is a page:

1. Approve or reject the edits of this page that are waiting for review.
2. Create the page again under another slug, for example `/edit/questions-and-answers`, with the same text and title.
3. Open the old page, and change the pages under "Pages that link here" so that they link to the new one.
4. Deploy the update with its migrations.
5. Put these statements in a file, and run it on the database with `wrangler d1 execute DB --remote --file <file>`:

   ```sql
   DELETE FROM page_links WHERE from_slug = 'questions';
   DELETE FROM page_tags WHERE page_slug = 'questions';
   DELETE FROM page_place_types WHERE page_slug = 'questions';
   DELETE FROM page_event_categories WHERE page_slug = 'questions';
   DELETE FROM page_photos WHERE page_slug = 'questions';
   DELETE FROM protected_pages WHERE slug = 'questions';
   DELETE FROM pages WHERE slug = 'questions';
   ```

6. Run the full rebuild.

The revisions of the old page stay in the database, but the site has no address for them. The history of the new page starts with the copy.

## Reports from readers

An instance from before the reports needs a [full rebuild](#full-rebuild) after the update, because the link "Report this page" is in the stored pages. An admin can also start it on the site, with "Update all pages". Migration 0034 only adds a table, so the old Worker keeps working during the deploy. Everyone who can read the site can send a report, unless you set [`moderation.reports`](instances.md#reports-from-readers).

The engine now uses the address `/report` itself. If `areaPath` or one of the `formerAreaPaths` is `report`, the Worker refuses to start, so choose another one first. The same goes for the page in `site.writingGuide` or `site.privacyPage`: move that page as below, and put its new slug in the configuration that you deploy.

### If the site already has a page named "report"

Open `/report` on the site before you update. If there is a page, do the same steps as [for a page named "questions"](#if-the-site-already-has-a-page-named-questions), with `report` in place of `questions`. Only the statements in step 5 are different, because this page can have questions, and they have to move to the new page. Put the slug of the new page in place of `how-to-report`:

```sql
DROP TRIGGER questions_keep_words;
UPDATE questions SET page_slug = 'how-to-report' WHERE page_slug = 'report';
CREATE TRIGGER questions_keep_words
BEFORE UPDATE OF id, page_slug, author_id, text, type, section, created_at ON questions
BEGIN
  SELECT RAISE(ABORT, 'the words of a question never change');
END;
DELETE FROM page_links WHERE from_slug = 'report';
DELETE FROM page_tags WHERE page_slug = 'report';
DELETE FROM page_place_types WHERE page_slug = 'report';
DELETE FROM page_event_categories WHERE page_slug = 'report';
DELETE FROM page_photos WHERE page_slug = 'report';
DELETE FROM protected_pages WHERE slug = 'report';
DELETE FROM pages WHERE slug = 'report';
```

The trigger makes sure that nobody changes a question, so the block takes it away for the one change and puts it back.

## Limits by location

Read [Limits by location](instances.md#limits-by-location) before you set one. After the deploy:

- Open a page from outside, for example through a VPN, and look for the page that refuses. Local development has no real locations, so this is the first time that you see them.
- Open the site on a few phones without Wi-Fi, with different phone companies. If one of them is refused, the limit is too narrow.
- If you name search engines, delete `public/robots.txt`, open `/robots.txt` and look at the rules. If Cloudflare adds rules of its own, you turned on its managed `robots.txt`, and the two can contradict each other.
- With a limit on reading, the named engines can read from outside only after the scheduled job has fetched their addresses, so wait for an hour. Until then, they are asked to come back later. Then test a page in Google Search Console and in Bing Webmaster Tools.
- Look at the log now and then. It says when a list of addresses can't be fetched.
- Leave the Managed Transform "Remove visitor IP headers" off, because the Worker then can't recognize a search engine. The rate limits need the address too.

## After hiding private details

A moderator can [hide old versions of a page](decisions/0031-hidden-versions.md) from everyone. Copies outside the site stay, so the person who runs the site has more to do if the details were on the page itself. The history asks search engines not to list it, but the page is listed.

1. Make sure that the page no longer has the details. The form for hiding lists lines that are still there. The search on the site can show the old text for up to a minute after the edit.
2. Search for the details, with the name of the site, in the search engines that matter to you.
3. For Google, open the [Removals tool](https://support.google.com/webmasters/answer/9689846) in Search Console and choose to clear the snippet of the page. You have to be a verified owner of the site there. The old text then stays out of the results until Google reads the page again. Anyone else can use the [tool for outdated content](https://support.google.com/webmasters/answer/7041154).
4. Other search engines have similar forms. Archives of the web need a request of their own.

People who opened the page can have a copy on their device, because the site [works offline](decisions/0014-reading-offline.md). The copy changes when they open the page again with a connection.

D1 keeps the earlier states of the database for a while (Time Travel), and every backup that you made has the text too.

## Photos

An instance that was set up before photos existed needs the `images` section from `apps/example/wrangler.jsonc`, and a full rebuild after the update, because the stylesheet has a new name. Its migration only adds tables, so the old Worker keeps working during the deploy.

Run a full rebuild after the first deploy of a version with migration 0027. The credit of a picture that someone else made is now "By" and the name, and stored pages keep "Photo by" until they are rendered again. The migration adds a column and a trigger, so the old Worker keeps working during the deploy. Existing photos have no link to an original. A script can [add the links](instances.md#correcting-the-details-of-a-photo). Run it after the deploy, because the old Worker can't show a correction in the list of past changes. If you run it before the rebuild, the rebuild shows the new details too.

Migration 0028 adds a table and triggers for corrections that wait for review, so the old Worker keeps working during the deploy. The public pages of photos link to the form for corrections after a full rebuild. The one after migration 0027 is enough if you deploy both together.

If a script of yours calls `storePhoto`, look at the details that it gives. They now have to pass the checks of the upload form, so a picture by someone else without a license gets an error, for example. Photos that are stored already stay as they are.

### Costs

The Images binding makes up to five files of each photo, once, at the upload. Cloudflare counts each file as one transformation. The first 5,000 in a month are free, which is enough for 1,000 photos. On the Free plan of Cloudflare Images, uploads fail after that until the next month, and the form says so. On its paid plan, each further 1,000 cost $0.50. Showing photos costs no transformations. See [the prices](https://developers.cloudflare.com/images/pricing/).

R2 keeps these files and the original of each photo, up to 20 MB for the original. The first 10 GB are free, and each further GB costs about $0.02 a month.

### Turn on the scan for child abuse material

Cloudflare can compare the pictures that it serves from its cache with lists of known material. Turn it on before you let strangers upload:

1. Open your zone in the Cloudflare dashboard, and go to Caching, then Configuration.
2. Choose Configure next to "CSAM Scanning Tool", and enter an email address that someone reads every day.

If Cloudflare finds a match, it tries to block the address and sends an email with the path. The path has the id of the photo, so its page for moderators is `/admin/photos/<id>`. Hide the photo there at once, and suspend the account that sent it, because the person can delete the photo as long as they can sign in. Don't delete it before you know your duties: in many countries you have to report such material and keep a copy of it for some time. Cloudflare's [page about the tool](https://developers.cloudflare.com/cache/reference/csam-scanning/) names the places to report to.

The scan only knows pictures that are on its lists, and only sees what readers load. Nobody has tested yet whether it covers files that the Worker puts in the cache itself, so don't rely on it in place of the review.

### When someone claims a photo is theirs

1. Hide the photo at `/admin/photos/<id>`, with the claim as the reason. The id is in the address of the photo's page. Readers then see "This photo was removed".
2. Look at who sent the photo and which permission they named. Ask them if you have to.
3. If the claim is right, the person who sent the photo or an admin deletes it, which removes the original too. If it's wrong, a moderator shows the photo again. Either way, the audit log keeps who decided. Deleting also removes the author and the license that the person named, so copy them first if you need them.

The laws about such claims differ between countries, and some protect a site only if it follows certain steps. Give people an address for claims on a page of your site.

A removed photo leaves the edge cache at once if the purge token from step 7 is set. Browsers can keep it for some minutes more.

### Check on the first deploy

Local development has an offline version of the Images binding, so look at these with the real one:

- Upload a photo from a phone that was held upright, as JPEG and as WebP or PNG if the phone can save those. The page of the photo has to show it the right way up in every size. If the binding leaves such a photo on its side, the site says that the file is damaged, and the log says that the binding did not turn the picture. Nothing notices a square photo or one that was held upside down, so try one of those too.
- Look at the quality of the sizes, because the offline version ignores that setting.
- Upload a PNG with a transparent background, and open `/media/<id>-1200.jpg`. The background has to be white. The site asks the binding for that, but the offline version ignores it and makes the background black.
- Look at the same file of a normal photo: its quality, its colors, and that it's the right way up. A browser with WebP never shows it on a page.
- Share the link of a page with a main photo in the apps that people here use, and look if the preview has the picture.
