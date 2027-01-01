# 0022: The account page and the moderation pages

Status: Accepted, 2026-12-28

## Situation

The account page held everything that needs a session: passkeys, signing out, the review queue, the tags, the vocabulary and the accounts. It got longer with each feature, and people who only write saw a page made for moderators. Nobody could change their display name, and nobody could see what became of their own edits.

## Decision

### `/account` is about its owner

- The page has a heading for each part. "Your account" above them would only describe the last one, so that heading is there for screen readers and doesn't show.
- For someone who may review, the first part is "Moderation". It links to `/admin` and says what waits there.
- "Your edits" lists the latest few with their state. If any wait for review, a link above the list leads to all of those. The full list is at `/account/edits`.
- "Account and sign-in" groups the rest, because people need it less often than their edits. It starts with the display name, the email address and the role. A new account also reads how many more approved edits it needs. `editsStillNeeded` in core gives that number, from the same count that `decideRevisionStatus` uses, so the page can't promise something else than the server does.
- Passkeys, other browsers and this browser are parts of that section, each with its own heading. Signing out of this browser used to look like a part of "Other browsers".

### `/admin` is for moderation

- The pages keep their addresses. `/admin` is the overview, with the heading "Moderation", because most people who get there only review edits.
- `appLayout` puts one menu on every page of the area. `appContext` gives it the parts that the role allows and the number of edits and tags that wait. The menu protects nothing: each route still checks the role itself. If the numbers can't be read, the menu leaves them out. The links back to a list, which stood above the heading of a single account or entry, are gone, because the menu has them.
- A trusted editor may only review. `/admin` therefore sends them on to the review queue, and their pages have no menu. An overview with one entry would only be an extra step. Since [decision 0027](0027-questions-on-pages.md), trusted editors also have the list of answers to add, so they get the overview and the menu too.

### People change their own display name

The form is at `/account/name`. It has a page of its own because it needs room to say what a change does, and because a problem with a name then shows right above its field.

- The name isn't stored with an edit, so old edits show the new name too. The form says so.
- Each change writes a row to `audit_log` with the old and the new name. Two accounts can have the same name ([decision 0018](0018-roles.md)), so someone can pick the name of another person. Admins see the earlier names on the page of the account, and the form tells people that. The names are a list of their own there, and the changes on `/admin/accounts` leave them out, because people change their own names and would otherwise push out what the admins did.
- An account can take five new names a day. The day is one of UTC, as [decision 0017](0017-rate-limits.md) counts. If the limiter fails, the name stays as it is, because nobody needs a new name right now.
- Saving the name that the account has already does nothing and doesn't count.
- The name travels only in the body of a POST request, so it never gets into a URL or a request log.

### A new name makes stored pages stale

The home page and `/recent` print the names of authors. `planNameRender` in core returns exactly these two, and a new list that names authors on another stored page belongs there too.

- A trigger raises the site version when a display name changes ([decision 0016](0016-render-order.md)). It ignores every other write to `users`, because stored pages show nothing else from that table.
- `changeDisplayName` stores the name, writes the audit row and queues the two pages in one transaction. The transaction fails if the site version isn't the one it read first, and then it starts again. Because a new name raises the version, the old name in the audit row is always the one that was replaced. Of two changes at the same moment, the later one wins.
- The transaction also needs the session, so a request that runs while an admin suspends the account changes nothing.
- The request then renders the two pages. If that fails, the name is saved, the pages stay in the queue, and the person reads that they follow later.

### Edits of a page that isn't published

"Your edits" links to edits of new pages, which have no row in `pages` until someone approves them. Their history and revision pages now take the title from the edit and leave out the link to the page, which led to a 404. The history of a page with only rejected edits shows the slug, because a rejected title can be abuse. The author of a rejected edit can read its text again. Before, only reviewers could.

## Options we did not take

- The form for the name on the account page itself. It makes the page longer for something people do once.
- A version in the form, like the forms for roles. Both changes come from the same person, so the last one is what they want.
- The name stored with each edit. Someone who changes their name usually wants the old one gone, and history would still show it.
- Rendering only if the account has a recent edit. It saves two pages at most, and the rule would have to follow the limits of both lists.
- "Admin" as the name of the area. A trusted editor isn't an admin.

## Consequences

- A restore writes "Restored the version of … by …" into the summary of the new edit. That text keeps the name from that time, because revisions never change. Since [decision 0040](0040-removing-an-account.md), new summaries leave out the name.
- The audit log now holds personal data: earlier display names. They go when an admin removes the account ([decision 0040](0040-removing-an-account.md)).
- The counts in the menu cost one or two small queries on each page under `/admin`.
