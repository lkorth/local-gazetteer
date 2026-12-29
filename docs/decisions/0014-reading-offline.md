# 0014: Reading offline

Status: Accepted, 2026-12-24

## Situation

People read about a place while they are in it, often where a phone has no signal. A page that they opened at home should still open there. Browsers do have a cache, but every page tells them to ask the server first ([decision 0003](0003-cache-busting.md)), so without a connection nothing opens.

## Decision

A service worker from `packages/offline` keeps every page that a reader opens, with its stylesheet, fonts, scripts and pictures. The reader script starts it after the page has loaded.

### The server comes first

- With a connection, every page comes from the server, so an edit still shows at once. The kept copy is only for a request that fails.
- A kept copy says that it is a copy, and from when, in a bar at the bottom of the screen. The service worker writes the time into the copy as an attribute of `<html>`, and the reader script shows it.
- The browser asks for a page while the service worker starts (navigation preload), so pages do not wait for it.
- Files with a hash in their name never change, so they come from the device. So do the parts of the map's tile file.

We did not show the kept copy first and refresh it in the background. It is faster, but a reader would see the old page after an edit, and so would its author.

### What is kept

- Only pages that are the same for every reader. The dynamic pages send `Cache-Control: no-store`, and the service worker never keeps a page with that header. Nothing on the device shows who is signed in.
- A picture or a map file only if the answer has that type. An editor can write `![](/account)`, and the browser then asks for that page as a picture.
- Of each photo, a WebP file of a middle size, unless a file that is at least as large is there already. The browser can load another size for the page at the same moment, and then both are kept. Waiting for it would cost more than a second small file now and then. Without a connection, the largest one stands in for every other size.
- Not search results. Each query is a page of its own, and they would push out the pages that a reader wants.
- The pages opened last, up to a limit in `packages/offline/src/keeper.ts`. The files of an earlier release go when no kept page needs them.
- A page that the server no longer has is removed from the device when the reader opens it again.
- Only what the reader opened, and no search of the kept pages. We do not download the rest of the site, because it costs data that the reader did not ask to spend.

### Every other page

`/offline` is a render target like any page, so it has the look of the site. The service worker shows it at the address of a page that it does not have. The reader script adds a list of the pages on the device. Search and editing need the server, so they lead here too. The service worker leaves form posts alone. An editor who publishes without a connection gets the browser's own error, and the draft stays in the browser.

### The address of the service worker

- The file is `/assets/offline-worker.js`, with no hash. A browser looks for a new version at the address it knows, so a new name would leave the old one running.
- It is under `/assets/`, so the security policy of [decision 0009](0009-javascript-on-reading-pages.md) stays as it is. A service worker there can serve the whole site only if its answer has the header `Service-Worker-Allowed: /`. `public/_headers` of the instance sets it.

This changes one rule of decision 0009: the reader script now does work at page load. It registers the service worker, and it fetches nothing itself.

## Consequences

- Browsers run a service worker only over HTTPS and on `localhost`. A phone that opens a development server by its network address does not keep pages.
- Without the header or the file, the reader script logs a warning, and the site works as before.
- A service worker stays in the browsers of readers until it is told to go. To turn this feature off, publish a script at the same address that deletes the `gazetteer-` caches and calls `registration.unregister()`. Do not only delete the file.
- The slug `offline` is reserved.
- On the first visit, the service worker starts after the page. The map on that page works offline only after the reader opens a page with a map again.
- Anyone who uses the same browser can see which pages are on the device, as in the browser's history. Clearing the site data in the browser removes them.
- The browser can delete the copies when the device is short of space. Safari also deletes them after seven days of use in which the reader does not visit the site.
