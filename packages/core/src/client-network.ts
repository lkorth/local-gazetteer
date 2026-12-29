/**
 * The part of an IP address that stands for one client in a rate limit, or null if the text is
 * not an IP address.
 *
 * An IPv4 address stands for itself. An IPv6 client usually controls a whole /64 network and
 * can take a new address from it for each request, so only the first 64 bits count.
 */
export function clientNetwork(address: string): string | null {
  const text = address.trim().toLowerCase();
  if (!text.includes(':')) return parseIpv4(text)?.join('.') ?? null;
  const groups = parseIpv6(text);
  if (!groups) return null;
  const ipv4 = mappedIpv4(groups);
  if (ipv4) return ipv4.flatMap((g) => [g >> 8, g & 0xff]).join('.');
  return `${groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(':')}::/64`;
}

/**
 * The two groups of the IPv4 address in an IPv6 address such as ::ffff:192.0.2.1, or null. That is
 * an IPv4 client that reached an IPv6 socket.
 */
export function mappedIpv4(groups: readonly number[]): number[] | null {
  const isMapped = groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
  return isMapped ? groups.slice(6) : null;
}

export function parseIpv4(text: string): number[] | null {
  const parts = text.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return null;
  return parts.map(Number);
}

/** The eight groups of an IPv6 address. */
export function parseIpv6(text: string): number[] | null {
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const parsed = halves.map((half, i) => parseGroups(half, i === halves.length - 1));
  const [head, tail] = parsed;
  if (!head || tail === null) return null;
  if (tail === undefined) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  return missing < 1 ? null : [...head, ...Array<number>(missing).fill(0), ...tail];
}

/** Groups separated by colons. The last one of an address can be a whole IPv4 address. */
function parseGroups(text: string, last: boolean): number[] | null {
  if (text === '') return [];
  const groups: number[] = [];
  const parts = text.split(':');
  for (const [i, part] of parts.entries()) {
    const ipv4 = last && i === parts.length - 1 ? parseIpv4(part) : null;
    if (ipv4) {
      const [a = 0, b = 0, c = 0, d = 0] = ipv4;
      groups.push((a << 8) | b, (c << 8) | d);
    } else if (/^[0-9a-f]{1,4}$/.test(part)) groups.push(parseInt(part, 16));
    else return null;
  }
  return groups;
}
