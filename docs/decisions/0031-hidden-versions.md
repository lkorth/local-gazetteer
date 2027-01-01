# 0031: Hiding the text of a version

Status: Accepted, 2026-12-31

## Situation

A moderator can take someone's private address off a page with an edit. Everyone could still read it in the history, in the comparison with the next version, and by restoring the old one. Nothing is ever deleted from the history, so a site needs a way to keep a text from readers without that.

## Decision

Moderators and admins can hide a version of a page. The history keeps the entry with its time and its author, and says that a moderator hid it. Nobody can read, compare or restore the version after that, not even its author. Only an admin can read a hidden text or show it again. The roles are in `canHideVersions`, `canReadHiddenVersions` and `canShowVersions` in core.

### What is hidden

- One mark, the column `hidden` of `revisions`, covers the source and the summary together. The title of a version is a part of its source, so the site doesn't show that either. The text stays in the database, because revisions never change.
- A comparison shows the lines of both sides. So the version after a hidden one says that its changes can't be shown, and the editor says the same after a conflict that starts from a hidden version.
- The current version can't be hidden, because readers see it on the page. The moderator edits the page first.
- An edit that waits for review is rejected when someone hides it, with the versions that it replaced, as in any other rejection. Edits that were rejected or replaced can be hidden too.

### The form works on a range

Each version has the whole text of the page, so a detail that came with one version is also in the later ones. The form at `/admin/versions/<id>` therefore offers the version and every later one before the current version. It adds the edits that never went live and started from one of them, what the same authors sent after that, and everything that the author of the version sent and that never went live (`versionsWithText` in core). All of them are checked, and the moderator can uncheck some.

A detail can also be in a version that has nothing to do with this one: someone restored the old text and that edit waits for review, copied a line by hand, or had written it earlier. So the form looks for the text too. It takes the lines that the version brought, which means that neither the version before it nor the current one has them (`linesToFind` in core), and offers every other version that has one of them in its text or its summary. Those are checked as well, and the form names the line, so that the moderator can see if it says anything. Lines without a letter or a number, choices from a list such as the kind of page, and a title that says the same as the web address don't count. An edit that never went live and is an exact copy of a version in the range is offered too, because someone can have restored a later version that says the same thing in other words.

The database does this search, so the texts of a long history don't get into the memory of the Worker. A line also counts inside a longer line, unless the version brought more than 20 lines. Then only whole lines count, because the search would take seconds on a long page.

Above the list, the form names the lines that the version added and that the page still has, because hiding doesn't change the page. The comparison is by whole lines. A detail that is now part of a longer line isn't found, and the form says so.

The form carries a hash of the state of the page: its versions in order, what became of each one, which are hidden, which is current, and the last time that someone hid a version or showed it again. Without that last part, an old form could hide a version again that an admin had just shown. The transaction compares the state itself. If someone published, restored, approved, rejected, replaced, hid or showed anything in between, nothing is hidden, and the form comes back with the reason, the new list and the boxes as they were. A version that is new in the list is checked.

### The type has no text

`getRevision` returns a version without `source` and `summary` if it is hidden. They aren't empty, they don't exist in that type, so the compiler finds every place that reads a version and has to say what happens then. The queries of the lists return no summary for a hidden version, so its text doesn't leave the database. Two methods of `D1HiddenVersions` read it: `read`, for the page of an admin, and `withText`, which looks for its lines in other versions and returns no text that only a hidden version has.

A test puts a word into versions, hides them, and asks every route of the app for it, as a stranger, the author, someone whose edit started from a hidden version, a trusted editor and a moderator. It goes through the list of routes, so it covers a new one too. Other tests take the check out of one query at a time and make sure that the first test would notice.

### The database decides

- A trigger refuses a change of the mark unless the last row about this version in `audit_log` names the same change and an active moderator or admin. So nobody can hide a version without a trace, also not with SQL.
- Other triggers refuse to hide the current version, to publish a hidden one, and a hidden edit that waits for review.
- A restore names the version that it restores. If a moderator hid that version in the meantime, the insert fails, and the person reads why.
- The home page and the recent changes show summaries. Hiding a published version raises the site version and queues both pages in its transaction ([decision 0016](0016-render-order.md)). No page of the history is stored or cached.

### Reading a hidden text

An admin opens the page of the version and presses a button. Opening the page shows no text, so nobody reads it by accident. Each reading writes a row in the audit log, in the transaction that gives out the text. The row names the version and never the text. Moderators and admins see on the page who read it and when. An admin doesn't have to give a reason, because the name and the time are enough to ask.

### What moderators read

A reason is required, and the form asks not to repeat the details in it. Moderators and admins see it on the page of the version, as with hidden photos and questions. Everyone else only reads that a moderator hid the version. After hiding, the page says that search engines and people's devices can still have a copy.

## Options we did not take

- Deleting the text. A mistake, or a moderator who means harm, would destroy history for good, and every rule about revisions that never change would need an exception. A site that has to erase something by law still needs its own way to do that.
- Hiding a source and a summary separately. A moderator would have to think about each one, and a forgotten summary would still show the detail.
- Letting the author read it. The author can be the one who wrote down someone else's address, and could then still show it to others on the site.
- Hiding single lines. Every later version and comparison would need the same lines found and removed, and a small change to a line would get past that.
- Letting moderators show a version again. Showing someone's address again by mistake does more harm than waiting for an admin.

## Consequences

- People can't see what changed between a hidden version and the next one. Hiding only what's needed keeps the history useful.
- The search finds lines, not meanings. A version that says the same thing in other words, and isn't in the range, isn't offered. The moderator has to open that one too.
- A version that brought many common lines, such as a heading that the page had before and doesn't have anymore, leads to many other versions. All of them are checked, so the moderator has to look at the list before sending the form. Only an admin can show a version again, one at a time.
- New tags of a hidden version stay. Publishing it put them on the list of tags as proposals, and nothing leaves that list. If a tag has a detail in its name, a moderator can reject it on the page for tags. The site doesn't show it to anyone else then, but the moderators still see it in their list.
- Search results come from a cache, so they can show a text for up to a minute after an edit took it off the page.
- Someone who kept a copy of the text can put it back with a new edit. The page after hiding suggests to protect the page.
- A copy of the database has the text, and so have its backups. After the database goes back to an earlier state, versions that were hidden since then show their text again, so they have to be hidden again.
