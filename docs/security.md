# Security and abuse prevention

This document describes how Local Gazetteer keeps out spam and attacks, and the security rules that every change follows.

## Defenses

- Reading is open to everyone and served from the cache, unless the site sets a limit by location.
- Trust levels: the first edits of a new account wait for review. After `moderation.editsUntilTrusted` published edits, the account becomes trusted. A suspended account cannot sign in, edit or review, and it is never promoted. The rules are in `packages/core/src/moderation.ts`.
- Moderators and admins can protect a page, at `/admin/protected` ([decision 0023](decisions/0023-protected-pages.md)). Edits by new and trusted accounts then wait, and only moderators and admins approve or reject them. D1 checks the author of each edit that goes live on such a page, and the reviewer of each decision, in the same transaction.
- Photos by new accounts wait for review too ([decision 0024](decisions/0024-photos.md)). A moderator can hide any photo at once, and an admin can delete it for good, at `/admin/photos`. The person who sent a photo can delete it too, at any time. A new account's correction of the details of its public photo waits for review as well.
- Questions by new accounts wait for review too, and so do their answers in plain words ([decision 0027](decisions/0027-questions-on-pages.md)). A moderator can hide any question or answer at once, at `/admin/questions`. Its author can withdraw a question until it's closed, and an answer at any time.
- `/recent` lists every published change, and each page's history lists every revision. Any signed-in editor can restore an earlier version.
- Only admins give and remove roles, and suspend and remove accounts, at `/admin/accounts` ([decision 0018](decisions/0018-roles.md)). An account that an admin sets back to new starts over: only its later published edits count towards trusted.
- Only admins add people by email address, as new or as trusted accounts ([decision 0030](decisions/0030-accounts-that-an-admin-adds.md)). The role applies once, when the person makes the account. Nobody can ask for an account on the site.
- Only admins start a full rebuild, at `/admin/update-pages` ([decision 0033](decisions/0033-rebuild-in-parts.md)), because it's the most work that one press can cause.
- Only admins change the areas, groups, place types and event categories, because these shape the whole site.
- Readers see a new tag only after a moderator approves it. Only moderators and admins approve, rename, alias or reject tags.
- Searches, sign-in emails and sign-ins with a passkey are limited per client, sign-in emails also per email address, new passkeys, new display names and the emails to people whom an admin adds per account, and edits, photos, photo corrections, questions and answers per account, with a stricter limit for new accounts. Reports are limited per account, and without an account per client and for the whole site together. The numbers are in `packages/core/src/rate-limits.ts`, and [decision 0017](decisions/0017-rate-limits.md) has the rules.
- A site can take edits and new accounts only from some countries or regions, and limit reading the same way ([decision 0028](decisions/0028-limits-by-location.md)). An email address that an admin added can make an account from anywhere. Neither stops someone with a VPN.

The demo seed contains edits in the `pending` state: some by a new account, and one by a trusted account on the writing guide, which is protected. One photo by the new account waits too, and one of its edits puts that photo on a page. So does a correction of another photo by the same account. A question and an answer by the new account wait as well.

## Rules for every change

### Content

- All Markdown goes through `renderMarkdown` in `core`. Raw HTML in Markdown is dropped before the sanitizer runs. The sanitizer then removes anything that `SANITIZE_SCHEMA` does not allow.
- The headings of a text have ids from the words of their author. `sectionId` in core keeps them apart from the ids of the page and its footnotes, and allows only letters, digits and hyphens. In the editor, they all start with `section-` ([decision 0039](decisions/0039-links-to-sections.md)).
- Links to other sites get `rel="nofollow ugc noopener"` and open in a new tab. `noopener` keeps the other site from reaching our page through that tab. `renderMarkdown` sets both after the sanitizer, so an author cannot choose a target.
- Images from other sites are removed, and only their alt text stays. A remote image lets anyone who can edit log the IP address of every reader, and the remote server can change the image after review. The reading policy allows `img-src 'self'` only.
- Templates escape every value. `raw()` is only for sanitizer output. The one exception is `structuredDataScript` in `packages/render/src/structured-data.ts`, which writes JSON-LD and escapes every `<` in it. Pages about people have no structured data.
- Frontmatter YAML refuses aliases, which blocks "billion laughs" attacks.

### Photos

- A file comes from a stranger. Its first bytes decide the type, and its name and the type that the browser sends count for nothing. Only JPEG, PNG and WebP pass, without animations.
- `cleanPhoto` in core takes out all metadata before the first write to R2, also from the original. It has a list of what stays, so an unknown kind of metadata goes. A file that it can't follow to its end is refused, and so is one with a part that's longer than it should be. If you add a file type, add tests that look for each kind of metadata in the original and in every size.
- The size of the file is checked before it's read, its type before the Worker takes memory for all of it, and the number of pixels before anything decodes the picture. The Worker has no decoder of its own.
- No route serves anything under `media-originals/`. A new route that reads R2 must not take a key from the address.
- The database decides about each file that isn't in the edge cache. The public address of a file answers 404 if the photo waits, was rejected or was removed, as for a photo that doesn't exist. Its uploader and reviewers see it at other addresses, with `no-store`.
- A photo in the text of a page and a main photo follow the same rules. To anyone else than its uploader and reviewers, a photo that never was public looks like an id that doesn't exist, in the preview too. If you add a place that renders Markdown, give `renderMarkdown` the lookup for its visitor, and `null` as the visitor for a stored page.
- Every picture that the Worker serves has the type `image/webp` or `image/jpeg`, whichever it is, `nosniff`, and a policy that runs nothing if someone opens it on its own.
- The page of a photo can link to its original, at an address that the uploader chose. `checkPhotoDetails` in core takes only a full `http` or `https` address without a user name or password, and refuses characters that nobody sees and a host name that can't be on the web. The text of the link names the host, and a link to another site gets `rel="nofollow ugc noopener"`, like the links in a text. Everything that stores such an address has to use this check.
- If the rate limiter fails, uploads are refused, because each photo costs money.
- A correction that waits for review holds the words of its author, so it goes with the decision or with the photo, and `audit_log` never repeats it. The transaction checks that the reviewer isn't its author, and that the correction and the photo are still the ones that the reviewer saw. Anyone who can't correct a photo gets the same answer for one that isn't public as for one that doesn't exist, and so does a reviewer who opens the review page of a photo without a correction.
- Only the uploader deletes a photo through `/account/photos`, and the transaction checks that. An admin needs a reason, at `/admin/photos`.
- The role of a reviewer and the status of the uploader are checked again in the transaction, so a suspension in the middle of an upload stops it.

### Questions

- A question is plain text, and so is an answer in plain words. Every template escapes them, and none passes it to `renderMarkdown` or turns an address in them into a link.
- Only `open` and `closed` questions are public. A query for readers has to ask for these states itself, as `findPublic`, `openOnPage` and `listOpen` do. `find` returns a question in any state, so its caller checks who is asking.
- The public address answers 404 for every other question, also to its author, and the answer is the same as for an id that doesn't exist. The author and reviewers have other addresses, with `no-store`.
- An answer is public only if it's `published` and its question is public. `published` and `onPage` in the answer repository check both, and `isPublicAnswer` does the same for a row that's already loaded. The other queries return more, so their callers check who is asking. The author of an answer doesn't see the words of a question that was hidden.
- `question_edits` keeps the text of a question after it's hidden. The history shows that copy only while the question is public. A new place that shows the copy needs the same check.
- The list and the page of a question never read a cookie, because the edge keeps one answer for everyone. Their cache key holds the site version. Without it, a copy from before could show a hidden question.
- The role of a reviewer and the status of the author are checked again in the transaction, as for photos.
- The reason for hiding a question or an answer, or showing it again, is only for moderators and admins. The page where reviewers decide leaves it out for everyone else.

### Reports

- Strangers without an account write reports, so the text is plain text everywhere, and no template makes a link of an address in it.
- Only moderators and admins read them (`canReadReports`). A report can name people and repeat private details, so its text is in no log, address or email, and it's deleted some time after someone closed it.
- The form says nothing about a thing that the visitor can't read. `subjectFor` answers the same for it as for one that doesn't exist.
- If the limiter fails, a report without an account is refused.
- `add` stores nothing for an account that was suspended in the meantime, and `decide` checks the role again in its transaction.

### Links to other sites

The scheduled job opens the links in published pages to see if they still work ([decision 0034](decisions/0034-checking-links.md)). Strangers write these addresses, so all of the following holds for a link and again for each redirect, which the job follows by hand:

- `checkableAddress` in core allows only `http` and `https` on their normal ports. It refuses an IP address in any notation, a name that DNS doesn't allow, a name without a dot, names of local networks such as `.local` and `.internal`, a user name or password, and every address of the site itself. That means the host in `site.origin`, with or without `www.`. The job doesn't know other names that lead to the same Worker, such as one on `workers.dev`, and only gets their public pages.
- The job asks DNS for each host first. If one of its IP addresses isn't on the public internet, the job opens nothing (`isPublicAddress`).
- A link has at most five redirects, and ten seconds for `HEAD` and for `GET`. A redirect to a host that another link has in the same run has to wait for the next run, and all checks of a run together have a limit for their requests.
- The job never reads, stores, logs or shows the text of an answer. It keeps what the check found, and never the address that a redirect led to. Logs name a link by its id.
- A request has no cookies and no referrer, and its user agent names only the engine. Cloudflare adds a `CF-Worker` header with the domain of the zone to every request of a Worker, and we can't remove it. So another site can learn which site checks its links.
- It happens only in the scheduled job. Don't open an address that someone wrote during a request, not even for an admin: an author could then make the server open addresses at will and measure the answers.

What this can't prevent: the job asks DNS, and then `fetch` asks again by itself. Someone who controls the DNS of a host can give a public address the first time and a private one the second time. A Worker can't connect to an address of its own choice, so the code can't close this gap. It matters little on Cloudflare, where a Worker runs in no private network of yours. If you run it on a server of your own, block its way to private addresses in the network. Someone whose edits go live can also make the site open links of their choice on public sites, but all links together get only about thirty checks an hour. One host gets one of them. The job can't tell that many subdomains belong to one site, so such a site can get them all.

### HTTP

- Every page sends a strict Content Security Policy (`packages/server/src/security-headers.ts`). Scripts may come only from the `/assets/` path of the origin that served the page, where the hashed reader, editor, visual editor, map and passkey scripts live. Nothing inline runs. The JSON-LD on some pages is data, not a script. Reading pages load only the reader script, and every page works without it ([decision 0009](decisions/0009-javascript-on-reading-pages.md)).
- Static assets get no headers from the Worker, so `public/_headers` sends a policy that runs nothing with the SVG icon, the SVG logo and the SVG pictures of a theme. An instance needs these lines in its own `_headers`.
- The reader, editor and map scripts build elements from text with DOM methods, never from HTML strings. The reader script opens a suggestion only if its path is on this site.
- The visual editor reads HTML that someone pastes in a document that isn't part of the page, so nothing in it runs or loads. It keeps only what Markdown can hold, and the text goes to the server as Markdown. `renderMarkdown` cleans that the same way, whoever wrote it ([decision 0037](decisions/0037-visual-editor.md)).
- The service worker ([decision 0014](decisions/0014-reading-offline.md)) keeps pages on the reader's device. It never keeps an answer with `Cache-Control: no-store`, so every page that depends on the visitor must send that header. It keeps a picture only if the answer is one, because a page can name any address on the site as a picture.
- The policy names the origin that the browser loaded the page from, so it works on `localhost` and LAN addresses too. A request cannot put another site there: the browser sends the host it connected to, and cached pages get the policy again on each response.
- The dynamic pages (`/edit`, `/login`, `/logout`, `/account`, `/admin`) send `Referrer-Policy: same-origin`, so the token in a sign-in link never reaches another site.
- Every response sends `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, a strict `Referrer-Policy` and a `Permissions-Policy`. The last one turns WebAuthn off everywhere except on the sign-in page, the account page and the page that offers a passkey.
- Redirects go only to a canonical path that the server builds. The request path is never echoed into a `Location` header, so `//other.example/` cannot redirect to another site.
- API answers and errors send `Cache-Control: no-store`.
- Every request that changes state needs CSRF protection. It has two layers. First, the `Origin` header must be this site. If the browser sends no `Origin` or `Origin: null`, `Sec-Fetch-Site` must be `same-origin`. Second, every form carries the session's CSRF token. The JSON API takes only `application/json`, which a form on another site cannot send.
- The session cookie is `__Host-session`, with `Secure`, `HttpOnly`, `SameSite=Lax` and path `/`. Only a local development server (`LOCAL_DEV`) on plain HTTP uses the name `session` without `Secure`, because browsers refuse `Secure` cookies on HTTP from a LAN address. Any other server sets the secure cookie, so nobody signs in over plain HTTP.
- Any answer of a path that reads the session can carry the session cookie, because a use renews the session. A new path that reads the session goes on the list in `packages/server/src/app.ts`, which sends `no-store` with every answer.
- Every route is behind the limit on reading, and every form is behind the limit on editing. The exceptions are `OPEN_TO_ALL`, `asksForPrivacyPage` and `isAllowedForm` in `packages/server/src/geo-gate.ts`. Nothing on the first list may show content or say whether a page exists. The second one opens the privacy page and nothing else, so `renderPage` leaves out what that page would show from other pages or from readers. Anything new that a page shows from there has to be left out too. The tests go through all routes and compare them with a list, so a new exception needs a change there too.
- The location comes only from `request.cf`, and the address of a crawler only from `CF-Connecting-IP`. The cookie `local-location` counts only on a local development server, like the development mailbox.
- Write routes limit the size of request bodies. The routes for passkeys and other browsers also refuse any content type that our forms do not send.
- A route over its rate limit answers 429 with `Retry-After` and `no-store`. A new route that stores an edit calls `submitWithinLimit`. A new route that sends email takes a slot from `D1RateLimiter` first.
- The title in the address of `/edit` and of the editor of a new page comes from anyone who writes a link. `suggestedTitle` makes it one line of limited length and removes invisible characters, such as the ones that turn the direction of the text, the templates escape it, and the server never logs it. The search for similar titles counts for the search limit.
- Search (`/search`) is a reading page: it sends the reading policy, reads no cookies, and asks search engines to skip it. Each word of a query becomes a quoted FTS5 term, so a query cannot use FTS5 operators or column filters. The engine itself adds an `OR` and a filter on the address for a query that ends like an address, around the same quoted terms. The server reads at most 200 characters, and at most 8 words for each side of that `OR`. Snippets mark matches with private-use characters, which the index strips from page text and addresses. The template escapes the snippet, then turns the marks into `<mark>` elements, so page text never becomes HTML.

### Accounts

- No passwords are stored. A sign-in link works once, for 15 minutes. It opens a page with a button, so a mail scanner that opens the link does not use it up.
- The database stores only SHA-256 hashes of link tokens and session ids. A copy of the database cannot be used to sign in.
- Links in email use the configured `site.origin`, never the request's `Host` header.
- The development mailbox at `/login/dev-mailbox` shows every sign-in link. It answers only when `LOCAL_DEV` is `true` and the request came to a local host name, such as `localhost` or a private network address. Set `LOCAL_DEV` only with `wrangler dev --var`, never in a deployed configuration.
- A passkey is a second way to sign in to an account that already exists ([decision 0019](decisions/0019-passkeys.md)). The database stores its public key, which cannot sign in. The email link always works too. The offer of a passkey after a sign-in with a link comes only once the session exists, and it can't stop the sign-in.
- A challenge for a passkey works once, for five minutes, and only in the browser or session that asked for it. The server requires user verification, and accepts answers only from the origin of the site.
- A passkey belongs to one account for good. Triggers refuse to change its account or its key, and refuse one for an account that is suspended or has no email address.
- A failed sign-in with a passkey gives the same answer for an unknown passkey, a removed one and a wrong signature.
- The owner of an account gets an email when a passkey is added or removed. The account page can sign out every other browser.
- The handle that a passkey stores is random. Never put an email address, a name or an account id there.
- Redirects after sign-in go only to a path on this site (`safeNextPath`), and never to a page of the sign-in itself.
- The sign-in button page names the address that the link was sent to, so a forwarded link does not sign someone in to another account by surprise.
- A new sign-in deletes the browser's earlier session.
- A session ends 30 days after its last use, and one year after the sign-in at the latest ([decision 0021](decisions/0021-longer-sessions.md)). Someone who has a stolen session can keep it alive for that year. "Sign out every other browser" on the account page ends it, and so does a suspension.
- A renewal updates a session that exists and never inserts one, so a session that was signed out can't come back.
- Suspending an account deletes all of its sessions, through a D1 trigger, so every browser is signed out at once. Another trigger refuses a new session for a suspended account. An admin suspends an account, and lifts the suspension, on the account's page below `/admin/accounts`. A suspended account still receives sign-in links, so the sign-in form does not reveal the suspension. Only after the link is used, or after a passkey proved who asks, does the server say that the account is suspended.
- Removing an account ([decision 0040](decisions/0040-removing-an-account.md)) deletes its sessions, passkeys and sign-in links with its name and address, in one transaction. The account counts as suspended after that, and a trigger in the database keeps it so. The address can sign up again, so a removal also ends a suspension. The page warns the admin about that.
- If the session cannot be read, nobody counts as signed in or as signed out: the request ends with an error page. For the editor and a short list of other forms, that page gives back the fields that the form sent, including its CSRF token. The token grants nothing, because the next request compares it with the session again. The page checks the origin of the request itself before it gives anything back. It never repeats a sign-in token, or the email address of someone who signs in. The form where an admin adds an account comes back with the address that the admin typed.
- A change of a role works on the person's next request, also in sessions that are already open. A request that is already running still finishes with the old role.
- The site always keeps one active admin who can sign in. D1 triggers refuse a write that breaks this rule, also one with SQL. They also refuse to delete the system account or to change its role, status or email address.
- Admins see the email address of an account only on that account's page. Lists never show addresses, except the one of people whom an admin added and who have no account yet. The owner sees it on the account page.
- People change their own display name, and two accounts can have the same one ([decision 0022](decisions/0022-own-account-and-moderation.md)). To see if someone took the name of another person, open the page of the account below `/admin/accounts`, which lists the earlier names.
- The menu of `/admin` shows only what a role allows, but it protects nothing. A new route there needs its own check of the role.

### Data

- [Personal data](personal-data.md) lists everything that the engine stores about people. A change that stores more of it, in the database, in the bucket or in the browser, updates that list.
- No personal data in URLs or logs. Store the visitor's region at signup, never the IP address, unless the abuse process needs it. Sign-in links carry a random token, which is no personal data, and the token stops working after one use.
- A rate limit per client uses `clientKey` (`packages/server/src/client-key.ts`), never the address or a plain hash of it. The key is an HMAC with a secret that changes each day. The secret is in R2 and the counts are in D1, so a copy of the database does not reveal an address. The server deletes a secret about two days after it made it. The address comes only from `CF-Connecting-IP`. The check of a search engine uses the address in memory, and never stores or logs it or asks anyone about it. Never trust `X-Forwarded-For` or another header that a client can send.
- Every privileged action goes to `audit_log`, also a passkey that is added or removed, and signing out other browsers. The row of a review is part of the transaction that approves or rejects the edit. The rows name a passkey by its id, never by the name that its owner gave it. A change of a role or a suspension also records the old and new value there, with the reason that the admin gave, and so do the start or end of a page's protection, each version that someone hides or shows again, each time that an admin reads a hidden text, each decision about a photo, a question or an answer, and each broken link that someone called working. The log names a question or an answer by its id and doesn't repeat its text. For a correction of a photo's details, it says which details changed, without their text, and names both the person who sent it and the one who decided. A new display name records the old and the new one, so the log holds personal data until an admin removes the account. That leaves a row with the id of the account and no name. A vocabulary change also records the old and new values there, and they hold no personal data.
- A name or an email address that an admin searches for is sent with POST, so it never gets into a URL. The forms for a new display name and for adding someone do the same. The buttons for someone who was added name them by a random id, and so does the audit log.
- Revisions are append-only. D1 triggers refuse deletes and changes to revision content. Photos are the exception to keeping everything: the uploader or an admin can delete the files and the words about them, and the row stays.
- A moderator can hide the text and the summary of an old version ([decision 0031](decisions/0031-hidden-versions.md)). The text stays in the database and its backups, and only admins can read it, on one page, after a button that writes a row in the audit log. `getRevision` returns no text for a hidden version, and the queries of the lists return no summary. `hidden-versions.test.ts` asks every route for the text. The reason is for moderators and admins, and the form asks not to repeat the details in it.
- Hiding can't take back copies. [Deploying](deploying.md#after-hiding-private-details) says how to ask search engines.
- Questions and answers keep everything too. A hidden or withdrawn one stays in the database, and only its author and moderators see it.
- A pending edit goes live at most once. A D1 trigger refuses to publish a revision that is no longer pending, so a second approval, or an approval that races a rejection, changes nothing. If its page changed in the meantime, it can go live together with the newer changes, as a new revision that names it ([decision 0035](decisions/0035-edits-at-the-same-time.md)). Triggers and a unique index make sure that this happens once, in the name of the same author and through an approval, and the approval counts only for the result that the reviewer saw.
- The history shows every edit, but only reviewers and its author see the text and the summary of a rejected edit, because rejected edits are often spam or abuse. The same goes for an edit that its author replaced with a newer version, because it left the review queue. Rejecting an edit also rejects the ones that it replaced.

### Secrets

- The bucket holds the secret of the rate limits under `rate-limit/`, the originals of photos, and photos that wait or are hidden, so the bucket must stay private: no `r2.dev` address and no public domain. The server makes and replaces that secret itself.
- The cache purge token (`CF_PURGE_TOKEN`) is set with `wrangler secret put`. Give it only the Cache Purge permission for one zone.

## Backups

A copy of the database or the bucket holds personal data. [Backups](backups.md#once-a-month) says what is in it and how to store it.

## Recover a site with no reachable admin

Use this only if no admin can sign in, for example because the only admin lost their email address, or because the bootstrap ran without an admin. Someone with access to the database makes an account an admin with SQL, here for the local database. For an instance on Cloudflare, pass `--remote` instead of `--local`:

```sh
pnpm exec wrangler d1 execute DB --local --command "UPDATE users SET status = 'active', trust_level = 'admin' WHERE email = 'name@example.com'"
```

The account must exist, so the person signs in once first. The change is not in the audit log. Everything else, including the removal of the old admin, then works at `/admin/accounts`.

## Reporting a vulnerability

Open a [private security advisory on the repository](https://github.com/lkorth/local-gazetteer/security/advisories/new). Do not open a public issue.
