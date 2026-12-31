# 0027: Questions on pages

Status: Accepted, 2026-12-29

## Situation

A page often lacks something that a neighbor knows, and the reader who notices it can't always fix it. There was no way to say "this is missing" without editing the page, so nobody else learned about the gap.

## Decision

Anyone with an account can ask a question about a page. The page shows its open questions, `/questions` lists those of all pages, and an edit answers them. The history of the page then says which question an edit answered.

A question isn't part of the page's Markdown, and asking one makes no revision.

### What a question is

- A plain text of up to 500 characters, never Markdown. Templates escape it, and an address in it is no link, so a question is worth nothing to a spammer.
- One of four types: something is missing, needs a source, looks wrong, or memories or photos wanted.
- The whole page or one of its sections. The question keeps the heading as text. If the heading changes or goes later, the question still shows the old one.
- Nobody can reword it. Its author can withdraw it and ask again, so the answers, the review and the history all refer to the same words. Triggers enforce this.

A question can be about any page that readers can open, also the description of an area or a tag, and also a protected page.

### The states

| State       | Who sees it                  | What comes next                                                      |
| ----------- | ---------------------------- | -------------------------------------------------------------------- |
| `waiting`   | Its author and reviewers     | A reviewer approves or rejects it, or the author withdraws it        |
| `open`      | Everyone                     | An edit answers it, a reviewer closes it, or the author withdraws it |
| `closed`    | Everyone, at its own address | A reviewer can open it again                                         |
| `rejected`  | Its author and moderators    | A moderator can show it                                              |
| `hidden`    | Its author and moderators    | A moderator can show it again, in the state that it had              |
| `withdrawn` | Its author and moderators    | Nothing                                                              |

- A closed question says why: an edit answered it, it's a duplicate, or nobody can answer it.
- The question of a new account waits, as its edits do. Approved questions don't count toward the trusted role, because a good question says little about how someone edits.
- Reviewers approve, reject, close and reopen. Only moderators and admins hide a question or show it again, with a reason in the audit log. Other reviewers see that it was hidden, but not the reason. `ACTIONS` in `packages/core/src/questions.ts` has these rules, and a trigger allows only the same steps.
- The transaction of a decision checks the role of the person and the version of the question. So a form that's out of date changes nothing, and neither does someone who just lost the role.
- The same account can't have the same question open twice on one page. A form that's sent twice therefore leads to the question that exists.

### Answering with an edit

- The editor lists the open questions of its page with a box for each one. A link from a question opens the editor with the box ticked, also after a sign-in.
- The revision keeps the ids of the ticked questions in `question_ids`, which never changes. So an edit that waits for review still has them when someone approves it.
- The transaction that publishes the edit closes the questions and writes a row to `question_edits` for each one, with a copy of its text. The table never changes. It stays if someone opens the question again, and a second edit can then answer it too.
- A question never blocks an edit. The statements touch only questions that are open on this page at that moment. If someone closed, hid or withdrew one in the meantime, the edit goes live without it. An edit that waits keeps only ticks of questions that were open when it was sent. If someone opens another one again later, the approval doesn't close it.
- The history shows the copy of the text only while the question itself is public. Otherwise a hidden question could still be read there.

### Where questions show

- A stored page has its three newest open questions. Only that page becomes stale when a question changes, so asking and deciding queue it in their transaction ([decision 0016](0016-render-order.md)). Triggers on `questions` raise the site version with each change that readers can see, so a publish that started before the change notices it and starts again.
- `/questions` and `/questions/<id>` come from the database. A stored page for each filter would make every question render many pages.
- The edge keeps these answers for a minute under a key that has the site version in it. Every change to a question raises that number, so a hidden question is gone from every list and from every location at once. A purge would have to name every combination of filters, and a slow request could bring an old copy back after it. The price is one small database read for each request, and a list that's made again after any change on the site. The edge doesn't keep a list for an unknown area or past the last page, because anyone can make up such addresses without end.
- For everyone who isn't its author or a reviewer, a question that waits, was hidden or was withdrawn looks like one that doesn't exist. Its public address answers 404 to everybody. Ids are random, so nobody can count or guess them.
- Browsers don't keep a list with filters (`no-store`), and the service worker treats it as another page than the whole list. So without a connection, nobody gets the whole list in place of a filtered one. If a question is gone, the service worker drops its copy at the next visit with a connection.
- Search and structured data have no questions.
- Search engines get the list without filters, and the page of a question that's open or answered. A question that was closed without an answer has `noindex`.

## Options we did not take

- Questions in the Markdown of the page. Every question would then be an edit with its own conflicts, and closing one would change the text.
- Counting numbers as ids. The gaps would show how many questions wait or were hidden.
- A link to the original when a question is closed as a duplicate. The original can be hidden later, and the page of open questions is one step away.
- A list of all questions for every reviewer. It has the hidden ones too, which only moderators see. Reviewers reach open questions from the site itself, and waiting ones in the queue.
- "Questions" in the site menu. The menu has to fit on one line of a phone, so the home page and each page link to the list.
- "I'd like to know too", questions about a quoted passage, and an email when a question is answered. They can come later without changing these tables.

## Consequences

- `questions` is a reserved slug. `rebuildAll` refuses a site that has a page there, and [Deploying](../deploying.md#questions) says what to do.
- An answer in plain words, for people who don't want to edit, comes next, and then an import. Both only add to these tables. Until plain answers exist, a real instance shouldn't get this version.
- If the page that describes an area or a tag can't be opened any more, its questions leave the list too. They come back with the page.
- The JSON API takes no question ids, so an edit through it answers nothing.
