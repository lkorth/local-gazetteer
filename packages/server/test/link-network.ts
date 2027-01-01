import type { LinkNetwork } from '../src/index.js';

/** What a site answers: a status, a redirect, or nothing in one of two ways. */
export type Answer = number | { to: string; status?: number } | 'never' | 'breaks';
type Answers = Record<string, Answer | { HEAD: Answer; GET: Answer }>;

export interface FakeNetwork extends LinkNetwork {
  /** Every request, for example "HEAD https://a.example/". */
  asked: string[];
  requests: RequestInit[];
  /** Every host that someone looked up. Each time is two requests in the real network. */
  lookups: string[];
}

export const PUBLIC_IP = '93.184.216.34';

/**
 * Other sites that answer from a list, so that no test needs a network. An address that isn't in it
 * answers 200. `dns` has the hosts that don't simply lead to a public address.
 */
export function fakeNetwork(
  answers: Answers = {},
  dns: Record<string, readonly string[] | 'no-host' | 'fails'> = {},
): FakeNetwork {
  const asked: string[] = [];
  const requests: RequestInit[] = [];
  const lookups: string[] = [];
  return {
    asked,
    requests,
    lookups,
    addressesOf: async (host) => {
      lookups.push(host);
      const found = dns[host] ?? [PUBLIC_IP];
      if (found === 'fails') throw new Error('SERVFAIL');
      return found;
    },
    fetch: async (address, init) => {
      const method = init.method as 'HEAD' | 'GET';
      asked.push(`${method} ${address}`);
      requests.push(init);
      const entry = answers[address] ?? 200;
      const answer = typeof entry === 'object' && 'HEAD' in entry ? entry[method] : entry;
      // It ignores the signal on purpose. The job must not depend on it.
      if (answer === 'never') return new Promise<Response>(() => {});
      if (answer === 'breaks') throw new TypeError('The connection broke');
      if (typeof answer === 'number') return new Response(null, { status: answer });
      return new Response(null, {
        status: answer.status ?? 301,
        headers: { location: answer.to },
      });
    },
  };
}
