# 0008: A form editor first, with sign-in by email link

Status: Accepted, 2026-12-20. [Decision 0009](0009-javascript-on-reading-pages.md) replaces its rule that reading pages allow no scripts. [Decision 0017](0017-rate-limits.md) replaces the hourly limit for sign-in links.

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
- If someone else publishes first, the form comes back with the author's text. It also shows a diff of the other edit and uses the newer revision as its base. Automatic merging is later work.

Sign-in:

- Sign-in uses a link sent by email. The same link creates the account the first time. No passwords are stored.
- A link works once, for 15 minutes. The link opens a page with a button, so a mail scanner that opens the link does not use it up. One address can get a limited number of links per hour.
- Sessions live in D1. The cookie holds a random id, and D1 stores only its SHA-256 hash. Each session has a CSRF token for forms. Every request that changes state must also pass an Origin test.
- An instance sends email through a `Mailer` that it passes to `createWorker`. On a local development server, the development mailbox at `/login/dev-mailbox` keeps the email instead.

Review, history and restore ship with the editor. The first edits of a new account wait for review. Without a review queue, nobody can publish them. History and the diff view are public, except the text of a rejected edit. Restore publishes an old version as a new revision.

## Options we did not take

- A visual editor now (Milkdown, TipTap). It needs JavaScript to edit at all, and the round trip through Markdown needs careful testing on real pages. The form does not block it: a visual mode can later replace the text area and send the same fields.
- CodeMirror now. It helps experienced editors, but it adds a bundle and makes the plain form depend on a script.
- Passkeys first. They need JavaScript on the sign-in page, a WebAuthn library in workerd and a credentials table. Email links come first because every account needs a working email address for recovery anyway. Passkeys can be added later, beside the email links.
- Sessions in KV. KV reads are faster, but KV is eventually consistent, so a sign-out takes time to reach every data center.

## Consequences

- Production sign-in needs a mail provider. Without a `Mailer`, the sign-in page says that sign-in is not available.
- The dynamic pages (`/edit`, `/login`, `/account`, `/admin`) read D1 on every request. Search engines are asked to skip them.
- The form is the editor's contract. A visual editor or a map picker for the location must send the same fields.
