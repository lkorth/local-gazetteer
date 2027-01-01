# 0040: An admin removes an account

Status: Accepted, 2027-01-01

## Situation

Someone can ask a site to remove their account. An admin could only suspend it, which keeps the email address and the name. The row in `users` can't go, because versions of pages, photos, questions, answers and the log point to it.

## Decision

### What goes and what stays

An admin removes the account on a page below the page of the account, which says what goes and what stays.

- These go: the email address, the display name and the earlier ones, the passkeys, the sessions, the sign-in links for the address, and the region of the sign-up. That region is also in the log row of the sign-up, so it goes from there too.
- Everything that the person wrote or uploaded stays as it is. What waits for review keeps waiting, and a reviewer decides about it as usual. New accounts needed an approval for what is on the site, and trusted ones had our trust. If a trusted account did damage, moderators repair that by hand, because a removal that takes everything back would also lose the good contributions.
- The row stays too, with the id, the date of joining and `removed_at`. It counts as a suspended account with the role new.

Every place that showed the name now shows "Former editor" (`REMOVED_NAME` in core). Display names aren't unique ([decision 0018](0018-roles.md)), so several removed accounts share it. Readers can't tell two of them apart in a history. Admins can, because the log and the lists of changes link to the page of each account. Nothing stops a person from choosing this name, as with any other.

### The rules that exist do most of the work

A removed account is suspended, so the triggers for suspended accounts already refuse a session, a passkey and a higher role. Another trigger makes that permanent: once `removed_at` is set, no update can change it, lift the suspension, set a name or an address or give a role, not even with SQL. The triggers that keep the last active admin and the system account hold as well. An admin can remove their own account while another active admin exists.

A removed account is in no list of accounts and no search. Its page stays, because the log links to it. It says when the account was removed, and it has the past changes and no form.

### One transaction, and the way of a new name

The name is on stored pages, so the removal uses the code of a new display name ([decision 0022](0022-own-account-and-moderation.md)). `storeName` works out the pages, runs the statements in one transaction with the queue, and renders. The name raises the site version, so a render that read the old name can't replace a newer page ([decision 0016](0016-render-order.md)).

The transaction also checks that the sender is still an active admin and that the account has the version that they saw. A request that runs at the same moment comes before the removal, which then takes its result away, or after it, and then finds no session, no link and no active account. As after a suspension, an edit that was already on its way can still arrive. It shows "Former editor".

### The log

A row names the admin, the id of the account and the time. The rows of earlier names stay without the names, so the log still says that a name changed and when. Only the page of an account reads those names, and the page of a removed account doesn't.

An admin gives no reason, unlike for a role or a suspension. The reason is that the person asked, and a text would only be another place for their name.

### The same address can come back

The address can sign up again and gets a new account that nothing connects to the old one. So a removal would also end a suspension. The page warns the admin when the account is suspended, and they decide. If someone suspends the account while the page is open, the form is refused and comes back with the warning.

### The summary of a restore has no name

A restore wrote "Restored the version of … by …" into the summary, which never changes. New summaries leave out the name, for everyone. The history shows who wrote the older version anyway.

## Options we did not take

- A list of blocked addresses, or of their hashes, so that a suspended person can't come back. It would keep the one thing that the removal is for.
- Refusing to remove a suspended account. Someone who was suspended can have a right to this too, so the admin decides.
- A button for the person, a waiting period, an export or an undo. Each needs rules of its own, and a request to an admin works without them.
- A number or the id after "Former editor". It would tell readers which edits belong together, and that helps to find out who someone was.
- Deleting the rows of earlier names from the log. The names are what has to go, and the log keeps its rows.
- Taking the region out of every row that the person's actions left in the log. No page shows it, and it's the same for everyone in that region.

## Consequences

- The name stays where someone wrote it as text: in pages, in summaries, also of old restores, in questions and answers, in the credit of a photo that names its maker, and in reasons. [Personal data](../personal-data.md#when-someone-asks-to-have-their-account-removed) lists these places.
- A photo that someone took themselves is credited to "Former editor". If its license needs the name, an admin has to agree that with the person first.
- An import can make the id of an account out of a name, and ids never change. Such an id stays in the database and in the addresses of the admin pages.
- A backup from before the removal brings the account back. After a restore, an admin removes it again.
