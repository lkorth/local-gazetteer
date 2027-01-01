import type { GazetteerConfig } from '@local-gazetteer/core';
import {
  afterCheck,
  checkableAddress,
  hostToSpare,
  renderMarkdown,
  splitFrontmatter,
} from '@local-gazetteer/core';
import type { LinkNetwork } from './link-fetcher.js';
import { MAX_REQUESTS_PER_LINK, checkLink } from './link-fetcher.js';
import type { UnreadPage } from './link-repository.js';
import { D1ExternalLinks } from './link-repository.js';

/**
 * Pages that one job reads for their links, and characters of their text. Nearly all of the time is
 * CPU time, up to four seconds for a million characters.
 */
const PAGES_PER_RUN = 200;
const CHARACTERS_PER_RUN = 500_000;

/** Pages that the job asks for at once, and characters of links in one batch to D1. */
const PAGES_PER_PART = 50;
const CHARACTERS_PER_BATCH = 200_000;

/** The links of one page that count. More of them are no sources, and would take all the checks. */
export const LINKS_PER_PAGE = 300;

/** Links that one job checks. So a site can have about 20,000 before its checks fall behind. */
export const CHECKS_PER_RUN = 30;

/**
 * Requests that the checks of one job may send, also to DNS. Most links take three to six. A Worker
 * on the Paid plan has 10,000 for everything that the job does, with the calls to D1 and R2.
 */
export const REQUESTS_PER_RUN = 500;

/**
 * Checks at the same moment. A Worker has at most six connections that wait for an answer, and a
 * check uses two while it asks DNS.
 */
const CHECKS_AT_ONCE = 3;

/** False if the site turned the checks off. */
export const checksLinks = (config: GazetteerConfig) => config.checkExternalLinks !== false;

/**
 * The work of the scheduled job on links to other sites (decision 0034). First it reads the pages that
 * changed since the last time, and then it checks the next links. Without a network, it only reads.
 */
export async function checkExternalLinks(
  db: D1Database,
  config: GazetteerConfig,
  network: LinkNetwork | null,
  clock: () => Date = () => new Date(),
): Promise<void> {
  if (!checksLinks(config)) return;
  const links = new D1ExternalLinks(db);
  // The checks don't need it, so they go on with the links that are there.
  await readPages(links, config).catch((error: unknown) =>
    console.error('reading the links of the pages failed', error),
  );
  if (!network) return;
  const waiting = await links.take(CHECKS_PER_RUN, clock().getTime());
  /** Which link may contact a host in this run. Each link has its own host from the start. */
  const owners = new Map(waiting.map(({ id, address }) => [hostToSpare(address), id]));
  let requests = REQUESTS_PER_RUN;

  const checkNext = async () => {
    // Each check first takes as many requests as it can need, and gives the rest back.
    while (requests >= MAX_REQUESTS_PER_LINK) {
      const link = waiting.shift();
      if (!link) return;
      requests -= MAX_REQUESTS_PER_LINK;
      let used = 0;
      const counted: LinkNetwork = {
        // One for each kind of address.
        addressesOf: (...args) => ((used += 2), network.addressesOf(...args)),
        fetch: (...args) => (used++, network.fetch(...args)),
      };
      const mayContact = (host: string) => {
        if (!owners.has(host)) owners.set(host, link.id);
        return owners.get(host) === link.id;
      };
      try {
        const { address } = link;
        const result = await checkLink(address, config.site.origin, counted, undefined, mayContact);
        const now = clock().getTime();
        // Without a result, the link is due again in the next run.
        if (result !== 'later') await links.store(link, afterCheck(link, result, now), now);
      } catch (error) {
        // By its id, because an address can have anything in it.
        console.error(`checking the link ${link.id} failed`, error);
      }
      requests += MAX_REQUESTS_PER_LINK - used;
    }
  };
  await Promise.all(Array.from({ length: CHECKS_AT_ONCE }, checkNext));
  await links.release(waiting);
}

/**
 * Brings the list of links up to date with the pages. A page that fails stays unread, and the job
 * goes on with the next one.
 */
async function readPages(links: D1ExternalLinks, config: GazetteerConfig): Promise<void> {
  let read = 0;
  let characters = 0;
  let after = '';
  let hasMore = true;
  while (hasMore) {
    const pages = await links.unreadPages(after, PAGES_PER_PART);
    hasMore = pages.length === PAGES_PER_PART;
    let batch: ReadPage[] = [];
    let size = 0;
    for (const { slug, revisionId, source } of pages) {
      if (read >= PAGES_PER_RUN || characters >= CHARACTERS_PER_RUN) {
        await storeBatch(links, batch);
        // The next run goes on. Until then, a link that moved can still be on an unread page.
        return;
      }
      read++;
      characters += source.length;
      after = slug;
      let page: ReadPage;
      try {
        page = { slug, revisionId, links: linksIn(source, config) };
      } catch (error) {
        console.error(`reading the links of ${slug} failed`, error);
        continue;
      }
      const length = JSON.stringify(page.links).length;
      if (size + length > CHARACTERS_PER_BATCH) {
        await storeBatch(links, batch);
        batch = [];
        size = 0;
      }
      batch.push(page);
      size += length;
    }
    await storeBatch(links, batch);
  }
  await links.removeUnused();
}

type ReadPage = Parameters<D1ExternalLinks['storeLinks']>[0][number];

/** Stores the links of some pages. If that fails, it tries each page alone, to lose only the bad one. */
async function storeBatch(links: D1ExternalLinks, pages: readonly ReadPage[]): Promise<void> {
  try {
    await links.storeLinks(pages);
  } catch (error) {
    if (pages.length > 1) for (const page of pages) await storeBatch(links, [page]);
    else console.error(`storing the links of ${pages[0]?.slug} failed`, error);
  }
}

/** The links of a text that the job may open. The others are never stored. */
function linksIn(source: UnreadPage['source'], config: GazetteerConfig) {
  const siteOrigin = config.site.origin;
  // The same way as for the page, so these are exactly the links that readers see.
  const { externalLinks } = renderMarkdown(splitFrontmatter(source)?.body ?? source, {
    siteOrigin,
  });
  const allowed = new Set(
    externalLinks
      .map((address) => checkableAddress(address, siteOrigin))
      .filter((address) => address !== null),
  );
  return [...allowed]
    .slice(0, LINKS_PER_PAGE)
    .map((address) => ({ address, host: hostToSpare(address) }));
}
