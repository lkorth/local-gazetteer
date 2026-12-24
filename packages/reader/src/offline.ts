import type { KeepMessage } from '@local-gazetteer/offline/shared';
import {
  OFFLINE_PAGE_PATH,
  OFFLINE_WORKER_PATH,
  PAGE_CACHE,
  SAVED_AT_ATTRIBUTE,
  SAVED_AT_HEADER,
} from '@local-gazetteer/offline/shared';

/**
 * Starts the service worker, which keeps the pages that a reader opens (decision 0014), and
 * tells the reader when a page is a kept copy. Browsers offer it only over HTTPS and on
 * localhost.
 */
export function startOffline(): void {
  const container = (navigator as Partial<Navigator>).serviceWorker;
  if (!container) return;

  const savedPages = document.querySelector<HTMLElement>('[data-saved-pages]');
  const savedAt = document.documentElement.getAttribute(SAVED_AT_ATTRIBUTE);
  // Without a list, the page still says that there is no connection.
  if (savedPages) listSavedPages(savedPages).catch(() => undefined);
  else if (savedAt) showBar(savedAt);

  // After the page has loaded, so that the first visit is not slower.
  window.addEventListener('load', () => {
    container.register(OFFLINE_WORKER_PATH, { scope: '/' }).catch((error: unknown) => {
      console.warn('Pages cannot be kept for reading offline.', error);
    });
  });
  // The service worker did not see this page if it was not there yet, or if a form led here.
  // It never keeps a page that search engines skip, such as the editor, so it need not ask.
  const [visit] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  const isReadingPage = !document.querySelector('meta[name="robots"][content="noindex"]');
  if (isReadingPage && (!container.controller || visit?.redirectCount)) {
    const message: KeepMessage = { keep: location.pathname };
    void container.ready.then(({ active }) => active?.postMessage(message));
  }
}

/** Says that this page is a copy, and from when, in a bar at the edge of the screen. */
function showBar(savedAt: string): void {
  const text = document.createElement('p');
  text.setAttribute('role', 'status');
  const button = document.createElement('button');
  button.type = 'button';
  button.addEventListener('click', () => location.reload());
  const bar = document.createElement('div');
  bar.className = 'offline-bar';
  bar.append(text, button);
  document.body.append(bar);
  // The browser scrolls the element with the focus into view, and must not stop under the bar.
  new ResizeObserver(() => {
    document.documentElement.style.scrollPaddingBottom = `${bar.offsetHeight + 8}px`;
  }).observe(bar);

  // A screen reader reads a change to a status, so the text comes after the element.
  const showOffline = () => {
    text.textContent = `No connection. This is a copy from ${formatTime(savedAt)}.`;
    button.textContent = 'Try again';
  };
  showOffline();
  window.addEventListener('offline', showOffline);
  window.addEventListener('online', () => {
    text.textContent = 'You are online again. This page can be out of date.';
    button.textContent = 'Load the current page';
  });
}

/** Lists the pages in the browser, the one opened last first. */
async function listSavedPages(section: HTMLElement): Promise<void> {
  const cache = await caches.open(PAGE_CACHE);
  const pages = await Promise.all(
    (await cache.keys()).map(async ({ url }) => {
      const copy = await cache.match(url, { ignoreVary: true });
      const path = new URL(url).pathname;
      return {
        path,
        savedAt: copy?.headers.get(SAVED_AT_HEADER) ?? '',
        title: titleIn(path, (await copy?.text()) ?? ''),
      };
    }),
  );
  const items = pages
    .filter(({ path }) => path !== OFFLINE_PAGE_PATH)
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt))
    .map(({ path, title }) => {
      const link = document.createElement('a');
      link.href = path;
      link.textContent = title || path;
      const item = document.createElement('li');
      item.append(link);
      return item;
    });
  if (!items.length) return;
  const list = document.createElement('ul');
  list.className = 'link-list';
  list.append(...items);
  section.append(list);
  section.hidden = false;
}

/**
 * The name of a kept page: its heading, or the name of the site for the home page. The parsed
 * document is never shown, and nothing in it runs.
 */
function titleIn(path: string, html: string): string {
  const page = new DOMParser().parseFromString(html, 'text/html');
  const title = path === '/' ? page.title : page.querySelector('h1')?.textContent;
  return title?.trim() ?? '';
}

/** In the time zone of the reader, whose clock says how old the copy is. */
function formatTime(iso: string): string {
  return new Date(iso).toLocaleString(document.documentElement.lang || undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}
