# 0009: A small script on reading pages

Status: Accepted, 2026-12-21. [Decision 0014](0014-reading-offline.md) lets the script start a service worker at page load. [Decision 0017](0017-rate-limits.md) adds the rate limit for searches. [Relative times](../architecture.md#relative-times) are another exception to the rule about page load: the script changes the text of recent dates then.

## Situation

Reading pages had no JavaScript at all. Their security policy was `script-src 'none'`. That kept pages fast and safe, but it rules out features that readers now expect: suggestions while they type a search, a map they can pan, times such as "5 minutes ago", and a dark mode switch. Without JavaScript these features become clunky, or they do not exist.

The question is not whether to use JavaScript, but how to keep it small, fast and safe.

## Decision

Reading pages load one script: the reader script from `packages/reader`. These rules apply to it and to every later script on reading pages.

- Every page works without the script. The script only adds features to HTML that already works. The search box, for example, is a plain form, and the script adds suggestions on top.
- The script is one hashed file under `/assets`, loaded with `<script type="module">`. A module script does not block the page from showing. Nothing runs inline.
- The security policy allows scripts only from this site's `/assets/` path, on reading pages and dynamic pages alike. Other paths on the site cannot run as scripts.
- The script stays small. If the minified, compressed bundle grows past its budget, a test in `packages/reader` fails. A large feature, such as the map, gets its own script, and only the pages that need it load it.
- The script does no work at page load beyond finding its elements. It fetches data only after the reader acts, for example by typing in the search box.
- The script builds its elements with DOM methods and text nodes. It never turns strings into HTML.
- No third-party scripts, no trackers, and no frameworks. Plain TypeScript, bundled by esbuild.
- Features follow the matching ARIA pattern, so they work with a keyboard and a screen reader. Nothing moves the page layout after it loads.

The first feature is search suggestions. While a reader types in a search box, the script asks `/search/suggest` for the best matches. The full-text index answers, and the script shows the matches in a list below the box.

## Consequences

- The script's file name is in every stored page. A change to the script means rendering every page again (`rebuildAll`), as a change to the stylesheet does.
- Readers with JavaScript turned off, and the browser tests that run without it, keep the full site. The browser tests for the script run in a separate project with JavaScript turned on.
- The script takes the Tab stop from a table or a block of code that doesn't scroll ([architecture](../architecture.md#tables-and-code)). It measures them when the page loads, which nobody sees.
- Suggestions read D1 while readers type. The edge cache answers a repeated prefix for 60 seconds. The script waits for a pause in typing, and it cancels a request that a newer one replaces. A rate limit per IP address is still open work.
