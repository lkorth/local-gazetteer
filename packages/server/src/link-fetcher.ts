import type { LinkResult } from '@local-gazetteer/core';
import { checkableAddress, hostToSpare, isPublicAddress } from '@local-gazetteer/core';

// Opens a link to another site, to see if it still works (decision 0034). Strangers wrote these
// addresses, so read docs/security.md before you change anything here.

/** How the job reaches other sites. Tests and the seed have one that answers by itself. */
export interface LinkNetwork {
  /** The IP addresses of a host, or `no-host` if DNS says that the name doesn't exist. */
  addressesOf: (host: string, signal: AbortSignal) => Promise<readonly string[] | 'no-host'>;
  fetch: (address: string, init: RequestInit) => Promise<Response>;
}

/** For one try, with all its redirects. A link gets at most two: `HEAD`, and then `GET`. */
const TIMEOUT_MS = 10_000;

const MAX_REDIRECTS = 5;

/** The most that one link can take: for each address, two to DNS and one to the site, both times. */
export const MAX_REQUESTS_PER_LINK = 2 * 3 * (1 + MAX_REDIRECTS);

/** What `fetch` says at the limit of the Worker for requests, in its words. It names no site. */
const WORKER_LIMIT = /too many (?:subrequests|api requests)/i;

const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** It names the engine. It must not name the site or a person. */
const USER_AGENT = 'Mozilla/5.0 (compatible; LocalGazetteer link checker)';

/**
 * The status of the last answer, or why there is none. `refused` is an address that the job may not
 * open, or a redirect that leads nowhere. After `failed`, another try can help.
 */
type Answer = number | 'no-host' | 'refused' | 'failed' | 'later';

/**
 * Checks one link. Only a 404, a 410 and a name that doesn't exist are problems. A site that refuses
 * robots, has an error or doesn't answer in time can be fine for people.
 *
 * `later` is no result: the job has to try again. Either the Worker may send no more requests, or a
 * redirect leads to a host that `mayContact` keeps for another link. It gets the host as `hostToSpare`
 * names it.
 */
export async function checkLink(
  address: string,
  siteOrigin: string,
  network: LinkNetwork,
  timeout = TIMEOUT_MS,
  mayContact: (host: string) => boolean = () => true,
): Promise<LinkResult | 'later'> {
  // GET goes the same way as HEAD. `fetch` asks DNS again anyway, so asking twice proves nothing.
  const found = new Map<string, ReturnType<LinkNetwork['addressesOf']>>();
  const addressesOf: LinkNetwork['addressesOf'] = (host, signal) => {
    const known = found.get(host) ?? network.addressesOf(host, signal);
    found.set(host, known);
    return known;
  };
  const way = { address, siteOrigin, network: { ...network, addressesOf }, mayContact };
  let answer = await open('HEAD', way, timeout);
  // Many sites answer HEAD with an error although the page is there. After 429, another request
  // would only be one more that the site doesn't want.
  const canHelp = answer === 'failed' || (typeof answer === 'number' && answer !== 429);
  if (canHelp && !isOk(answer)) answer = await open('GET', way, timeout);
  if (isOk(answer)) return 'works';
  if (answer === 404 || answer === 410) return 'not-found';
  return answer === 'no-host' || answer === 'later' ? answer : 'unclear';
}

/** Where a link leads, and what the job may use on the way. */
interface Way {
  address: string;
  siteOrigin: string;
  network: LinkNetwork;
  mayContact: (host: string) => boolean;
}

const isOk = (answer: Answer) => typeof answer === 'number' && answer >= 200 && answer < 300;

async function open(method: 'HEAD' | 'GET', way: Way, timeout: number): Promise<Answer> {
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    // Not every part of it has to listen to the signal.
    return await Promise.race([follow(method, way, signal), end(signal)]);
  } catch (error) {
    // The error can repeat the address, so nobody logs it.
    return WORKER_LIMIT.test(String(error)) ? 'later' : 'failed';
  } finally {
    clearTimeout(timer);
  }
}

const end = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('The site did not answer in time')));
  });

/** Follows the redirects by hand, because each one can lead to an address that isn't allowed. */
async function follow(
  method: 'HEAD' | 'GET',
  { address, siteOrigin, network, mayContact }: Way,
  signal: AbortSignal,
): Promise<Answer> {
  let next = address;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    // After the time is over, nobody waits for this any more.
    signal.throwIfAborted();
    const allowed = checkableAddress(next, siteOrigin);
    if (!allowed) return 'refused';
    if (!mayContact(hostToSpare(allowed))) return 'later';
    const ips = await network.addressesOf(new URL(allowed).hostname, signal);
    if (ips === 'no-host') return 'no-host';
    if (!ips.length || !ips.every(isPublicAddress)) return 'refused';
    signal.throwIfAborted();
    const response = await network.fetch(allowed, {
      method,
      redirect: 'manual',
      // An answer from a cache says nothing about the site.
      cache: 'no-store',
      headers: { accept: 'text/html,*/*;q=0.8', 'user-agent': USER_AGENT },
      signal,
    });
    // Nothing reads the text of the answer. Until it's given up, it can hold one of the few
    // connections of the Worker.
    await response.body?.cancel().catch(() => {});
    if (!REDIRECTS.has(response.status)) return response.status;
    const location = response.headers.get('location');
    if (!location || !URL.canParse(location, allowed)) return 'refused';
    next = new URL(location, allowed).href;
  }
  return 'refused';
}

const RESOLVER = 'https://cloudflare-dns.com/dns-query';
/** The numbers of the types of records, and of the answer "no such name", in DNS. */
const TYPES = { A: 1, AAAA: 28 } as const;
const NO_SUCH_NAME = 3;

/**
 * The real network. A Worker can't ask DNS directly, and a failed `fetch` doesn't say whether the
 * name exists, so this asks Cloudflare's public resolver over HTTPS.
 */
export function internet(fetcher: LinkNetwork['fetch'] = (input, init) => fetch(input, init)) {
  const lookUp = async (host: string, type: keyof typeof TYPES, signal: AbortSignal) => {
    const response = await fetcher(`${RESOLVER}?name=${encodeURIComponent(host)}&type=${type}`, {
      headers: { accept: 'application/dns-json' },
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`The resolver answered ${response.status}`);
    }
    const { Status, Answer = [] } = (await response.json()) as {
      Status?: number;
      Answer?: { type: number; data: string }[];
    };
    if (Status === NO_SUCH_NAME) return null;
    if (Status !== 0) throw new Error(`DNS has the error ${Status}`);
    return Answer.filter((record) => record.type === TYPES[type]).map((record) => record.data);
  };
  return {
    fetch: fetcher,
    addressesOf: async (host, signal) => {
      const [ipv4, ipv6] = await Promise.all([
        lookUp(host, 'A', signal),
        lookUp(host, 'AAAA', signal),
      ]);
      // Some name servers say that the name doesn't exist when it only has no IPv6 address.
      return ipv4 || ipv6 ? [...(ipv4 ?? []), ...(ipv6 ?? [])] : 'no-host';
    },
  } satisfies LinkNetwork;
}
