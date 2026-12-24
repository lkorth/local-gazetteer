/** What the service worker and the reader script both need to know (decision 0014). */

/**
 * The address of the service worker. It has no hash in its name, because the browser looks
 * for a new version at the address that it knows.
 */
export const OFFLINE_WORKER_PATH = '/assets/offline-worker.js';

/** The page that shows in place of a page that the browser did not keep. */
export const OFFLINE_PAGE_PATH = '/offline';

/** The browser cache with the pages, each under its path. */
export const PAGE_CACHE = 'gazetteer-pages';

/** The header of everything kept, with the time it was stored, as an ISO timestamp. */
export const SAVED_AT_HEADER = 'x-gazetteer-saved-at';

/**
 * The attribute of `<html>` with the same time. Only a kept copy has it, so the reader script
 * can tell the reader. A message from the service worker can arrive before the page exists.
 */
export const SAVED_AT_ATTRIBUTE = 'data-saved-at';

/** From a page to the service worker: keep the page at this path, which I show. */
export interface KeepMessage {
  keep: string;
}
