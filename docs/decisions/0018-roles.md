# 0018: Admins give roles and suspend accounts

Status: Accepted, 2026-12-24

## Situation

Moderators and admins decide about the vocabulary ([decision 0010](0010-vocabulary-as-data.md)), but only a change in the database made someone a moderator or an admin, or suspended an account. The person who runs a site can't always write SQL, and such a change left no reason behind.

## Decision

### Admins give and remove every role by hand

- Only admins change roles, including the admin role. The first admin comes from the bootstrap command and can make others.
- Every change needs a reason. It writes a row to `audit_log` with the admin, the account, the old and new value and the reason, in the transaction of the change.
- `/admin/accounts` shows the admins and moderators, the other accounts in pages, and the latest changes. The page of an account has a form for the role, a form for the suspension and the account's past changes.
- A change works on the person's next request, because every request reads the account with its session.
- A suspension also deletes the sessions, as before. A trigger refuses a new session for a suspended account, so a sign-in that runs at the same moment leaves none that would work again after the suspension.
- A request that was already running when its author was demoted or suspended still finishes. One edit, review or change to the vocabulary can therefore land just after. We accept that, because history and the audit log show it and an admin can undo it. Only changes to accounts check the sender again in their transaction. Since [decision 0023](0023-protected-pages.md), reviews do that too, and so do edits of protected pages.
- An admin can give up their own role while another active admin exists.

### The site always keeps an active admin

- D1 triggers refuse any write that leaves no active admin: a lower role, a suspension, the removal of the email address or a deleted row. D1 runs one write at a time, so this also holds when two admins give up the role at the same moment.
- An account without an email address, or with an empty one, doesn't count, because nobody can sign in to it.
- The system account owns the pages that the engine creates. It doesn't count as an admin, and the admin pages don't show it. Triggers refuse to delete it or to change its id, role, status or email address.
- The transaction also checks that the sender is still an active admin. If two of three admins demote each other at the same moment, only the first change counts.

### A form from before another change is refused

`users.version` rises with every change of the role or status, through a trigger, so automatic promotions and changes by SQL count too. Each form carries the version it was made from, and the transaction refuses another one. The admin gets the form back with their text and the account as it is now.

The page of an account offers only the opposite of its status. If two admins suspend the same account, the page that the second one gets back therefore offers to lift the suspension. That form never holds the reason they typed, whatever the problem was, because one more press would then undo what both admins wanted.

### An account that goes back to new starts over

A new account becomes trusted after `moderation.editsUntilTrusted` published edits. Someone whom an admin sets back to new usually has more than that already, so their next edit would go live and promote them again. A trigger therefore stores the number of published edits at that moment in `users.edits_before_new`, and only later ones count. The edits wait for review again, and enough approved ones make the account trusted, as with any new account.

### Email addresses show in one place

- Two accounts can have the same display name. The lists show the role, the number of published edits and the date of joining, which is usually enough to tell them apart. The list of changes links both people to their pages.
- The page of one account also shows its email address, because giving the wrong person a role is worse than showing an admin the address. Lists never show addresses, and moderators don't see them. Since [decision 0030](0030-accounts-that-an-admin-adds.md), one list does: the people whom an admin added and who have no account yet.
- The search takes a part of the display name or a whole email address. A part of an address finds nothing. The search is a POST form, so no name or address gets into a URL or a request log. The URL of an account holds its random id.
- The pages send `Cache-Control: no-store`. An admin who is signed out while they fill in a form gets the text back, with nothing about the account.

## Options we did not take

- Moderators who manage the levels below their own. It saves admins work, but it needs more rules, and it can be added later.
- Roles earned through points. They need the points first.
- A check for the last admin in the Worker, before the write. Two requests at the same moment both pass it.
- An account that an admin sets back to new and that never becomes trusted on its own. It needs a second kind of "new", and someone who improved would wait for an admin to remember them.
- The old role and status in the form instead of a version. A form then looks current when an account changed and changed back.

## Consequences

- If every admin loses access to their email address, SQL is still the way to recover. [Security](../security.md#recover-a-site-with-no-reachable-admin) has the statement.
- A suspended account can't get a higher role. An admin lifts the suspension first.
- The reason is free text, so an admin can write personal details in it. The form asks them not to.
- Automatic promotions write no row to the audit log, as before.
- The search ignores case only for the letters A to Z, because SQLite does.
