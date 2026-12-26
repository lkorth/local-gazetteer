# 0021: Sessions last as long as someone uses them

Status: Accepted, 2026-12-26

## Situation

A session ended 30 days after the sign-in, whatever happened in between. Someone who edits every day had to sign in again every month. A longer fixed time would fix that, but then a session that someone forgot on a shared computer would stay open just as long.

## Decision

### How long a session lasts

- A session ends 30 days after its last use. A use is a request to a path that reads the session: the editor, the account and admin pages, the sign-in pages and the API for pages. Reading pages are static and never look at cookies, so reading doesn't count.
- A use renews the session at most once a day, so an editor who opens many pages costs one write a day. The end is therefore between 29 and 30 days after the last use.
- A session ends one year after the sign-in at the latest. The last renewal before that gets the shorter time.

The durations and the rule are in `packages/core/src/auth.ts`. The end of a session also tells when its last renewal was, and the time of the sign-in was stored already, so the table doesn't change.

### A renewal never brings a session back

The renewal is an `UPDATE` that requires the row, the end that the request read, and an end that's still in the future. A sign-out, "Sign out every other browser" and a suspension delete the row, so the `UPDATE` finds nothing. D1 runs one write at a time, so this also holds if both happen at the same moment.

Of several requests at the same moment, only the first finds the end that it read, so there's one write. The others read the new end and send the same cookie.

### The renewal comes after the route

- A sign-out that happened while the request ran has taken effect by then. The server reads the row again before it sends the cookie, and sends none if the session is gone.
- If the route set or deleted the session cookie, as signing in and signing out do, the renewal does nothing. An answer never has two session cookies.
- If the renewal fails, the server logs it and sends the answer of the route. The next request tries again. A failed read of the session still ends the request, as before, because then nobody knows who asks.
- A request that fails with an unhandled error renews nothing. A route that answers with an error itself, such as `/login` when the email can't be sent, still renews the session.

### The cookie says when it ends

The browser's cookie has to end with the row, but a browser never tells the server how long it keeps a cookie. If the answer to a renewal gets lost, the row lasts longer than the cookie, and the row alone would give no reason to send the cookie again until the next day. The old cookie can end before that, and the person is signed out in spite of their visits.

So the value of the cookie is the token, a dot and the time when the cookie ends. If that time isn't the end of the row, the server sends the cookie again, without a write. The same rule covers cookies from before this decision, which have no time.

The time is only a hint about the browser. The server never uses it to decide whether a session is valid, so changing it gains nothing.

### Caches

An answer that renews a session has a `Set-Cookie` header, so no cache may keep it. All paths that read the session are on one list in `packages/server/src/app.ts`, and every answer from them has `Cache-Control: no-store`. Reading pages don't read the session, so they never set the cookie. The service worker doesn't keep an answer with `no-store` either.

## Options we did not take

- A longer fixed time, such as 90 days or a year. A forgotten session would last that long without any use.
- Sending the cookie with every answer. It needs no time in the cookie, but each answer that arrives after a new sign-in could then put the old cookie back, unless every request read the row a second time.
- Leaving the cookie for up to a day after a lost answer. If the old cookie ends within that day, the person has to sign in again.
- A cookie that always lasts a year, with the row deciding. It would be simpler, but the browser would keep a token long after it stopped working.
- A new token with each renewal. It would shorten the use of a stolen cookie, but requests from several tabs would arrive with the old token and look signed out.
- Counting reading pages as a use. They would have to call the server's database, and they're the same for everyone.

## Consequences

- Someone who has a stolen session can keep it alive by using it, up to one year after the sign-in. Before, it ended after 30 days. "Sign out every other browser" on the account page ends it at once, and so does a suspension.
- Someone who only reads for 30 days has to sign in again to edit.
- Sessions from before the change keep working, and the next use gives them the new rules.
- An earlier version of the engine doesn't understand the new cookies, so going back to one signs everyone out.
- A browser can still get an old cookie back, if an answer with a renewal is on its way while the same browser signs out or signs in again, and that answer arrives last. No session comes back, because the old one is deleted. After a sign-out, the person stays signed out. After a new sign-in, the browser looks signed out, and the person has to sign in once more.
