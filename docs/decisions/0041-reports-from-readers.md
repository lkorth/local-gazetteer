# 0041: Reports from readers

Status: Accepted, 2027-01-01

## Situation

A reader who found a problem could only edit the page or ask a question, which everyone can read. Both need an account, and neither fits private details, a stolen photo or an insult. Hiding an old version ([decision 0031](0031-hidden-versions.md)) needs someone who tells a moderator about it.

## Decision

Pages, photos, questions and old versions have a quiet link "Report this …". It leads to a form at `/report` with a list of reasons and a text. Moderators and admins find the reports in the review queue. Trusted editors don't see them, because a report can name people and repeat what has to go.

A report is about a page, a photo, a question with its answers, or a version. An answer has no link of its own, because its page is the page of the question.

### Who can report

`moderation.reports` is `everyone`, `accounts` or `off`, and the default is `everyone`. The people who most need to report something, such as someone whose address is on a page, often have no account and don't want one. A report also publishes nothing, so the worst that spam can do is fill a list that has a limit for each day.

The limit on editing by location doesn't apply to reports, for the same reason. The limit on reading does.

### Limits

| Limit                                   | Counted per | Where             |
| --------------------------------------- | ----------- | ----------------- |
| Reports without an account              | Client      | D1, `rate_limits` |
| Reports without an account, all of them | The site    | D1, `rate_limits` |
| Reports with an account                 | Account     | D1, `rate_limits` |

The numbers are in `packages/core/src/rate-limits.ts`. An account with the level `new` gets fewer than any other account. All limits count by the day in UTC, because the key of a client changes at that time anyway.

The limit for the whole site is there because one person can use many addresses. It means that someone can use it up and stop all reports without an account until the next day. The form then says so, keeps the text, and names the other ways: signing in, and the contact address if the site has one. Reports with an account have their own limits, so they still get through.

A report that is already open and comes again doesn't count. If the limiter fails, a report without an account is refused with its text, and one with an account is taken. Without a limit, a flood would bury the real reports.

The form also has a field that people don't see. Programs that fill in every field give themselves away with it. It costs one input and one check, and it keeps simple programs from using up the limit of the site. If a browser fills it in by mistake, the form comes back with the text and says what happened.

### Closing a report

Each report has its own two buttons, "Close as fixed" and "Dismiss this report", because two readers can report different things about one page. Closing takes the report out of the queue and writes a row to `audit_log`: who closed it, when, how, what it was about and the reason from the list. `/admin/reports` shows these rows, with the text as long as it's there and a button that opens the report again. Reopening also writes a row.

The text of a report is often the most private text on the site, and it has no use once someone dealt with it. But one wrong tap on a phone must not lose it. So the text stays for at least 30 days after the closing. It goes when someone closes a report after that, in the same transaction. That needs no scheduled job. The price is that on a site where nobody closes another report, the text stays longer.

### Two moderators at once

If someone else closed or reopened the report first, nothing changes, and the page says so. The role is checked again in the same transaction. A report that arrives in the meantime has its own buttons, so nobody closes it unread.

The same open report is stored once, so a form that someone sends twice changes nothing. Whoever sends it sees the same thanks. They are on a page of their own after a redirect, so on a shared computer a reload doesn't send the text again, and the Back button leads to an empty form. If the form came back with a problem before that, the Back button leads there, and the browser asks before it sends that text again.

### What is stored

The thing, the reason, the text, the time, when it was closed, and the account of a sender who was signed in. There is no IP address, no region and nothing about the browser. The text is never in an address, a log or an email, and the queue shows it as plain text, without links.

## Options we did not take

- Keeping closed reports for good. That keeps private details without a need.
- Deleting a report when it's closed. A mistake would lose what the reader wrote.
- A scheduled job that deletes after exactly 30 days. It's one more thing that can fail, for a few days' difference on most sites.
- A check by another company, such as Turnstile. It needs JavaScript and sends readers' data away.
- An email address in the form, for an answer. The site would have to store it and protect it. A contact address in the configuration does the same with less.
- The version that the reader saw. A moderator sees in the history what changed since the report.
- Emails to moderators about new reports. They need a mailer for the scheduled job and a mark on each report that was mentioned.

## Consequences

- A moderator can dismiss a report about their own edit. Their name is in the list of closed reports, and the others can read the text there and reopen it.
- The address `/report` belongs to the engine now. [Deploying](../deploying.md#reports-from-readers) says what to do if a site has a page there.
- The link is in the stored pages, so a live site needs an update of all pages.
