import type { IpRange } from './ip-ranges.js';
import { isInRanges, parseIpRange } from './ip-ranges.js';

// The rules for checking links to other sites (decision 0034). Strangers write these addresses and
// the scheduled job opens them, so the first half says what it may open at all.

/** A longer address is never checked. Servers refuse most of them too. */
const MAX_ADDRESS_LENGTH = 2000;

const MAX_HOST_LENGTH = 253;
/** A part of a name in DNS. An underscore is no part of a proper host name, but some sites have it. */
const LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;
/** The last part. It's never a number, so this leaves out IP addresses too. */
const LAST_LABEL = /^(?:[a-z]{2,}|xn--[a-z0-9-]+)$/;

/** Last parts of a name that only a private network or nobody uses. */
const LOCAL_NAMES: ReadonlySet<string> = new Set([
  'alt',
  'arpa',
  'corp',
  'home',
  'internal',
  'intranet',
  'invalid',
  'lan',
  'local',
  'localdomain',
  'localhost',
  'onion',
  'private',
  'test',
]);

/**
 * The address as the job may open it, without its section, or null. It allows only http and https on
 * their normal ports, a full name of a host, no user name or password, and no address of the site
 * itself. The job asks again for every redirect, and `isPublicAddress` about what the name leads to.
 */
export function checkableAddress(address: string, siteOrigin: string): string | null {
  if (!URL.canParse(address)) return null;
  // This turns every notation of an IPv4 address into the one with four numbers, and letters
  // outside of ASCII into the ones that DNS uses. It also leaves out the normal port.
  const url = new URL(address);
  if (!/^https?:$/.test(url.protocol) || url.port || url.username || url.password) return null;
  const host = nameOf(url);
  const labels = host.split('.');
  const last = labels.at(-1) ?? '';
  if (host.length > MAX_HOST_LENGTH || labels.length < 2 || !labels.every((l) => LABEL.test(l)))
    return null;
  if (!LAST_LABEL.test(last) || LOCAL_NAMES.has(last)) return null;
  if (withoutWww(host) === withoutWww(nameOf(new URL(siteOrigin)))) return null;
  url.hostname = host;
  url.hash = '';
  return url.href.length <= MAX_ADDRESS_LENGTH ? url.href : null;
}

/** The host whose addresses are checked one after the other. `www.` is the same one. */
export const hostToSpare = (address: string): string => withoutWww(nameOf(new URL(address)));

/** DNS takes one dot at the end of a name, and it changes nothing. */
const nameOf = (url: URL) => url.hostname.replace(/\.$/, '');
const withoutWww = (host: string) => host.replace(/^www\./, '');

const ranges = (...networks: string[]): IpRange[] =>
  networks.map((network) => {
    const range = parseIpRange(network);
    if (!range) throw new Error(`"${network}" is no network`);
    return range;
  });

/**
 * The IPv4 networks that the registry of IANA keeps from the public internet, and multicast:
 * https://www.iana.org/assignments/iana-ipv4-special-registry
 */
const NOT_PUBLIC_IPV4 = ranges(
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
);

/** All public IPv6 addresses are in here. */
const GLOBAL_IPV6 = ranges('2000::/3');
/** These are not, or they hold an IPv4 address: Teredo and others, the examples, and 6to4. */
const NOT_PUBLIC_IPV6 = ranges('2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20');

const EVERY_IPV4 = ranges('0.0.0.0/0');

/** True for an IP address on the public internet. */
export function isPublicAddress(ip: string): boolean {
  if (ip.includes(':')) return isInRanges(ip, GLOBAL_IPV6) && !isInRanges(ip, NOT_PUBLIC_IPV6);
  return isInRanges(ip, EVERY_IPV4) && !isInRanges(ip, NOT_PUBLIC_IPV4);
}

/** Why a link counts as broken: the site has no such page, or there is no such site. */
export type LinkProblem = 'not-found' | 'no-host';

/** What one check found. `unclear` is everything that can have another reason than a broken link. */
export type LinkResult = 'works' | LinkProblem | 'unclear';

export interface LinkHealth {
  /** Checks in a row that found a problem. One that was unclear in between doesn't count. */
  failures: number;
  /** What the last one of them found. */
  problem: LinkProblem | null;
  /** The time of the first one of them, in milliseconds. */
  failingSince: number | null;
}

const DAY = 24 * 60 * 60 * 1000;

/** People see a link as broken after this many checks in a row that found a problem. */
export const FAILURES_UNTIL_BROKEN = 3;

/** Until the next check of a link that works, or that nobody can tell anything about. */
export const CHECK_AGAIN_AFTER = 28 * DAY;
/** Until the next check after a first or second failure. A site can be half broken for a day or two. */
export const CONFIRM_AFTER = 3 * DAY;
/** Until the next check of a broken link, and of one with a failure and then no clear answer. */
export const RECHECK_BROKEN_AFTER = 7 * DAY;
/**
 * Until the next check after someone said that a link works. They were right and the check was
 * wrong, and it would probably be wrong again a few weeks later.
 */
export const CHECK_AFTER_DISMISSAL = 90 * DAY;

/** The state of a link after a check, and when to check it again. */
export function afterCheck(
  before: LinkHealth,
  result: LinkResult,
  now: number,
): LinkHealth & { nextCheckAt: number } {
  if (result === 'works')
    return {
      failures: 0,
      problem: null,
      failingSince: null,
      nextCheckAt: now + CHECK_AGAIN_AFTER,
    };
  if (result === 'unclear')
    return {
      ...before,
      nextCheckAt: now + (before.failures ? RECHECK_BROKEN_AFTER : CHECK_AGAIN_AFTER),
    };
  const failures = before.failures + 1;
  return {
    failures,
    problem: result,
    failingSince: before.failingSince ?? now,
    nextCheckAt: now + (failures < FAILURES_UNTIL_BROKEN ? CONFIRM_AFTER : RECHECK_BROKEN_AFTER),
  };
}

/** A broken link, for the list of them. */
export interface BrokenLink {
  id: string;
  address: string;
  problem: LinkProblem;
  failingSince: string;
  checkedAt: string;
  /** The first pages that use it, by title. */
  pages: readonly { slug: string; title: string }[];
  /** How many use it. */
  pageCount: number;
}
