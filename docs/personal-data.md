# Personal data

This is what the engine stores about people. It's for anyone who runs a site and writes its [privacy page](instances.md#the-privacy-page), and for anyone who answers a question from someone about their data. It isn't legal advice, and it doesn't know your mail provider, your own copies or what people write in the text of pages.

"For good" means that no part of the engine deletes it. Whoever can sign in to the Cloudflare account of the site can read everything in the database and the bucket, whatever the "Who can see it" column says. "Everyone" means everyone who can read the site, so with a [limit on reading](instances.md#limits-by-location), people outside it need an account. "Reviewers" are trusted editors, moderators and admins.

## Accounts

| What                                                                                                                                                    | Where (D1)                                                       | How long                                                                                                                                                                   | Who can see it                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Display name                                                                                                                                            | `users`                                                          | Until an admin removes the account                                                                                                                                         | Everyone, with each edit, question and answer that is public, and with a photo that the person took. Reviewers see it with everything that they review |
| Earlier display names                                                                                                                                   | `audit_log`                                                      | Until an admin removes the account                                                                                                                                         | Admins                                                                                                                                                 |
| A display name in the summary of a version that someone restored before the engine left names out there, such as "Restored the version of May 3 by Dot" | `revisions`                                                      | For good                                                                                                                                                                   | Everyone, in the history                                                                                                                               |
| Email address                                                                                                                                           | `users`                                                          | Until an admin removes the account                                                                                                                                         | The person and admins                                                                                                                                  |
| Role                                                                                                                                                    | `users`                                                          | Until an admin removes the account. Changes of the role stay in [the log](#the-log)                                                                                        | The person and admins                                                                                                                                  |
| Whether the account is suspended                                                                                                                        | `users`                                                          | For good. A removed account counts as suspended                                                                                                                            | Admins. The person learns it when they try to sign in                                                                                                  |
| When the account was made                                                                                                                               | `users`                                                          | For good                                                                                                                                                                   | Admins                                                                                                                                                 |
| When an admin removed the account                                                                                                                       | `users`                                                          | For good                                                                                                                                                                   | Admins                                                                                                                                                 |
| How many edits were published before an admin made the account a new one again                                                                          | `users`                                                          | For good                                                                                                                                                                   | No page shows it. Someone with a new account sees how many more edits they need                                                                        |
| The country of the sign-up, and the region if Cloudflare knows it, such as `US-XX`                                                                      | `users.signup_region`, and the row of the sign-up in `audit_log` | Until an admin removes the account                                                                                                                                         | No page shows it                                                                                                                                       |
| A random number for the passkeys of the account, and when the person answered the offer of one                                                          | `users`                                                          | Until an admin removes the account                                                                                                                                         | No page shows it                                                                                                                                       |
| Sessions: a hash of the id in the cookie, a token for forms, start and end                                                                              | `sessions`                                                       | Until the person signs out or is suspended or removed. Otherwise 30 days after the last use and a year at most, and then until the person signs in again                   | The person sees how many other browsers are signed in                                                                                                  |
| Sign-in links: a hash of the token, the email address, when it was made and used                                                                        | `email_tokens`                                                   | It works for 15 minutes. The row stays until someone asks for a link to the same address again, so for good if nobody does. It also goes when an admin removes the account | Nobody                                                                                                                                                 |
| Passkeys: the public key, its id, a counter, how the device connects, the host name, the name that the person gave it, when it was added and used last  | `credentials`                                                    | Until the person removes it or an admin removes the account                                                                                                                | The person sees the name, the times, and the host name if it's another one                                                                             |
| Attempts to use or add a passkey: a random number and a hash that belongs to the browser                                                                | `passkey_challenges`                                             | 5 minutes, and then until later attempts, of anyone, delete it                                                                                                             | Nobody                                                                                                                                                 |
| People whom an admin added and who have no account yet: email address, role, who added them and when, what became of the email                          | `added_accounts`                                                 | Until they make the account or an admin removes them, so for good if neither happens                                                                                       | Admins                                                                                                                                                 |

A use of a session is any page for editing, the history of a page, and the pages of the account and of moderation. Reading a page doesn't count, except from outside a [limit on reading](instances.md#limits-by-location).

`email_tokens` also has addresses of people who never made an account, because anyone can type an address into the sign-in form.

An expired row stops working at once, but nothing deletes it on a schedule. Later requests do, as the table says, so on a quiet site it can stay for a long time.

## What people write and upload

A person can't delete their edits, questions or answers, and they stay when an admin removes the account. They then show "Former editor" instead of the name.

| What                                                                                                                    | Where                               | How long                                                                                     | Who can see it                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Each version of a page: the text, the summary, who wrote it and when                                                    | D1, `revisions`                     | For good                                                                                     | Everyone, in the history                                                                                                                                       |
| An edit that waits for review                                                                                           | the same                            | For good                                                                                     | Everyone, in the history                                                                                                                                       |
| A rejected edit, or one that its author replaced while it waited                                                        | the same                            | For good                                                                                     | Its author and reviewers. Everyone sees in the history that it exists, when, and who wrote it                                                                  |
| A hidden version                                                                                                        | the same                            | For good                                                                                     | Admins only, not even its author, and the log records each time that one of them reads it. Everyone sees in the history that it exists, when, and who wrote it |
| A question that is open or closed                                                                                       | D1, `questions`                     | For good                                                                                     | Everyone                                                                                                                                                       |
| A question that waits                                                                                                   | the same                            | For good                                                                                     | Its author and reviewers                                                                                                                                       |
| A question that is rejected, hidden or withdrawn                                                                        | the same                            | For good                                                                                     | Its author, moderators and admins                                                                                                                              |
| A copy of a question's text, made when an edit answers it                                                               | D1, `question_edits`                | For good                                                                                     | Everyone, in the history of the page, as long as the question is open or closed. After that, no page shows it                                                  |
| A published answer                                                                                                      | D1, `question_answers`              | For good                                                                                     | Everyone, as long as its question is open or closed. After that, its author, moderators and admins                                                             |
| An answer that waits                                                                                                    | the same                            | For good                                                                                     | Its author and reviewers. If its question isn't public, its author, moderators and admins                                                                      |
| An answer that is rejected, hidden or withdrawn                                                                         | the same                            | For good                                                                                     | Its author, moderators and admins                                                                                                                              |
| The picture of a photo, in several sizes                                                                                | R2, `media/` and `media-originals/` | Until the uploader or an admin deletes it                                                    | Everyone once it's public. While it waits, its uploader and reviewers. Once it's rejected or hidden, only moderators and admins                                |
| The words about a photo: the description, the caption, who made it, the license, and the web address of the original    | D1, `photos`                        | The same                                                                                     | The same people as the picture. The uploader also sees them once it's rejected or hidden                                                                       |
| Who uploaded a photo                                                                                                    | D1, `photos`                        | For good                                                                                     | Its uploader and whoever can see it on the pages for moderation. Everyone, if they took it themselves and it's public                                          |
| What else stays of a deleted photo: when it was uploaded and published, its size in pixels and bytes, and its file type | D1, `photos`                        | For good                                                                                     | Its uploader, moderators and admins see when it was uploaded. No page shows the rest                                                                           |
| A suggested correction of the words about a photo                                                                       | D1, `photo_corrections`             | Until someone decides about it, its author withdraws or replaces it, or the photo is deleted | Its author, and the other reviewers while the photo is public                                                                                                  |

Before it stores a photo, the engine removes everything that the camera or the phone wrote into the file, such as the place, the time and the device. Only the color profile and the orientation stay. That's also true for the original in `media-originals/`. The name of the file isn't stored. If some files of a deleted photo can't be removed at once, the scheduled job tries again.

Some texts are in more than one place. Keep that in mind if something has to go:

- A page names a photo with a line that starts with its description, such as `![The mill in winter](/media/…)`. So the description stays in the versions of each page that used the photo, also after someone deletes it.
- A restored version, and an edit that went live together with newer changes, have the text of earlier versions again. Hide each version that has the detail.
- The current text of a page is also in the stored page in R2 (`html/`), in the search index (`search_documents`), and in part in `pages`, `page_links` and `external_links`. These follow the page when it changes.

Pages can say things about people who have no account. That text is in all these places too. [Hiding a version](deploying.md#after-hiding-private-details) takes it away from readers.

## The log

`audit_log` in D1 keeps one row for each of these actions, for good. It has the decisions of reviewers, moderators and admins, and also what people do with their own account. A row has the account that acted, the action, what it was about, the time, the country and region of the request (`ip_region`, which is never an IP address) and some details:

- a new account, a passkey that was added or removed, and signing out other browsers
- a sign-in with a passkey whose counter didn't rise as it should, which can mean that a copy of it exists
- a new display name, with the old one and the new one, until an admin removes the account. Then the row stays without the names
- an account that an admin removed, with its id and without the name or the address
- a new role, a suspension or its end, with the reason that the admin wrote
- an account that an admin added or took off the list, without the address
- each approval and rejection of an edit
- each version that someone hid or showed again, with the reason, and each time that an admin read a hidden one
- the protection of a page or its end, with the reason
- each decision about a photo, a question or an answer, with the reason if there is one, and also when its author deletes or withdraws it
- each correction of the words about a photo, with which of them changed and, for a decision, who had sent it. It doesn't have the words themselves
- changes of the vocabulary, updates of all pages, and links that someone said still work

Sign-ins, edits, questions, answers and uploads have no row of their own there.

No page shows the whole log. This is what people see of it, with names and times:

- Admins see changes of roles, suspensions, and added and removed accounts, with the reasons if there are any, earlier display names, and who started the last update of all pages.
- Moderators and admins see who protected a page, and who hid, showed or read a hidden version, with the reasons.
- Whoever can open a photo, a question or an answer on the pages for moderation sees the decisions about it there with their reasons.
- The uploader of a photo sees the reason for the rejection of their last correction, without a name.

No page shows who approved or rejected an edit, what happened to passkeys, or the region of anything.

## Limits on requests

| What                                                                                                                                     | Where                       | How long                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------- |
| Edits, photos and their corrections, questions, answers, new names, new passkeys and added accounts: the id of the account and a number  | D1, `rate_limits`           | An hour or a day, depending on the limit, and then until later requests, of anyone, delete it      |
| Requests for a sign-in link and attempts to sign in with a passkey: a code made from the visitor's IP address, and a number              | D1, `rate_limits`           | An hour, and then until later requests, of anyone, delete it                                       |
| Searches, suggestions while someone types, and the search for similar pages before someone starts a new one: a code made in the same way | In the memory of Cloudflare | A minute                                                                                           |
| The secret that makes these codes                                                                                                        | R2, `rate-limit/`           | It changes each day at midnight UTC. An old one goes when a secret is made at least two days later |

The engine doesn't store an IP address. Without the secret, nobody can find the address from the code. As long as the secret exists, someone who can read the bucket and the database could try out addresses until one fits ([decision 0017](decisions/0017-rate-limits.md)).

## The browser of the visitor

| What                                                                                                | Where                                           | How long                                                                                                             |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| The session of someone who signed in                                                                | Cookie `__Host-session`                         | As long as the session, see above                                                                                    |
| An attempt to sign in with a passkey                                                                | Cookie `__Host-passkey`                         | 5 minutes                                                                                                            |
| The text of an edit that wasn't sent yet                                                            | `localStorage`, `gazetteer:draft:` and the page | Until the person sends or discards it, or signs out. Otherwise for good                                              |
| That someone signed out, so that other tabs stop keeping drafts                                     | `localStorage`, `gazetteer:signed-out`          | A moment                                                                                                             |
| Whether the map shows places from the past                                                          | `localStorage`, `gazetteer:map-layers`          | For good                                                                                                             |
| That someone writes in Markdown and not in the visual editor                                        | `localStorage`, `gazetteer:writing`             | Until the person chooses "Visual". Otherwise for good                                                                |
| Which draft this tab sent last                                                                      | `sessionStorage`, `gazetteer:sent`              | Until the edit arrives or the tab closes                                                                             |
| The pages, pictures and parts of the map that the visitor opened, to read them without a connection | Cache storage, names with `gazetteer-`          | For good, but only the latest ones: 200 pages, 200 pictures and 300 parts of the map. It also stays after a sign-out |

Someone who only reads gets no cookie. The kept pages are the ones that everyone can read, never a page that depends on who is signed in, and never the results of a search ([decision 0014](decisions/0014-reading-offline.md)). Whoever uses the same browser later can see which pages were opened. A kept page can still have a text or a photo that the site removed since, until the visitor opens it again with a connection.

The browser's own cache keeps a public photo for five minutes, and the results of a search and its suggestions for a minute.

## What other companies get

- Cloudflare runs the site, so it handles every request with the visitor's IP address and the web address, which has the words of a search. It also holds the database and the bucket.
- Your mail provider gets the email address, the subject and the text of each email: sign-in links, a passkey that was added or removed, with the name that the person gave it, and the message to someone whom an admin added, which has the name of that admin.
- The sites that pages link to get a request from the server when the scheduled job [checks the links](instances.md#links-to-other-sites), and Cloudflare's DNS service gets their host names. Neither says anything about a visitor.
- A password manager or the device of the person who adds a passkey gets their email address, their display name and the random number of their account from the browser.

Pages load no script, font, picture or map from another server, and the engine has no analytics. If a visitor follows a link to another site, or to the map service at a place, that site sees them like any other visitor.

## Copies and logs

- Cloudflare's edge keeps pages and public photos for up to a day. If a page changes, or a photo is hidden or deleted, the engine has its copy removed. If that fails, or without the [purge token](deploying.md), a copy can stay until the day is over. The pages with questions, the results of a search and its suggestions stay at the edge for a minute. The key of a search has its words and nothing about who searched.
- Time Travel can bring back the database as it was at any minute of the last 30 days, or 7 days on the free plan, and an undelete works for 7 days after someone deletes the database. So what was deleted from the database can come back from there for that long, also the words about a deleted photo and a removed account. Nothing brings back a file that was deleted from the bucket, except your own copy.
- Your own copies hold what was in the database and the bucket when you made them. The script in [Backups](backups.md) leaves out sessions, sign-in links, attempts with passkeys and the counts of the limits. It includes email addresses, passkeys, the log, hidden and rejected texts and photos that aren't public. Say on your privacy page how long you keep them.
- The engine writes errors and warnings to the log of the Worker. Its own words can name a page, a photo or a link by its web address or id, and never an email address, a display name or an IP address. With an error, it also logs what the database, the bucket or another service said about it. The error of your own mailer must not have an address in it. With `invocation_logs` on, which is Cloudflare's default, Cloudflare also logs the headers of every request with the IP address, so keep the `observability` section of `apps/example/wrangler.jsonc`. How long Cloudflare keeps logs depends on your plan.

On a local development server, the emails stay in the bucket under `dev-mail/`, and a cookie `local-location` can say where the visitor is. No deployed site has either.

## What the engine never stores

- IP addresses
- passwords, because there are none
- fingerprints or faces, which a passkey never sends
- who searched for what. The words of a search are only in the key at the edge above
- which pages someone read, except in their own browser
- what a camera wrote into a photo

## When someone asks about their data

- A new display name: the person changes it on their account page. All their edits show the new one, but the summary of a version that was restored before the engine left names out there can still have the old one.
- Private details in the text of a page: take them out and hide the old versions, see [After hiding private details](deploying.md#after-hiding-private-details).
- A photo: the uploader or an admin deletes it. Take its line out of the pages that used it, because the line has the description.
- A question or an answer: its author withdraws it, or a moderator hides it. Both keep the text in the database.
- The account itself: an admin removes it, see below.

### When someone asks to have their account removed

Ask the person to write from the email address of the account, so that you know it's theirs. Then open their account at `/admin/accounts`, choose "Remove this account" and confirm it. Nobody can undo that ([decision 0040](decisions/0040-removing-an-account.md)). If the account is suspended, the person can sign up again afterwards, and the new account isn't suspended.

The pages that showed the name are updated at once. If that fails, or if the person took many photos, the rest follows within about an hour.

The name or the address can still be in these places after that:

- In a text that someone wrote: a page, the summary of an edit, a question, an answer, the words about a photo or a correction of them. The texts are in the tables above, and the current ones also in stored pages and the search index. Old summaries such as "Restored the version of May 3 by Dot" belong here too. Edit the page, correct the photo, and [hide the old versions](deploying.md#after-hiding-private-details) that have the name.
- In the reasons that admins and moderators wrote, which are in `audit_log`. No page can change them.
- In the id of the account, if an import made it out of the name. It's on everything that the person wrote, in the log and in the address of the account's page for admins, and it can't change. Use random ids in an import.
- At Cloudflare's edge, for up to a day if the purge of a page failed. Without the purge token, that's so for every page that showed the name.
- In the browsers of people who opened such a page before, until they open it again with a connection, and in search engines.
- In Time Travel and in your own copies, for as long as they last. If you restore one of them, [remove the account again](backups.md#after-a-restore).
- With your mail provider, and in the emails that the site sent.

The log also keeps, without the name, the past roles and suspensions of the account and what the person did there, with the region of each request. Only the regions of the sign-up and of new display names go.

If the person asks for a sign-in link again, or an admin adds their address, the site has the address again.
