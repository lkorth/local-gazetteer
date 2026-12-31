# 0027: Questions on pages

Status: Accepted, 2026-12-29

## Situation

A page often lacks something that a neighbor knows, and the reader who notices it can't always fix it. There was no way to say "this is missing" without editing the page, so nobody else learned about the gap.

## Decision

Anyone with an account can ask a question about a page. The page shows its open questions, and `/questions` lists those of all pages. An edit answers a question and closes it, and the history of the page then says which question it was. Someone who doesn't want to edit can answer in plain words, and an editor works that into the page later.

A question isn't part of the page's Markdown, and asking one makes no revision.

### What a question is

- A plain text of up to 500 characters, never Markdown. Templates escape it, and an address in it is no link, so a question is worth nothing to a spammer.
- One of four types: something is missing, needs a source, looks wrong, or memories or photos wanted.
- The whole page or one of its sections. The question keeps the heading as text. If the heading changes or goes later, the question still shows the old one.
- Nobody can reword it. Its author can withdraw it and ask again, so the answers, the review and the history all refer to the same words. Triggers enforce this.

A question can be about any page that readers can open, also the description of an area or a tag, and also a protected page.

### The states

| State       | Who sees it               | What comes next                                                     |
| ----------- | ------------------------- | ------------------------------------------------------------------- |
| `waiting`   | Its author and reviewers  | A reviewer approves or rejects it, or the author withdraws it       |
| `open`      | Everyone                  | An edit closes it, a reviewer closes it, or the author withdraws it |
| `closed`    | Everyone, on its own page | A reviewer can open it again                                        |
| `rejected`  | Its author and moderators | A moderator can show it                                             |
| `hidden`    | Its author and moderators | A moderator can show it again, in the state that it had             |
| `withdrawn` | Its author and moderators | Nothing                                                             |

- A closed question says why: it was answered, it's a duplicate, or nobody can answer it.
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

### Answering in plain words

- The page of an open question leads to a form for an answer. An answer is plain text of up to 2,000 characters. It keeps its line breaks, because someone may tell a longer story, and nothing in it is markup or a link.
- The page of the question shows the answers with the names of their authors. Any account can answer, also the one that asked, and a question can have several answers.
- An answer leaves the question open, because the page still lacks what people asked for. An open question with an answer that readers can see is flagged "Answered, page needs an edit". The flag isn't stored. It follows from the answers, so it's right after every decision about one of them.
- The flag shows on the page, on the page of the question and in the list, which has a filter for it. The moderation pages link to that filtered list as "Answers to add", with the number of questions in it. Trusted editors therefore have the overview at `/admin` too.
- The editor shows the answers below the box of their question. An edit that ticks the question closes it, and the answers stay on the page of the question.
- A reviewer who finds nothing to add closes the question as answered, without an edit. That works only with an answer that readers can see, and closing a question as unanswerable works only without one. The transaction checks this, so an answer that comes at the same moment isn't overlooked.

An answer has states of its own, with the same roles as for questions:

| State       | Who sees it                       | What comes next                                               |
| ----------- | --------------------------------- | ------------------------------------------------------------- |
| `waiting`   | Its author and reviewers          | A reviewer approves or rejects it, or the author withdraws it |
| `published` | Everyone who can see the question | A moderator hides it, or the author withdraws it              |
| `rejected`  | Its author and moderators         | A moderator can show it                                       |
| `hidden`    | Its author and moderators         | A moderator can show it again                                 |
| `withdrawn` | Its author and moderators         | Nothing                                                       |

- Nobody can reword an answer. Its author can withdraw it at any time, also after the question is closed, and write another one while the question is open.
- Answers have a rate limit of their own. Approved ones don't count toward the trusted role.
- Hiding or withdrawing a question changes nothing about its answers, but readers see them only together with it. An answer that waits leaves the review queue until the question is public again. Its author still sees the answer, without the words of the question, and moderators find it on their page for the question. If a moderator shows the question again, everything is back as it was.
- An answer that waits can be approved after its question is closed. It then shows with the question.
- If the only answer of a question closed as answered is hidden or withdrawn, the question stays closed, and its page says that the answer was removed. A reviewer can open it again.
- If a question is closed or gone when someone sends an answer, the site shows the text again so that they can copy it, and offers the editor if the question is only closed.

### Where questions show

- A stored page has its three newest open questions, each with one link: to the form for an answer, or to the answers if it has some. The page of the question and the form offer to edit the page. A second link for each question made the section too long on a phone. The stored page says that a question has an answer, but not whose, so that a new display name doesn't make it stale. Only that page becomes stale when a question or an answer changes, so asking, answering and deciding queue it in their transaction ([decision 0016](0016-render-order.md)). Triggers on `questions` and `question_answers` raise the site version with each change that readers can see, so a publish that started before the change notices it and starts again.
- `/questions` and `/questions/<id>` come from the database. A stored page for each filter would make every question render many pages.
- The edge keeps these answers for a minute under a key that has the site version in it. Every change to a question or an answer that readers can see raises that number, so a hidden one is gone from every list and from every location at once. A purge would have to name every combination of filters, and a slow request could bring an old copy back after it. The price is one small database read for each request, and a list that's made again after any change on the site. The edge doesn't keep a list for an unknown area or past the last page, because anyone can make up such addresses without end.
- For everyone who isn't its author or a reviewer, a question that waits, was hidden or was withdrawn looks like one that doesn't exist. Its public address answers 404 to everybody. An answer has no public address. Ids are random, so nobody can count or guess them.
- Browsers don't keep a list with filters (`no-store`), and the service worker treats it as another page than the whole list. So without a connection, nobody gets the whole list in place of a filtered one. If a question is gone, the service worker drops its copy at the next visit with a connection.
- Search and structured data have no questions.
- Search engines get the list without filters, and the page of a question that's open or answered. A question that was closed without an answer, or that lost its answer, has `noindex`.

## Options we did not take

- A stored flag on the question. Every decision about an answer would have to keep it right.
- Closing a question when someone answers it in plain words. The answer would then be on a page that few people open, and the wiki page would still lack it.
- The form for an answer on the public page of the question. The edge keeps one copy of that page for everyone, so the form would have no token, and each answer would need a second press.
- A list of all answers for moderators. Their page for a question has its answers in every state.
- Refusing to withdraw a question that has answers. Its author may have asked something that they regret, and a moderator can't always help at once.
- Questions in the Markdown of the page. Every question would then be an edit with its own conflicts, and closing one would change the text.
- Counting numbers as ids. The gaps would show how many questions wait or were hidden.
- A link to the original when a question is closed as a duplicate. The original can be hidden later, and the page of open questions is one step away.
- A list of all questions for every reviewer. It has the hidden ones too, which only moderators see. Reviewers reach open questions from the site itself, and waiting ones in the queue.
- "Questions" in the site menu. The menu has to fit on one line of a phone, so the home page and each page link to the list.
- "I'd like to know too", questions about a quoted passage, and an email when a question is answered. They can come later without changing these tables.

## Consequences

- `questions` is a reserved slug. `rebuildAll` refuses a site that has a page there, and [Deploying](../deploying.md#questions) says what to do.
- An import of questions from a file comes next, and photos in answers can come later. Both only add to these tables.
- The number of answers to add comes from a query that looks at every open question, on each moderation page and on the account page of a reviewer. A site with thousands of open questions needs a faster way, so the import has to look at this.
- If the page that describes an area or a tag can't be opened anymore, its questions leave the list too. They come back with the page.
- The JSON API takes no question ids, so an edit through it closes nothing.
- Every trusted editor now has two parts on the moderation pages, so they get the menu and the overview, which only moderators had before.
