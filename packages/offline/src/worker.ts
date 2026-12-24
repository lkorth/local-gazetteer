/**
 * The service worker. It keeps the pages that a reader opens and shows them when there is no
 * connection (decision 0014). With a connection, every page comes from the server, so an edit
 * shows at once.
 */
import type { Later } from './keeper.js';
import { Keeper, quietly } from './keeper.js';
import { requestKind } from './requests.js';
import type { KeepMessage } from './shared.js';

declare const self: ServiceWorkerGlobalScope;

const keeper = new Keeper({
  caches: self.caches,
  fetch: (input) => self.fetch(input),
  origin: self.location.origin,
  now: () => new Date(),
});

self.addEventListener('install', (event) => {
  event.waitUntil(keeper.install().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      // The browser then asks for a page while this worker starts, so no page waits for it.
      quietly(Promise.resolve(self.registration.navigationPreload?.enable())),
      quietly(keeper.cleanUp()),
    ]),
  );
});

self.addEventListener('message', (event) => {
  const path = (event.data as Partial<KeepMessage> | null)?.keep;
  if (typeof path === 'string') event.waitUntil(quietly(keeper.fetchPage(path)));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const kind = requestKind(request, self.location.origin);
  const later: Later = (work) => event.waitUntil(work);
  if (kind === 'page') event.respondWith(openPage(event));
  else if (kind === 'asset') event.respondWith(keeper.asset(request, later));
  else if (kind === 'file') event.respondWith(keeper.file(request, later));
  else if (kind === 'map-part') event.respondWith(keeper.mapPart(request, later));
});

async function openPage(event: FetchEvent): Promise<Response> {
  const { request } = event;
  let response: Response;
  try {
    const preloaded = (await event.preloadResponse) as Response | undefined;
    response = preloaded ?? (await self.fetch(request));
  } catch {
    return (await keeper.page(request.url)) ?? keeper.offlinePage();
  }
  event.waitUntil(quietly(keeper.keepPage(request.url, response.clone())));
  return response;
}
