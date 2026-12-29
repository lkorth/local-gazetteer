import { mappedIpv4, parseIpv4, parseIpv6 } from './client-network.js';

/** An IP network in groups of 16 bits: two for IPv4, eight for IPv6. */
export interface IpRange {
  groups: readonly number[];
  bits: number;
}

/**
 * The widest networks that a list of crawlers can hold. The lists have far smaller ones, and a
 * list that is broken or tampered with must not let half the internet in.
 */
const WIDEST = { ipv4: 16, ipv6: 32 };

/** The most networks in one list. */
const MAX_RANGES = 10_000;

/** Reads "192.0.2.0/24" or "2001:db8::/32", or returns null for anything else. */
export function parseIpRange(text: string): IpRange | null {
  const [address = '', length = '', ...rest] = text.split('/');
  const groups = parseAddress(address);
  if (!groups || rest.length || !/^\d{1,3}$/.test(length)) return null;
  const bits = Number(length);
  return bits <= groups.length * 16 ? { groups, bits } : null;
}

/** True if the address is in one of the networks. */
export function isInRanges(address: string, ranges: readonly IpRange[]): boolean {
  const parsed = parseAddress(address);
  // Only here and not for a network, so that no list can name all of IPv4 as ::ffff:0:0/96.
  const groups = parsed && (mappedIpv4(parsed) ?? parsed);
  return groups !== null && ranges.some((range) => contains(range, groups));
}

/**
 * The networks in a file of the form that the search engines share:
 * `{"prefixes": [{"ipv4Prefix": "192.0.2.0/24"}, {"ipv6Prefix": "2001:db8::/64"}]}`. One bad entry
 * makes the whole file unusable, because then nobody knows what the rest is worth.
 */
export function crawlerRanges(file: unknown): string[] | null {
  const { prefixes } = (file ?? {}) as { prefixes?: unknown };
  if (!Array.isArray(prefixes) || !prefixes.length || prefixes.length > MAX_RANGES) return null;
  const ranges = prefixes.map((entry: unknown) => {
    const { ipv4Prefix, ipv6Prefix } = (entry ?? {}) as Record<string, unknown>;
    const text = ipv4Prefix ?? ipv6Prefix;
    const range = typeof text === 'string' ? parseIpRange(text) : null;
    const widest = range?.groups.length === 2 ? WIDEST.ipv4 : WIDEST.ipv6;
    return range && range.bits >= widest ? (text as string) : null;
  });
  return ranges.every((range) => range !== null) ? ranges : null;
}

function contains({ groups, bits }: IpRange, address: readonly number[]): boolean {
  return (
    groups.length === address.length &&
    groups.every((group, i) => {
      const ignored = 16 - Math.min(16, Math.max(0, bits - i * 16));
      return group >> ignored === (address[i] ?? 0) >> ignored;
    })
  );
}

function parseAddress(text: string): number[] | null {
  const trimmed = text.trim().toLowerCase();
  if (!trimmed.includes(':')) {
    const parts = parseIpv4(trimmed);
    if (!parts) return null;
    const [a = 0, b = 0, c = 0, d = 0] = parts;
    return [(a << 8) | b, (c << 8) | d];
  }
  return parseIpv6(trimmed);
}
