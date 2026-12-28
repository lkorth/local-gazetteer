# 0023: Protected pages

Status: Accepted, 2026-12-28

## Situation

Whether an edit waits for review depended only on its author. A trusted account could change any page at once, also a page such as the writing guide, whose text is a rule for everyone. A site needs a few pages where a second person reads every change first.

## Decision

### Moderators and admins protect a page

- Protection has one level. On a protected page, edits by new and trusted accounts wait for review. Edits by moderators and admins go live at once, as everywhere.
- Only moderators and admins approve or reject those edits. Otherwise one trusted account could approve the edit of another, and the page would be as open as before.
- An edit that waited before the page was protected needs a moderator too. When the protection ends, any trusted editor can review what still waits, but nothing goes live on its own.
- A new account that has enough approved edits still waits on a protected page. Its approved edits there count toward the trusted role.
- Only a page that exists can be protected. The protection belongs to the slug, so a new title keeps it. The description page of a retired entry keeps it too, and the replacement of the entry doesn't get it.

### The database decides

- The table `protected_pages` holds the slugs. The rules are in core, next to the ones for new accounts, and every route asks them. A route reads the table before it writes, though, and the protection or a role can change in between.
- A trigger therefore refuses a published revision on a protected page if its author isn't an active moderator or admin in `users` at that moment. It covers every way to publish a new edit: the editor, a restore, the JSON API and scripts. `submitRevision` then stores the edit as one that waits, so its author loses nothing.
- If someone else changed the page as well, the edit is a conflict, as anywhere else, because nobody could approve an edit of an old version. The trigger runs after the insert, so the unique index on `parent_revision_id` finds the conflict first, and `submitRevision` reads the page again before it stores the edit. The author gets their text back, with the notice about approval.
- An approval and a rejection now write their audit row in their own transaction. The query for that row finds an actor only if the account is active and may review this page. Without an actor the row is refused, and the whole transaction with it. This holds for every page, so a reviewer who is demoted or suspended in the middle of a request can't decide any more, which [decision 0018](0018-roles.md) had accepted before.
- The engine publishes a new title of a description page as the `system` account, which has the admin role, so protection doesn't stop it.

### Where people see it

- The menu, the overview and the pages for moderators say "protected", because they need a short name, and the overview and the list explain it in one sentence. "Pages that need approval" would sound like pages that wait for a review. Editors read the plain sentence "Every change to this page needs approval" instead.
- The editor says above the form that the change will wait, before the person starts to write. The page for restoring an old version says it too.
- The history of a page has a link to the form for moderators and admins, and says whether the page is protected. Reading pages show nothing, so protecting a page renders nothing.
- `/admin/protected` lists the protected pages, with the last reason and who gave it.
- The review queue of a trusted editor leaves out the edits that they can't decide, and the numbers in the menu and on `/account` count the same edits. If they open the address of such an edit, the page explains why it needs a moderator. A reviewer who loses the role in the middle of a decision reads that instead.
- Only moderators and admins see the reason. The form tells them who reads it.

### A form from before another change is refused

Every change needs a reason and writes a row to `audit_log` in its transaction. The id of the last such row for the page is the version that the form carries. The transaction refuses another version, and also a page that isn't in the state that the form started from, because a change by SQL leaves the version as it was. The person then gets the form back with their reason. As with suspensions, the page offers only the opposite of what is set, so if two moderators protect the same page, the second one gets a new form without their reason.

## Options we did not take

- A column on `pages`. Every write to that table raises the site version and makes running publishes start again, although no stored page shows the protection.
- A check of the reviewer only in the Worker. The protection can start between that check and the approval.
- Refusing the edit if someone protects the page while it is published. The author would have to send it again to get the same result.
- A page that trusted editors can still review. It would only make each edit wait for any second person, and nobody asked for that.
- Showing the reason in the editor. Moderators would then write it for a different reader, and the notice says already what happens to the edit.
- A column with a version in `protected_pages`. It would have to stay after the protection ends, so a row would no longer mean that the page is protected.

## Consequences

- Protected pages depend on moderators and admins who look at the queue. On a site without any, such edits wait forever.
- Scripts that call `submitRevision` follow the same rules, by the author that they name. A script that calls `approveRevision` has to name an account that may review the page.
- Only the audit log knows who protected a page and why. If rows are deleted from it, the list shows the page without them.
