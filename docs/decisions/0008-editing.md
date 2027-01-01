# 0008: A form editor first, with sign-in by email link

Status: Accepted, 2026-12-20, extended 2026-12-30 with [edits that wait](#edits-that-wait) and [drafts](#drafts-in-the-browser). [Decision 0009](0009-javascript-on-reading-pages.md) replaces its rule that reading pages allow no scripts. [Decision 0017](0017-rate-limits.md) replaces the hourly limit for sign-in links. [Decision 0035](0035-edits-at-the-same-time.md) replaces what happens if the page changed in the meantime.

## Situation

Edits need an author, so editing also needs accounts. There are two choices. The first is the editor: a Markdown source editor such as CodeMirror, or a visual editor such as Milkdown or TipTap. The second is sign-in: passkeys, with email links as the fallback.

The project rules apply to both. Pages work without JavaScript. Diffs stay small and stable. Everything runs locally with no Cloudflare account and no mail service.

## Decision

The editor:

- The editor is a server-rendered HTML form at `/edit/<slug>`. Form fields hold the frontmatter: menus for the page type, the place type and the area, and text fields for the location, tags and summary. A text area holds the Markdown body.
- The form works without JavaScript. Preview renders the body through the real `renderMarkdown` and lists links to pages that do not exist yet. Publish calls `submitRevision`.
- A small script from `packages/editor` adds features on top of the form: drafts kept in the browser, a warning before you leave with unsaved changes, an offline notice and a reset button. The editor pages allow scripts from this site only (`script-src 'self'`). Reading pages still allow none.
- If the frontmatter did not change, `sourceFromForm` in core keeps the stored YAML as the author wrote it. An edit to the text then changes only the text. A changed field writes the frontmatter in the engine's standard form.
- An edit that changes nothing is refused.
- If someone else publishes first, the form comes back with the author's text. It also shows a diff of the other edit and uses the newer revision as its base. [Decision 0035](0035-edits-at-the-same-time.md) replaces this with a merge.

Sign-in:

- Sign-in uses a link sent by email. The same link creates the account the first time. No passwords are stored.
- A link works once, for 15 minutes. The link opens a page with a button, so a mail scanner that opens the link does not use it up. One address can get a limited number of links per hour.
- Sessions live in D1. The cookie holds a random id, and D1 stores only its SHA-256 hash. Each session has a CSRF token for forms. Every request that changes state must also pass an Origin test.
- An instance sends email through a `Mailer` that it passes to `createWorker`. On a local development server, the development mailbox at `/login/dev-mailbox` keeps the email instead.

Review, history and restore ship with the editor. The first edits of a new account wait for review. Without a review queue, nobody can publish them. History and the diff view are public, except the text and the summary of a rejected edit. Restore publishes an old version as a new revision.

### Edits that wait

An edit that waits used to be invisible in the editor. Its author got the published text or a blank form, sent a second version, and a reviewer could approve only one of the two.

- The editor starts from the author's own edit that waits, and says so. The form sends the id of that edit next to the base revision, so the server knows what the text started from.
- If the page changed after that edit, a reviewer can approve it only together with the newer changes, and only if they don't touch the same part. The editor then puts both changes together, as after a conflict ([decision 0035](0035-edits-at-the-same-time.md)).
- If someone else's edit waits, a notice above the form links to it. Everyone can read an edit that waits, unless its author replaced it, so this shows nothing new. If a publish changes the same part, the other edit can only be rejected, and the notice says so.
- A newer version replaces the older ones by the same author. An edit counts as replaced while a later edit of the same page by the same author exists that nobody rejected. This follows from the rows of `revisions` in a query (`REPLACED` in `d1-repository.ts`), and nothing is written. The queue and the counts leave out replaced edits, and the history shows them as "Replaced by a newer version". The `rowid` says which edit is later, because the clocks of two Workers can differ.
- Only its author and reviewers see the text, the summary and the photos of a replaced edit, as with a rejected one. Nobody reviews it any more, so without this rule anyone could keep a text public by sending a harmless version after it.
- A review covers the version that the reviewer saw. A decision about a replaced version is refused, also inside its transaction.
- Rejecting the newest version also rejects the ones that it replaced. Otherwise the last of them would come back to the queue.
- A form that doesn't know about the author's newest version, for example in another tab, can't replace it unseen. The author gets the form back with the changes of that version. The same text a second time stores nothing, unless the page changed: then it makes a version that a reviewer can approve. The insert checks this again, so two requests at the same moment give the same answers.
- The questions that the waiting edit answers ([decision 0027](0027-questions-on-pages.md)) are ticked again, so the new version keeps them unless the author takes a tick away. Only the version that goes live closes questions.
- If a reviewer approves the edit while its author works on the next version, that is no conflict. The approved edit becomes the base.

### Drafts in the browser

- A page can have more than one draft. The script offers the ones it finds. It never saves over a draft that the author hasn't decided about, so what they type in the meantime gets a draft of its own.
- If there's more than one draft, each offer quotes the first line that the page doesn't have, because two drafts can have the same age.
- Restoring a draft swaps it with the text in the form, and that text is offered next.
- If the author ignores the offer and publishes, the offered drafts go once the edit arrived. The draft of a failed publish stays, and so do the others. The tab remembers in `sessionStorage` which draft it sent, so the answer to one tab never removes the draft of another. Without such an answer, a draft arrived if the editor opens with its text and starts from a newer revision than the draft.
- A sign-out deletes all drafts. The other tabs notice it and store nothing from then on.
- A tab saves only over the draft that it saved or restored itself, so two tabs never save over each other.
- A draft keeps what it started from: the published revision, and the author's edit that waited. A restore puts both back into the form, and the server then finds what the text misses. The offer also says so if they differ from the form.
- If the browser can't store a draft, the editor says so, and it warns before the author leaves the page. An older stored text stays, because it may be the only copy.

## Options we did not take

- A new status for a replaced edit. The table has a `CHECK` on the status, so this means building `revisions` again with its triggers and indexes, and it's hard to take back. The query needs no migration.
- Marking a replaced edit as rejected. Its author would read that a reviewer turned it down.
- Changing the edit that waits in place. Revisions are append-only, and a reviewer could approve a text that they never saw.
- Locking the form until the author decides about a draft. It needs no second draft, but it stops everyone who only wants to write.
- A visual editor now (Milkdown, TipTap). It needs JavaScript to edit at all, and the round trip through Markdown needs careful testing on real pages. The form does not block it: a visual mode can later replace the text area and send the same fields. [Decision 0037](0037-visual-editor.md) added one.
- CodeMirror now. It helps experienced editors, but it adds a bundle and makes the plain form depend on a script.
- Passkeys first. They need JavaScript on the sign-in page, a WebAuthn library in workerd and a credentials table. Email links come first because every account needs a working email address for recovery anyway. Passkeys can be added later, beside the email links.
- Sessions in KV. KV reads are faster, but KV is eventually consistent, so a sign-out takes time to reach every data center.

## Consequences

- Production sign-in needs a mail provider. Without a `Mailer`, the sign-in page says that sign-in is not available.
- The dynamic pages (`/edit`, `/login`, `/account`, `/admin`) read D1 on every request. Search engines are asked to skip them.
- A script that sends two edits of a page in the name of one account replaces the first one while it waits. This holds for the JSON API and for a restore too.
- The form is the editor's contract. A visual editor or a map picker for the location must send the same fields.
