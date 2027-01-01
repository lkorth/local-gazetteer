# 0017: Rate limits

Status: Accepted, 2026-12-24

## Situation

One client could send as many requests as it liked to the routes that search the database, send email or store edits. Only the number of sign-in links to one email address had a limit. The rule that the site never stores or logs an IP address makes a limit per client harder.

## Decision

The numbers of all limits are in `packages/core/src/rate-limits.ts`.

| Limit                                 | Counted per                 | Where              | Accuracy                        |
| ------------------------------------- | --------------------------- | ------------------ | ------------------------------- |
| Searches and suggestions, together    | Client                      | Cloudflare binding | Approximate, per location       |
| Sign-in emails that a client asks for | Client                      | D1, `rate_limits`  | Exact in each hour of the clock |
| Sign-in emails to one address         | Email address               | D1, `email_tokens` | Exact in any 15 minutes         |
| Submitted edits                       | Account, by its trust level | D1, `rate_limits`  | Exact in each hour of the clock |

### Two ways to count

- Cloudflare's [rate limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) counts searches. It needs no database write for each search. It counts in each Cloudflare location on its own and can let a few requests too many through, which does no harm here. It also runs in `wrangler dev` and in the tests.
- The binding supports periods of 10 and 60 seconds only, so the hourly limits count in D1. One statement checks the count and raises it, so requests at the same moment cannot pass together. Each request that counts also deletes rows of earlier hours, up to a fixed number, so that no request has to clean up a whole flood.
- An hour is an hour of the clock. A client that waits for a full hour can thus make up to twice the number of requests in a short time. A sliding hour would need the time of each request.
- The limit per email address counts the links of the last 15 minutes, which is as long as a link works. So while an address is at its limit, the links it was sent have not expired, and nobody can lock an editor out by asking for links in their name. With a longer period, the links would expire before the address gets a new one. The price is that one address can get more emails in an hour.
- We did not count an author's rows in `revisions`. The count would come before the insert, and edits at the same moment would all pass. A Durable Object can count exactly too, but it is one more thing for each instance to set up.

### What counts

- An answer from the edge cache costs no database read, so repeated searches do not count.
- An edit counts when it is stored, also when it waits for review. A preview, a form with mistakes and a conflict do not count. A restore is an edit. Imports and the seed call `submitRevision` directly and have no limit.
- A request for a sign-in email counts for the client, also when the address is at its own limit and gets no email. Otherwise one client could make the server write to D1 without end. A form with a mistyped address does not count. An email that stays in the development mailbox counts for neither the client nor the address, because it goes to nobody. That is how local development and the end-to-end tests sign in often. There is no setting that turns the limits off: a server with a mailer always has them, also with `LOCAL_DEV`.

### Who is a client

- The address comes only from `CF-Connecting-IP`, which Cloudflare sets itself. Clients can send the other headers, so nothing reads them. Requests with no valid address share one count, so leaving out the address never avoids a limit.
- For IPv6, the first 64 bits count, because one connection usually has all addresses with the same first 64 bits.
- The address becomes an HMAC-SHA-256 with a random secret and the name of the limit. A plain hash would not do: anyone can hash all IPv4 addresses and compare.
- The first request of a UTC day that needs a secret makes it. It keeps the secret of the day before, for requests that began before midnight and for servers whose clock is a little behind, and deletes the older ones. So a secret exists for about two days, or longer on a site that nobody uses. No one has to set it up.
- The secret is in R2, under `rate-limit/`, because the hashes are in D1. Someone who can read only the database learns how many sign-in emails each unknown client asked for in the current hour. With the times in `email_tokens`, they can sometimes guess which addresses one client asked for. Hashes in an old copy of the database, for example from D1 Time Travel, stay unreadable once the secret of that day is gone. Someone who can read R2 while a secret exists, and has the hashes of its day, can find the addresses by trying them all.

### At the limit

- The server answers 429 with `Retry-After`. The sign-in form and the editor come back filled in, and so does the search form. The JSON API answers `rate_limited`. The reader script closes its list of suggestions on any answer that is not 200, so it needed no change.
- A refused search reads nothing from the database, so its page has no menu of areas.

### When the limiter fails

| Route   | Without a working limiter | Reason                                                                                                                                                |
| ------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Search  | Answers                   | A search costs little, and readers need it. Without the binding, the server logs one warning.                                                         |
| Edits   | Stores the edit           | A lost edit is worse than one too many, and edits of new accounts wait for review.                                                                    |
| Sign-in | Sends no email, HTTP 503  | Email goes to people who may not have asked for it, and a flood harms the site's name with mail providers. Everyone who is signed in stays signed in. |

## Consequences

- An instance adds the `ratelimits` section to its Wrangler configuration ([Deploying](../deploying.md)). The limit for searches is in that section and in core, because Cloudflare reads it at deploy time. A test compares the two for the example.
- People behind one address share its limits. The search limit allows for a library. A class that signs up in one room can reach the limit for sign-in emails, and then has to wait for the next hour.
- On a quiet site, the last secrets and the last rows stay until later requests delete them.
- The bucket of an instance must stay private, because it holds the secret.
- The engine writes no IP address to a log, but Cloudflare can. By default, Workers Logs records the headers of each request, and `cf-connecting-ip` is one of them. The example sets [`invocation_logs`](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#invocation-logs) to `false`, which leaves only what the Worker itself logs. An instance has to do the same.

## Known gaps

- Some public routes read D1 on each request and have no limit: the JSON of a page (`/api/pages/<slug>`), the history of a page, the diff of a revision, and the page that a sign-in link opens. Requests for missing pages read R2, also without a limit.
- Previews have no limit. Each one reads D1 and renders the text, but only for a signed-in account.
- The edit limit is per account. One client can make many new accounts, each with its own edits, as fast as the limit for sign-in emails allows. Those edits wait for review, so they can fill the queue but not the site.
- Some providers give one customer more than a /64, such as a /56 or a /48. That customer counts as many clients.

## Limits that came later

- [Decision 0019](0019-passkeys.md) has the limits for passkeys, and [decision 0022](0022-own-account-and-moderation.md) the one for display names. [Decision 0024](0024-photos.md) has those for photos and their corrections, and [decision 0041](0041-reports-from-readers.md) those for reports.
