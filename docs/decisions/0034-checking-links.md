# 0034: Checking links to other sites

Status: Accepted, 2027-01-01

## Situation

Pages link to other sites as their sources, and such links stop working over the years. Nobody notices until a reader tries one. The editor already warns about links within the site, but only an automatic check can find these.

Anyone with an account writes the addresses, so a server that opens them could be made to reach things that it shouldn't. And a list with wrong entries is soon ignored.

## Decision

The hourly job opens a few links on each run and keeps the results in D1. The links that are broken for certain are listed at `/admin/links`, for everyone who can review edits. Nothing is opened during a publish, a preview or any other request of a person.

### How the list of addresses follows the pages

The job does it, before its checks. `external_link_reads` holds the version of each page that it read last. If a page has another version now, the job reads its text again with `renderMarkdown` and replaces its addresses. So a publish has no extra work, and a restore, an approval and an import need no code. The same goes for a database that was restored to an earlier state, and for a site that existed before this feature. A full rebuild has nothing to do, because no stored page shows a result, and nothing here raises the site version.

The price is a delay of up to an hour. The list of broken links leaves out a page whose current version hasn't been read, so a link goes away at once when someone fixes it. If the edit was about something else, the link is back after the next run.

An address that no page uses any more is deleted with its results. If it comes back, it starts from nothing. The job deletes only after it has read all changed pages, so a link that moves from one page to another keeps its results. The description page of a retired entry doesn't count, because readers can't open it.

A run reads at most 200 pages and stops after half a million characters of text. That takes up to about two seconds of CPU time, and the next run goes on. Only the first 300 links of a page count, because a page with thousands of them would take all the checks for days. If a page can't be read or stored, the job logs it and goes on with the others and with the checks.

### When a link counts as broken

Only three answers are a problem: 404, 410, and a name that DNS says doesn't exist. Everything else can have another reason, such as a site that turns robots away (403, 429), one that is down (5xx), a timeout or a broken connection. These answers change nothing.

A link is broken after three problems in a row. The second and third checks come three days apart, so a site that is half broken for a weekend isn't listed. One check that works starts the count again. A link that works, or that nobody can tell anything about, is checked every four weeks, and a broken one every week, so that it leaves the list by itself.

The job asks with `HEAD`. If that fails, it asks with `GET`, because many sites answer `HEAD` with an error for pages that are there. It doesn't after 429, too many redirects or a redirect to an address that isn't allowed.

A name doesn't exist only if DNS says so for both IPv4 and IPv6. Some name servers say it for IPv6 when the name only has no such address.

Some sites answer robots with a 404. So someone can open the link and press "This link works". The count starts again, and the next check is three months later, because the next one would probably be wrong too. The audit log names the link by its id and has the pages that use it, without the address, because an address can be a part of a text that a moderator hides later.

### How much one run does

A run checks at most 30 links, the longest untried first, and only one of each host. So the pause between two checks of a host is an hour, without any waiting in the job. 30 links an hour are about 20,000 in four weeks. A site with more only checks each one less often.

The links come last in the job, and an error in them is only logged. A run that carries on a full rebuild leaves them out, because both together could take too much time.

A Worker on the Paid plan can make [10,000 subrequests](https://developers.cloudflare.com/workers/platform/limits/#subrequests) in one run, and requests to other sites and calls to D1 and R2 count together. (On the Free plan, it's 50 to other sites and 1,000 to Cloudflare's services. The engine needs the Paid plan anyway, for the CPU time of a render.) The checks of a run get 500 of them, also for DNS. Most links take three to six, and the worst one takes 36, with five redirects to other hosts for `HEAD` and again for `GET`. A check starts only if the worst case still fits. Links that don't get their turn are the first ones in the next run. If the Worker reaches its own limit anyway, the check has no result, and the link is due again in the next run.

A redirect never leads to a host that another link has in the same run. The link has no result then either, and the next run tries again. Without this, many short addresses could send the job to one site at once. The rule works by host name, so it can't tell that many subdomains belong to one site. That needs the [Public Suffix List](https://publicsuffix.org/), which the engine doesn't have. A page with links to 30 subdomains of one site can therefore send it 30 checks in one run.

Taking a link is one statement that also sets when it's due again, 50 minutes later. Two jobs at once therefore never get the same link or the same host. If a job stops halfway, the results it had are stored, and the other links are due in the next hour. A result counts only if no other job took the link since and nobody said that it works.

### What the job may open

`checkableAddress` in core has the rules for an address, and `link-fetcher.ts` in the server applies them to the link and to every redirect. [security.md](../security.md#links-to-other-sites) lists them, with what they can't prevent.

Before the first request to each host of a link, the job asks Cloudflare's public DNS resolver over HTTPS for its addresses. There are two reasons. A failed `fetch` in a Worker doesn't say whether the name exists, and a public name can lead to a private address. The resolver learns the host names of links in published pages and nothing else.

### On by default

`checkExternalLinks: false` in the configuration turns all of it off. It's on by default, because a site whose links rot gives no sign of it, so nobody would look for the setting. The cost is small: one or two small requests for each link and month, with no data about the site's readers or editors. The job needs the cron trigger that every site has anyway.

A local development server opens nothing (`LOCAL_DEV`), and tests bring their own `LinkNetwork`. The seed has one too, so Anytown has two broken links to look at.

## Options we did not take

- Reading the addresses during the publish. That adds writes to the most important transaction, and still needs a second way for old pages and for a restored database.
- A trigger on `revisions` or `pages` that marks a page as changed. Comparing the version does the same without one.
- A Cloudflare Queue, or a cron trigger of its own. Each instance would have to add it, and the hourly job has enough time.
- Calling every failure a problem, or listing a link after the first 404. That finds broken links a week earlier, and a person stops reading the list after two that work.
- Looking for a page that says "not found" with the status 200. It needs the text of the answer, and guessing.
- Offering a copy from the Internet Archive. It can come later, next to the link in the list.

## Consequences

- An address that only refused or unclear answers come from is never listed, even if it's really gone.
- The addresses of photo originals and licenses aren't checked, only the links in the text of a page.
- A new setting for the job belongs next to its numbers in `link-checks.ts` in both packages.
