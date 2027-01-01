# Testing

Every feature ships with tests, and bug fixes start with a failing test. This document describes the test layers and the rules for each one.

## Layers

| Layer       | Where                                                                         | Runs in                                  | Command     |
| ----------- | ----------------------------------------------------------------------------- | ---------------------------------------- | ----------- |
| Unit        | `packages/*/test` for core, render, editor, reader, map, offline and passkeys | Node.js                                  | `pnpm test` |
| Integration | `packages/server/test`                                                        | workerd, with local D1, R2 and Cache API | `pnpm test` |
| Content     | `apps/example/test`                                                           | Node.js                                  | `pnpm test` |
| End-to-end  | `apps/example/e2e`                                                            | Chromium against a seeded local stack    | `pnpm e2e`  |

All layers run without a Cloudflare account.

## Coverage thresholds

If a package drops below its threshold, `pnpm test:coverage` fails. The thresholds are in each package's `vitest.config.ts`.

| Package              | Lines | Branches |
| -------------------- | ----- | -------- |
| core                 | 95%   | 90%      |
| render               | 95%   | 90%      |
| editor               | 95%   | 90%      |
| map                  | 95%   | 90%      |
| offline              | 95%   | 90%      |
| passkeys             | 95%   | 90%      |
| server               | 90%   | 80%      |
| example (seed tools) | 90%   | 80%      |

Do not lower a threshold to make a change pass. If code cannot be reached by a test, delete it or explain why in a comment.

## What each layer covers

### core

- Every validation rule in the configuration and frontmatter, with one test per error message.
- The sanitizer against known attacks: script tags, event handlers, `javascript:` and `data:` links, iframes, SVG and forms. Add a case for every new attack you learn about.
- The ids of sections (`section-links.test.ts`): headings in any alphabet, equal headings, headings with the words of an id of the page or of a footnote, and every form of a link to a section.
- Wiki links: resolution, labels, red links, and code blocks that must stay untouched.
- `planRender` for each kind of change: new page, body edit, move, link change and title change. `planVocabularyRender` for each kind of change to the vocabulary.
- `checkContent`, the check that the content tests of Anytown and of other instances use: each problem it reports, and correct pages that look like one, such as a footnote in a code block. [Instances](instances.md#checking-the-content) explains how to use it.
- References (`references.test.ts`): what the form writes comes out of `renderMarkdown` as typed, and adding, changing and removing leave the rest of the text alone, also with code, several paragraphs, missing and double definitions and Windows line endings. The same for list items, page links and hints.
- The merge of two edits (`text-merge.test.ts`, `page-merge.test.ts`): unit tests for each rule, and rules that must hold for many random texts, for example that every line of the three texts is in exactly one part of the result. A failure names its seed. After a change to the merge, run more seeds by hand, from `packages/core`:

  ```sh
  MERGE_SEEDS=5000-25000 pnpm exec vitest run test/text-merge.test.ts
  ```

- The line diff, the conversion between form fields and page sources, and the sign-in rules (tokens, sessions, display names, redirect paths).

### render

- Every picture on a page has a width and a height, so text doesn't jump while the page loads.
- Golden files in `packages/render/test/golden` pin the full HTML of a page and of the home page. Review every diff to them like code.
- Escaping of every value that comes from users.
- Determinism, and dates in the locality's time zone.
- The editor, sign-in, history and review templates: escaping, including a body that tries to close the text area.
- `structure.test.ts` checks every template for one main heading, no skipped heading level, unique ids and a label for each field. It fails for a new `render…` function that has no page in its list. It also checks that each problem in a form is tied to its field and links to it, with the real messages from core, that no problem links to a field that the form leaves out or hides for the chosen kind of page, and that at most one element of a page takes the focus.
- The problems of the editor use the labels of the form, also those of an instance, and never a key of the frontmatter.

### editor

- The draft store over a fake storage: several drafts of a page, two tabs, drafts from an earlier version of the script, damaged drafts, a full storage and the cleanup at sign-out. What the offer says about the start of a draft.
- The session of one open editor: offers, restores, failed saves, and which draft goes when an edit arrives. `main.ts` connects it to the page. The end-to-end tests cover it.
- The size budget of the editor script.
- The visual editor (`visual-*.test.ts`). Odd texts and random ones go through the code that the page uses: open, one change, save. Every other block has to come back as it was, once, and `renderMarkdown` has to show the same. The random texts repeat lines, so a line that comes twice fails too, and they have link definitions right above and below other blocks. The other tests cover pasted HTML, references on the clipboard, the places of the cursor, and the size budget. `visual/testing.ts` is the editor without a page, and instances can use it for their own pages.

### map

- The style is valid MapLibre, takes every color from the theme and names no other server.
- Each of the three scripts stays within its size budget, and they name each other by hash.
- The history that the map leaves out at first: the list without it, and a browser that keeps the reader's choice or refuses to.
- Groups are only on the map of the locality, and a press opens the nearest place or group.
- The point of the picker stays inside the bounds of the map.
- `start.ts`, `map.ts`, `controls.ts`, `icons.ts` and `picker.ts` draw on the page, so the end-to-end tests cover them.

### reader

- The search suggestions and the links to map apps, as functions that need no page.
- The words for relative times around midnight in the locality, both clock changes and a wrong clock. Each test passes the current time in.
- Which tables and blocks of code are a stop of the Tab key.
- The size budget of the reader script. `main.ts`, `offline.ts` and `times.ts` work on the page, so the end-to-end tests cover them.

### offline

- Which requests the service worker handles, and which pages it keeps, over fake browser caches: replaced pages, pages that are gone, the limits, a new release and a full device.
- The size budget of the service worker. `worker.ts` connects the logic to the browser, so the end-to-end tests cover it.

### passkeys

- The message for each error of the browser and for each kind of answer from the server, and the size budget of the script. `main.ts` asks the browser for a passkey, so the end-to-end tests cover it.

### theme-default

- Every built-in theme builds and keeps the rules of `checkTheme`. The starter stylesheet in [Themes](themes.md) does too.
- Every class in `theme.css` is in a template or a browser script, and every class in another theme is in `theme.css`. A renamed class then fails a test, and no rule stops working in silence.

### server

Tests run inside workerd through `@cloudflare/vitest-plugin`. Before each test, `test/apply-migrations.ts` resets all storage and applies the migrations again, so tests never share data.

- The write path end to end: revision storage, publishing, review holds, refusals, and the exact list of rendered and purged targets.
- Changes to the vocabulary. For each kind of change, the stored pages must equal the pages of a full rebuild.
- The order of renders (`render-order.test.ts`). Each test stops one request after it read its data, lets another one finish, and then lets the first one go on. When you add another way to write stored pages, add such a test.
- The same with several requests at once, in a random order (`random-order.test.ts`). Every call to D1, R2 and the edge cache waits for its turn, and a random number generator picks the next one. Some calls fail, some pages fail every time, and some requests stop halfway. When all requests have ended, each stored page and each copy at the edge must equal a fresh render from the database or be in the queue. After the queue is rendered, all of them must be equal and the queue must be empty. No revision may give a description page a name that its entry does not have at that moment. The name of each test holds its seed, and a seed always gives the same run. After a change to the write path, run more seeds by hand, from `packages/server`:

  ```sh
  VITE_RENDER_SEEDS=1000-1300 pnpm exec vitest run test/random-order.test.ts
  ```

- Pages that once stayed old with an empty queue (`render-repair.test.ts`): a restore of the database, a title that changes with its entry, and failures in `rebuildAll`.
- Full rebuilds in parts (`site-rebuild.test.ts`): the same pages as `rebuildAll`, a publish or a second start in the middle, a Worker that stops in each step, a page that always fails, outages of storage of any length, purges that fail and how many there are, two jobs at once, rows that an earlier rebuild left, a manifest that can't be read, a restored database, and an admin who signs in while the bucket is empty. `random-order.test.ts` starts them too, some of them on a database that went back to an earlier state.
- The render queue: retries by the next publish and by the scheduled job, a Worker that stops after the transaction, and a page that always fails.
- The read path through the real Worker (`exports.default.fetch`): headers, ETags and 304 responses, HEAD requests, the edge cache and purging, redirects and 404 pages.
- The append-only rules in the schema.
- The longest text of a page (`statement-length.test.ts`): the longest rows fit in one SQL statement, and a page from before the limit still opens and can be edited down.
- The Cloudflare purge client against a fake `fetch`.
- Sign-in through the development mailbox, expired and reused links, and refused cross-site requests.
- How long a session lasts (`sessions.test.ts`), with a fake clock and a browser that drops its cookie when it ends: renewals, the limit of one year, an answer that got lost, a session that ends while a request runs, requests at the same moment, and a renewal that fails.
- The rate limits: 429 above each limit, the next period with a fake clock, requests at the same moment, the daily secret, a limiter, R2 or D1 that fails, and no IP address in D1, in R2 or in the log. The search tests count with a stand-in for the binding that uses the fake clock, and one test uses the real binding.
- The limits by location (`geo-gate.test.ts`), with the location that Cloudflare would report. Two tests go through every route of the app and compare what answers from outside with a list, so a new route fails them if it isn't behind the limits. The others cover each role, the edge cache, the privacy page and what stays closed around it, the text of refused forms, new accounts and the cookie for local development.
- Search engines (`search-engines.test.ts`): each one with a right and a wrong address, a list that is missing, old or broken, `/robots.txt` and the header for the others. No test asks a real search engine.
- Passkeys (`passkeys.test.ts`). `authenticator.ts` imitates a device with a real key, and each test breaks one part of its answer. The tests cover each check of an answer, challenges that are old, used or from another browser, a passkey that belongs to someone else, a suspension at every moment, and addresses where passkeys do not work.
- The offer of a passkey (`passkey-offer.test.ts`): who gets it, what counts as an answer, two links at the same moment, a database that fails, and paths that leave the site.
- Roles and suspensions: who may change them, the audit log, forms that are out of date, open sessions, and the last active admin, also when two changes come at the same moment.
- People whom an admin adds (`added-accounts.test.ts`): who may add and remove them, the first sign-in from outside with each role, similar addresses, an address that has an account, a removal, a sign-in or a second admin at the same moment, an email that fails or whose result nobody knows, the daily limit, and no address in a log, the audit log or a URL.
- The account page and `/admin` (`own-account.test.ts`): the number of edits that a new account still needs against what the server does, the list of own edits, pages that are not published, and the menu for each role.
- Protected pages (`page-protection.test.ts`): every way that an edit can go live, the queue and its numbers for each role, edits that waited before the protection, the form, changes of the page, the protection, a role or a suspension while an edit is published or reviewed, and two decisions about one edit.
- Hidden versions (`hidden-versions.test.ts`): every route for each kind of visitor, which must not show the text, and the same with the check taken out of one query at a time. Copies of the text in other versions, the form, its problems, the log of who read a hidden text, the triggers, a page with hundreds of versions, and a publish, a restore, a decision, a newer edit, a changed role, a conflict in the editor or a second moderator at the same moment.
- Photos (`photos.test.ts`): files with a location, whose sizes and original must hold none of it, wrong and damaged files, forms that break off, many uploads at the same moment, a suspension during an upload, addresses of photos that wait or were removed, every decision for each role, a deletion by the uploader in every state, sizes that are made again while the job or a reviewer is at work, failures of R2 and of the binding, and the cleanup. The binding is the offline version of wrangler. It makes real files, but it ignores the quality.
- The source of a photo and corrections of its details (`photo-details.test.ts`): wrong addresses in the form and in a script, the migration on photos in every state, deletions by the Worker from before it, the pages that a correction queues, the log, who may correct, and another correction, a decision, a deletion or a publish at the same moment. The hostile addresses are in `photos.test.ts` in core.
- Corrections on the site (`photo-corrections.test.ts`): each role with a photo in each state, a correction that applies at once and one that waits, its replacement, approval, rejection and withdrawal, a newer correction, a moderator, a deletion, a changed role or a suspension at the same moment, no words left after a deletion or a rejection, the limit, and the Worker from before the migration.
- Photos in the text of pages (`photos-in-text.test.ts`): what each visitor sees of a photo in each state, in a page, a preview, an old version and the review queue, the pages that a decision renders, a publish and a removal at the same moment, and the number of queries.
- The main photo of a page (`main-photo.test.ts`): the same states, with the tags for link previews and the structured data, the lists, which must not have it, the search results, which show it only while it's public, and the choice in the editor after a problem, a conflict or an old session.
- Questions (`questions.test.ts`): every address, stored file and copy at the edge that could show a question in each state, every decision for each role, a form that comes twice, and the limits. For edits that answer a question: the review, a question that someone closes, hides or withdraws while the edit waits or in the middle of a publish, and a question that comes at the same moment. Another test runs the SQL in [Deploying](deploying.md#questions) for a site with a page named "questions". `random-order.test.ts` asks, answers and hides questions too.
- The import of questions (`question-import.test.ts`): a list with problems, an account that can't ask, a second run with questions in every state, a stop in the middle, a change of the account, a page that goes away or a second import during the first one, and the number of rows that the queries read on a site with thousands of questions.
- Answers in plain words (`answers.test.ts`): where the words, the author and the flag show in each state of the answer and of its question, every decision for each role, a question that changes while someone writes, a form that comes twice, a decision in the same moment as another one, and the reasons to close that fit the answers.
- Reports (`reports.test.ts`): each kind, with and without an account, things that the visitor can't read, a form with every problem, each limit alone and many senders at the same moment, a limiter or a secret that fails, what is stored and logged, who sees the queue, two moderators at once, a report that arrives in between, the deletion 30 days after closing, and the steps in [Deploying](deploying.md#reports-from-readers) for a site with a page named "report" that has a question.
- A new display name (`display-name.test.ts`): the pages that show it, the audit log, the limit, two changes or a publish at the same moment, and a failure while the pages render.
- A removed account (`account-removal.test.ts`): every row, stored file and page at the edge, which must not have the name or the address, what the person wrote and what waits, who may do it, the last active admin, a suspended account, and a sign-up, a sign-in, a passkey, a new name, a publish, a photo or another admin at the same moment.
- A database that does not answer: a page for a browser and JSON for the API, the text of the editor, and nobody who counts as signed in. Each form that the error page can send again is sent twice, and the second time must change nothing.
- Adding a page (`add-page.test.ts`): the way through the sign-in, titles that give no address, pages that exist or wait for review, similar titles in the real index, and a search that is refused or fails. It also checks that no page can have the first part of a route as its slug.
- Links in the preview (`link-warnings.test.ts`): suggestions for a typo, each kind of link that leads nowhere, a site with many pages, titles or pages that can't be read, sections that a page has or doesn't have, and a publish in spite of the warnings.
- What the job may open (`link-fetcher.test.ts`): each answer of a site, redirects to every kind of address that isn't allowed, names that lead to a private address, a site or DNS that never answers, name servers that contradict themselves, the number of requests, and what a request says about us. The forms of refused addresses are in `link-checks.test.ts` in core.
- Checks of links to other sites (`external-links.test.ts`): addresses that follow an edit, a restore and a restored database, an address that leaves the site and comes back, a site that answers 404 once, many links to one host, redirects to the host of another link, a page with too many links, a page that can't be read or stored, a run without enough requests, two jobs at once, a job that stops halfway, who sees the list, and "This link works" during a check. The sites come from `link-network.ts`, and the configuration of Vitest stops every request that would leave the machine.
- Two people who edit a page at once (`concurrent-edits.test.ts`): changes that fit together and changes that don't, each choice, a third edit while the author decides, and what the form keeps through a preview, a problem, a lost session, an outage, a suspension and a page that gets protected.
- Edits that wait while their page changes (`combined-edits.test.ts`): what the queue shows and what an approval publishes, the history, a page that changes again, two reviewers at once, and a role, a protection or an edit that changes during the approval.
- The editor: preview, publish, review holds, conflicts, lost sessions that keep the author's text, history, restore, the review queue and the JSON API.

### example

- The Anytown configuration is valid, and its Wrangler configuration has the search limit of the engine and the Images binding, and does not log requests.
- `checkContent` finds no mistake in the hand-written pages, for example a link to a page that doesn't exist or a footnote without a definition.
- The hints of the editor find nothing in the hand-written pages.
- Every page goes through the visual editor with one added word, as it is and in the form that people type (`visual-editor.test.ts`). Only the block with the word may differ.
- The generator and the seed plan are deterministic and produce valid pages.
- The tiles of Anytown are an archive that the PMTiles reader accepts.

### End-to-end

Playwright starts its own server on port 8788, with its own state in `.wrangler/e2e-state`, after a fresh reset and seed. It never touches the data that `pnpm dev` uses. To run the tests in two worktrees at the same time, give one of them another port with `E2E_PORT`. Most tests run on a desktop with JavaScript turned off, because every page must work without it. On a phone, the server does the same, so only `reading.spec.ts` and the tests with `@phone` in their name run there too. Add it to the name of a test whose result depends on the size of the screen. `usability.spec.ts` and `themes.spec.ts` check that every page fits a phone. `kinds.spec.ts`, about the fields of each kind of page, and `sections.spec.ts`, about links to sections, run with JavaScript off and on. `drafts.spec.ts` has the drafts with hidden values and the announced note. The tests of the scripts run in a project of their own with JavaScript turned on: the editor's browser drafts and suggestions, the reader script's search suggestions and relative times, the map, the picker in the editor, photos in the editor (`photo-editor.spec.ts`), the list of references, the hints and the forms (`editor-references.spec.ts`), the visual editor (`visual-editor.spec.ts`), and passkeys. With JavaScript, the visual editor opens by itself, so `visualText` in `helpers.ts` is the field to write in, and `textBox` has the Markdown to compare with. A test that types Markdown calls `chooseMarkdown` first. The suggestion, map and picker tests also fail on any Content Security Policy violation.

`offline.spec.ts` has a project of its own, the only one where the service worker runs. In the others it is blocked, because its requests do not reach the handlers that a test sets with `page.route`. The tests cut the connection with `context.setOffline(true)`.

The map of the home page is a canvas, so its tests press a location. The place there can be in a group, so call `openOnMap` in `helpers.ts`, which presses until the card shows. When the map has drawn everything, its element has `data-ready`, and `data-view` with the center and the zoom.

`passkeys.spec.ts` uses the virtual authenticator of Chromium, which answers without a dialog (`addAuthenticator` in `helpers.ts`). One test sends the traffic through another port, as an SSH tunnel does.

With JavaScript on, the first sign-in of an account leads to the offer of a passkey. `signIn` in `helpers.ts` answers "No thanks" and goes on. A test about the offer calls `useSignInLink`, which stops there, with an account of its own.

`themes.spec.ts` opens one page of each layout in every built-in theme. It swaps the stylesheet in the browser, so one seeded site shows them all. It fails if a page is wider than the screen, if a row squeezes a short word over two lines, or if axe finds a problem with the colors or the size of links and buttons. It also checks the header of every theme with large text and with long words, because themes change its layout, and that the menu of Anytown fits on one line of a phone.

`usability.spec.ts` checks what does not depend on the theme. It is described [below](#usability-and-accessibility).

Both read their pages from `theme-pages.ts`. Add a new page with a layout of its own to `THEME_PAGES`, and any other new kind of page to `MORE_PAGES`. The address of a photo is random, so `openThemePage` finds the photos through the list for moderators, and it follows a link to each question.

A test of relative times never uses the real date. `setTimes` in `helpers.ts` gives every marked time on a page the same value, and `page.clock` sets the clock of the browser.

The tests share one database and run in parallel. A test that edits creates its own page with a unique slug, and signs in with a unique `next` path to find its own link in the development mailbox. They also share one client address, and with it the limit for searches. A test that searches many times sends its own `cf-connecting-ip` header, which only a local server believes.

The server runs `e2e/worker.ts`, which serves Anytown as it is and, at `limited.localhost`, Anytown with limits by location. `geo-limits.spec.ts` opens that address and says with a cookie where the visitor is. `usability.spec.ts` checks the page that refuses a reader, because axe needs JavaScript. Both sites share their pages and their cache.

### Usability and accessibility

`usability.spec.ts` opens every kind of page as an admin with JavaScript on. The checks are in `checks.ts`:

- axe finds no problem, with its rules for WCAG 2.2 AA and its best practices, in light and in dark.
- The page has one main heading and skips no level.
- Nothing makes the page scroll sideways or sticks out on the left on a screen of 320 pixels, with text at twice its size, or with a very long word in every place that can hold one. No box cuts off large text.
- The search field in the header shows at least 10 letters, also with text at twice its size on a phone.
- No row squeezes a short word over two lines. With text at twice its size on a phone, this holds only for buttons, counts, badges and the name in a row, because the words of a text can be wider than a box inside a box.
- Nothing lies on a link or a button, where it would take the click.
- Text has at least 16 pixels, and the credit of the map at least 12. Fields need 16 too, because iOS zooms the page for smaller ones.
- Nothing moves when the reader asks for less motion.
- The Tab key stops at every link, button and field in the order of the page, and each one shows a focus ring.

Other tests in the file run the same checks on what shows only after an action, such as a form with a problem, a preview, a conflict or an open list of suggestions. They also cover the skip link, where the focus goes when something closes, forced colors, and touch on the two maps. If you add a state like that, bring the page to it and call `expectUsable`.

If a check has to make an exception, name the reason in a comment next to it.

The tests run only in Chromium. Playwright's WebKit would find bugs in the layout of Safari, but on Linux it needs many system packages, and `pnpm e2e` has to run without them.

#### What the tests cannot find

axe sees only part of the problems. It cannot tell if a label or a text for a picture makes sense, or if the order of a page is logical. No test hears what a screen reader says, and the browser only imitates a phone, so nothing here covers the keyboard on the screen, the toolbars of Safari or large text set in the system.

Before a release, go through this list with VoiceOver in Safari on an iPhone and with NVDA in Firefox or Chrome on Windows:

1. Open the home page. Move by headings and by landmarks. The names say what each part is.
2. Search for a place with the suggestions. The number of suggestions and the active one are read out, and the page opens.
3. Read a page with a table and footnotes. The table is read as a table, a footnote leads to its text and back, and a link to a missing page can be told from the others.
4. Use the map on the home page. You can get past it, the zoom buttons have names, and the card is read when it opens. Everything on the map is also in the lists.
5. Sign in, first with a mistake in the address. The problem is read out, and again at the field. Add a passkey when the site offers one, sign out and sign in with it. Close the browser's dialog once: the message is read out.
6. Edit a page. Choose another kind of page: the note about the fields that go is read out with the menu, and the fields that don't apply are skipped. Go back to the first kind. Cause a problem on purpose, choose a place type and a tag from the suggestions, set the location with the picker and with the two fields, then preview and publish.
7. Leave the editor without publishing and come back. The offer to restore the draft is read out.
8. Open the editor of a page. The visual editor opens without moving the page. Write a heading, a bold word, a list and a table with the keyboard of the phone, with suggestions and autocorrect on, and delete across the end of a list. Tap a link and change it with the button next to it, add a reference, paste from a website, and undo everything. The tools say whether they're on, and Tab leaves the text. Choose "Markdown" after each of these: the text has every word once.
9. Open the history and a revision. Added and removed lines are read as such.
10. Turn the connection off and open a page that you read before. The message about the copy is read out.

On the iPhone, also do steps 2, 4, 6 and 8 without VoiceOver: focus a field and see that the page does not zoom and that the keyboard does not cover the field, and turn the phone on its side. Then set larger text in the system, and in the menu of the page in Safari.

### Theme sheets

Tests cannot tell if a theme looks good. `pnpm themes:sheet` writes one picture for each of the same pages to `apps/example/theme-sheets`, with the themes next to each other: light, dark and a phone. Look at them after a change to `theme.css` or to the markup of a page.

The command starts and seeds the same local stack as the end-to-end tests, so do not run both at the same time. You can also use the site that `pnpm dev` runs and skip the seed, because it [shows your changes](development.md#seeing-a-change):

```sh
SITE_URL=http://localhost:8787 pnpm themes:sheet
```

No test compares pictures with saved ones. Fonts look different from machine to machine, and each wanted change would replace the pictures of every theme.

### Browser

The first run of the end-to-end tests or the theme sheets needs a browser: `pnpm --filter @local-gazetteer/example exec playwright install chromium`.

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request and every push to `main`. The `check` job runs the commands of `pnpm check:all` and `pnpm audit`, and the `e2e` job runs `pnpm e2e`. If the end-to-end tests fail, the run keeps the Playwright report as an artifact.

`.github/workflows/codeql.yml` scans the code with CodeQL, on the same events and once a week. Its results are in the Security tab of the repository.

The repository is public, so pull requests from forks run both workflows. Keep them safe for that:

- Use no secrets, and never run on `pull_request_target`.
- Give each workflow only the `permissions` it needs.
- Pin every action to a full commit SHA, with the version in a comment. Take the SHA from the action's own repository. For an annotated tag, that's the commit (`refs/tags/<version>^{}` in `git ls-remote`), not the tag object.

Both jobs of `ci.yml` cache the pnpm store, and `e2e` also caches the Playwright browsers. To test in another browser, add a project for it to `apps/example/playwright.config.ts`, and add the browser to `PLAYWRIGHT_BROWSERS` in `ci.yml`.

Dependabot proposes updates of actions and npm packages (`.github/dependabot.yml`). Packages that have to move together are in one group. Update Node (`.nvmrc`) by hand. Check the pnpm version in `packageManager` by hand too, because we haven't seen whether Dependabot updates it.
