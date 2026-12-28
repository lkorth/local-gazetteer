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

   Keep the bucket private. Never turn on its `r2.dev` address or connect a public domain to it, because it also holds the secret of the rate limits ([decision 0017](decisions/0017-rate-limits.md)). The Worker serves everything that readers need from it.

3. Put the database id from step 2 in `wrangler.jsonc`, in place of the zero placeholder.

4. Keep the `ratelimits` section of `wrangler.jsonc`, which limits searches. The `namespace_id` is any whole number. If another Worker in the same Cloudflare account uses that number, choose a different one. An instance that was set up before this section existed must copy it from `apps/example/wrangler.jsonc`. Without it, searches have no limit, and the server logs a warning. Copy the `observability` section too: with `invocation_logs` on, which is the default, Cloudflare logs the IP address of every reader.

5. Add a route for your domain to `wrangler.jsonc`, for example:

   ```jsonc
   "routes": [{ "pattern": "gazetteer.example.org", "custom_domain": true }]
   ```

6. Keep the cron trigger in `wrangler.jsonc`. It starts the job that renders the pages that a publish could not render:

   ```jsonc
   "triggers": { "crons": ["17 * * * *"] }
   ```

   Once an hour is enough. The minute does not matter.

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

11. Load content.

## After a deploy

- Open `/api/health`. It answers `{"ok":true}`.
- Open a page twice and look at the response headers. The second response comes from the cache. After an edit, the page changes within seconds.
- A theme change gives the stylesheet a new name. Pages still point at the old name until they are rendered again. Run a full rebuild after a theme change, and also after you choose another theme. A new icon needs one too, because every page names the icons.
- Migration 0012 removes a column that the old Worker uses, so changes to the vocabulary fail from the migration until the new Worker is live. After the first deploy of a version with this migration, run a full rebuild. The old Worker can still answer requests for a moment during the deploy. It stores pages without a version and does not look at the version of the page that it replaces, so it can leave an old page behind.
- Passkeys belong to the host name of `site.origin`. If you change it, every passkey stops working. Tell people to sign in with a link and to add a new one. The account page marks the old ones, and their owners can remove them.
- An instance that was set up before passkeys needs three things from `apps/example`: the `@local-gazetteer/passkeys` package, its script in `scripts/build-assets.ts` (`passkeyScript` in the manifest), and the rule for `/assets/passkeys-*` in `public/_headers`. Without the script, the pages show no way to use a passkey. With it, every account gets one offer of a passkey at its next sign-in with a link. Migration 0015 only adds tables and columns, so the old Worker keeps working during the deploy, and no rebuild is needed.
- After you restore the database to an earlier state, run a full rebuild. The stored pages are newer than the database then.
- Look at the log of the scheduled job now and then. It names each page that fails to render, and says how many still wait.
- An engine update can change the HTML of every page or add an index page. Run a full rebuild after an update too. Until then, a stored page keeps its old HTML, such as links to other sites that open in the same tab, or the summary above the text.
- Never set `LOCAL_DEV` in `wrangler.jsonc` or as a secret. It is only for `wrangler dev`.
- `public/_headers` lets the service worker serve the whole site, with `Service-Worker-Allowed: /`. Without that line, pages do not open offline ([decision 0014](decisions/0014-reading-offline.md)).
- `public/_headers` gives theme, icon and script files a one-year `immutable` cache lifetime, and `/favicon.ico` one day. Workers Static Assets serves these files without running the Worker, so the Worker's own headers do not apply to them.
