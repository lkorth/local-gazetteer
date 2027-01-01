# 0028: Limits by location

Status: Accepted, 2026-12-29

## Situation

Someone who runs a site may want only people from its country to read it, or only people from its region to edit it, while search engines still index it. The configuration had `geoGate.allowedRegions`, which nothing enforced.

## Decision

`geoGate` in `gazetteer.config.ts` has a limit for reading, a limit for editing and a list of search engines. Each one is optional and works without the others. A new site has none of them, so it is open to everyone. [Instances](../instances.md#limits-by-location) explains the keys.

The old key is an error now, with a message that says what to write. It had no effect, so a site that has it set must not start to block people after an update.

### Where someone is

- Only `request.cf` counts, for the country and the region. A client can't set it. The address for the check of a search engine comes from `CF-Connecting-IP`, which Cloudflare sets itself.
- A limit names countries and regions. A region lets in that part of its country only. A list with a region and its whole country is an error, because one of them has no effect.
- No country, or `XX`: inside. Few addresses have none, nobody can choose such an address, and the person can do nothing about it.
- The right country without a region, where only some regions are inside: inside, for the same reason.
- `T1`, which is Tor: outside, because anyone can use it from anywhere. Someone who lives there and uses Tor can sign in.
- The region is the [first-level one](https://developers.cloudflare.com/workers/runtime-apis/request/) of ISO 3166-2. Cloudflare's documentation of the [same field for firewall rules](https://developers.cloudflare.com/ruleset-engine/rules-language/fields/reference/ip.src.subdivision_1_iso_code/) has `GB-ENG` as its example, so for the United Kingdom it's the nation and not a county.
- We left out a radius around the center of the map. The coordinates are those of an entry in an IP database, and they are often tens of kilometers off. A radius large enough to be safe says no more than a region.

### Reading

- One middleware stands in front of every route, before the edge cache, D1 and R2. It has a short list of exceptions: signing in and out, `/robots.txt` and the health check. Since [decision 0038](0038-privacy-page.md), the privacy page is one too. A new route is behind the limit without doing anything. A test goes through all routes of the app and fails if another one answers.
- The refusal is a page with status 403 and `no-store`. It is the same for every address and every method, so it doesn't tell which pages exist. Neither the edge nor the service worker keeps it, and the service worker leaves the earlier copy of the page alone, because it only forgets a page after a 404, a 410 or a redirect.
- Someone who is signed in reads from anywhere, so residents can travel. The server looks at the cookie only for a request that it would refuse, so nothing changes for people inside. Their answers say `no-store`, and the copy at the edge stays the same for everyone.
- What people inside get says `private` in place of `public`, so another cache in front of the Worker doesn't hand it to someone outside. The service worker still keeps it, because it leaves out only what says `no-store`. The edge cache of the Worker is behind the limit and stays as it was.
- If someone's session ended while they were writing, the refusal gives them the form back. It reads nothing from the database, so it shows only what they sent.

An account is the way in from outside, and without a limit on editing, anyone with an email address can make one. We left it that way, because the two limits are independent and a site can want editors from far away who then have to read it. A site that wants neither sets both limits.

### Editing

- The limit covers every form that adds or changes content, and new accounts. It has a list of exceptions, as the one for reading does: signing in and out, passkeys, signing out other browsers, a preview, and taking back what one gave: deleting one's own photo and withdrawing one's own question, answer or photo correction. A test goes through all routes that take a form.
- Moderators and admins edit from anywhere, so they can't lock themselves out. Trusted editors can too, unless `trustedFromAnywhere` is `false`. They have shown that they know the place, and people travel.
- The server decides when the form is sent, and the form comes back with its text. The pages with a form also say it before someone starts to write.
- The editor that comes back has only the chosen entries in its menus, as after a failure of the database. A preview brings the rest back.
- Someone outside who asks for a sign-in link gets one only if they have an account, because the link could do nothing else for them. Otherwise the form comes back and says that there is no account with the address. So someone outside can find out if an address has an account. We accept that for a clear answer, and the limit on sign-in emails per client also stops anyone who tries many addresses.
- Someone can also ask for the link inside and open it outside. A link that would make an account is refused there, without using it up. Only the location counts there. Someone who is signed in with a role that edits from anywhere could otherwise make accounts for others. Since [decision 0030](0030-accounts-that-an-admin-adds.md), an address that an admin added gets the link and the account from anywhere.
- No text says where a person is, because the server can't know it. The texts say where the site takes changes from, and that the connection seems to come from somewhere else.

### Search engines

A user agent proves nothing, and Cloudflare's own check of crawlers (`cf.botManagement`) needs Bot Management, an Enterprise add-on. So the server compares the address with the list that the engine publishes:

| Engine       | List                                                                                                | What the documentation says (December 2026)                                                                                                                                                                                                                                                              |
| ------------ | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `google`     | [common-crawlers.json](https://developers.google.com/static/crawling/ipranges/common-crawlers.json) | [Google](https://developers.google.com/crawling/docs/crawlers-fetchers/verify-google-requests) names the list as a way to verify Googlebot, and not how often it changes. The file had the date of the day when we looked. The address in older guides, `googlebot.json`, redirects to it.               |
| `bing`       | [bingbot.json](https://www.bing.com/toolbox/bingbot.json)                                           | [Bing](https://www.bing.com/webmasters/help/how-to-verify-bingbot-3905dc26) says to refresh the list daily, because it can change at any time, and prefers a DNS lookup. We know that page only from search results, because it needs JavaScript.                                                        |
| `duckduckgo` | [duckduckbot.json](https://duckduckgo.com/duckduckbot.json)                                         | [DuckDuckGo](https://duckduckgo.com/duckduckgo-help-pages/results/duckduckbot/) links to the list and says nothing about changes. Its links and images come [largely from Bing](https://duckduckgo.com/duckduckgo-help-pages/results/sources/), so a site that wants to be found there names `bing` too. |
| `apple`      | [applebot.json](https://search.developer.apple.com/applebot.json)                                   | [Apple](https://support.apple.com/en-us/119829) names the list and a DNS lookup, and not how often it changes. The address in Apple's own example of a DNS lookup, 17.58.101.179, isn't on the list, so the list may lack some.                                                                          |

- The scheduled job fetches the lists of the named engines once a day, and only if there is a limit on reading. The last good copy is in R2 under `search-engines/`. We did not put the lists into the repository, because a site would then have to update the engine to keep its place in a search engine.
- The job follows redirects, because Google has moved its list before, but only takes an answer that came over HTTPS. A list with an entry of an unknown form, or with a network much wider than a crawler needs, is refused as a whole. The last good copy stays, and the job logs an error.
- If there is no list yet, or if it is older than two weeks and doesn't have the address, the crawler gets a 503 with `Retry-After`. Google [drops a page that answers 403](https://developers.google.com/crawling/docs/troubleshooting/http-status-codes) from its index, and keeps one for a while that answers 503. An address on an old list still counts.
- The user agent decides which list to look at, so someone who only pretends costs one read of R2 every few minutes at most. The address stays in memory. Nothing stores or logs it, and we make no DNS lookups, because a public resolver would then learn who reads the site.

For engines that aren't named, the setting is a request, also inside the limit:

- The Worker makes `/robots.txt` from the list. The named engines may read everything, and everyone else is asked to stay away. The other known engines get a group of their own, because Applebot follows the rules for Googlebot if it finds none for itself.
- Every answer to anyone else has `X-Robots-Tag: noindex`. It is for crawlers that read the page anyway. Those that follow `robots.txt` never see it. The answers then have `Vary: User-Agent`, for caches that aren't ours.
- An empty list asks every search engine to stay away. Without the key, the engine sends no header and has no `/robots.txt`, as before.
- A static `public/robots.txt` answers before the Worker and hides these rules, so a site with the setting deletes the file. The scheduled job logs a warning if there is one. We did not send the path to the Worker first (`run_worker_first`), because each instance would have to add that to its own `wrangler.jsonc`, and forgetting it would go unnoticed.

### Link previews, archives and feeds

There is no setting for them. A chat service that fetches the page from its own servers gets the refusal, and so does the Internet Archive. Their user agents prove nothing, and an exception for them would be an open door. The documentation says so.

Calendar feeds don't exist yet. Google and Apple fetch them from their own data centers, so a feed would need an exception in `OPEN_TO_ALL`, and whoever builds it has to decide that.

### Local development

Everyone is inside on a local development server, whatever place wrangler reports. The cookie `local-location`, for example `US-XX`, says something else. It counts only where the development mailbox works: with `LOCAL_DEV` and on a local host name.

## Consequences

- The limits are no protection against someone who wants in. A VPN gets around them. They also keep out people who belong: former residents, travelers, and people whose phone company or office connects them through another state. [Instances](../instances.md#limits-by-location) says so to the person who sets them.
- Google advises against treating its crawler differently from [other visitors from the same country](https://developers.google.com/search/docs/specialty/international/locale-adaptive-pages). Naming `google` with a limit on reading does that when the crawler comes from outside. [Its rule about cloaking](https://developers.google.com/search/docs/essentials/spam-policies) is about content that differs in order to deceive, which isn't the aim here, but Google decides.
- Search results show parts of the text to people who can't read the page.
- If Cloudflare sends no `request.cf`, everyone counts as inside, and the server logs a warning.
- A route that takes something from the public and isn't on the list of exceptions is behind the limit on editing. If it lets people take back what they gave, it goes on the list.
