import { describe, expect, it, vi } from 'vitest';
import { MAX_REQUESTS_PER_LINK, checkLink, internet } from '../src/link-fetcher.js';
import { PUBLIC_IP, fakeNetwork } from './link-network.js';
import { ORIGIN } from './helpers.js';

const LINK = 'https://history.example/mill';
const OTHER = 'https://archive.example/mill';
const check = (network = fakeNetwork(), timeout?: number, address = LINK) =>
  checkLink(address, ORIGIN, network, timeout);

describe('checkLink', () => {
  it('asks with HEAD only, if that works', async () => {
    const network = fakeNetwork();
    expect(await check(network)).toBe('works');
    expect(network.asked).toEqual([`HEAD ${LINK}`]);
  });

  it.each([403, 404, 405, 500, 501, 'breaks', 'never'] as const)(
    'asks with GET after HEAD gave %s',
    async (answer) => {
      const network = fakeNetwork({ [LINK]: { HEAD: answer, GET: 200 } });
      expect(await check(network, 50)).toBe('works');
      expect(network.asked).toEqual([`HEAD ${LINK}`, `GET ${LINK}`]);
    },
  );

  it.each([404, 410])('takes %s for a page that is gone', async (status) => {
    expect(await check(fakeNetwork({ [LINK]: status }))).toBe('not-found');
  });

  it.each([400, 401, 403, 418, 451, 500, 502, 503, 530, 'breaks', 'never'] as const)(
    'can’t tell anything from %s',
    async (answer) => {
      expect(await check(fakeNetwork({ [LINK]: answer }), 50)).toBe('unclear');
    },
  );

  it('leaves a site alone that gets too many requests', async () => {
    const network = fakeNetwork({ [LINK]: 429 });
    expect(await check(network)).toBe('unclear');
    expect(network.asked).toHaveLength(1);
  });

  it('knows a host that does not exist, and asks it nothing', async () => {
    const network = fakeNetwork({}, { 'history.example': 'no-host' });
    expect(await check(network)).toBe('no-host');
    expect(network.asked).toEqual([]);
  });

  it.each([[[]], ['fails']] as const)('can’t tell anything if DNS gives %j', async (answer) => {
    const network = fakeNetwork({}, { 'history.example': answer });
    expect(await check(network)).toBe('unclear');
    expect(network.asked).toEqual([]);
  });

  it('does not wait for DNS forever', async () => {
    const network = { ...fakeNetwork(), addressesOf: () => new Promise<never>(() => {}) };
    expect(await check(network, 20)).toBe('unclear');
    expect(network.asked).toEqual([]);
  });

  it('opens nothing after the time is over', async () => {
    const network = {
      ...fakeNetwork(),
      addressesOf: () =>
        new Promise<string[]>((resolve) => setTimeout(() => resolve([PUBLIC_IP]), 60)),
    };
    expect(await check(network, 20)).toBe('unclear');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(network.asked).toEqual([]);
  });

  it('sends nothing about the site or a person, and keeps no cookie', async () => {
    const network = fakeNetwork({ [LINK]: { to: OTHER }, [OTHER]: 404 });
    await check(network);
    expect(network.requests).toHaveLength(4);
    for (const { headers, redirect, cache } of network.requests) {
      expect({ redirect, cache }).toEqual({ redirect: 'manual', cache: 'no-store' });
      expect(headers).toEqual({
        accept: 'text/html,*/*;q=0.8',
        'user-agent': 'Mozilla/5.0 (compatible; LocalGazetteer link checker)',
      });
    }
  });

  it('comes back later if the Worker may send no more requests', async () => {
    for (const message of [
      'Too many subrequests.',
      'Too many API requests by single Worker invocation.',
    ]) {
      const fetch = () => Promise.reject(new Error(message));
      expect(await check({ ...fakeNetwork(), fetch })).toBe('later');
      expect(await check({ ...fakeNetwork(), addressesOf: fetch })).toBe('later');
    }
  });

  it('leaves no timer behind, and waits until an answer is given up', async () => {
    const started = vi.spyOn(globalThis, 'setTimeout');
    const stopped = vi.spyOn(globalThis, 'clearTimeout');
    let isOpen = true;
    const cancel = async () => {
      await Promise.resolve();
      isOpen = false;
    };
    const network = {
      ...fakeNetwork(),
      fetch: async () => {
        isOpen = true;
        return new Response(new ReadableStream({ cancel }, { highWaterMark: 0 }), { status: 200 });
      },
    };
    expect(await check(network)).toBe('works');
    expect(isOpen).toBe(false);
    expect(started).toHaveBeenCalledOnce();
    expect(stopped).toHaveBeenCalledWith(started.mock.results[0]?.value);
    vi.restoreAllMocks();
  });

  it('never reads the text of an answer', async () => {
    const pulled = vi.fn();
    const cancelled = vi.fn();
    const body = () =>
      new ReadableStream({ pull: pulled, cancel: cancelled }, { highWaterMark: 0 });
    const network = { ...fakeNetwork(), fetch: async () => new Response(body(), { status: 404 }) };
    expect(await check(network)).toBe('not-found');
    expect(pulled).not.toHaveBeenCalled();
    expect(cancelled).toHaveBeenCalledTimes(2);
  });
});

describe('redirects', () => {
  it.each([301, 302, 303, 307, 308])('are followed with %s', async (status) => {
    const network = fakeNetwork({ [LINK]: { to: '/new#part', status } });
    expect(await check(network)).toBe('works');
    expect(network.asked).toEqual([`HEAD ${LINK}`, 'HEAD https://history.example/new']);
  });

  it('can end at a page or a host that is gone', async () => {
    expect(await check(fakeNetwork({ [LINK]: { to: OTHER }, [OTHER]: 404 }))).toBe('not-found');
    expect(
      await check(fakeNetwork({ [LINK]: { to: OTHER } }, { 'archive.example': 'no-host' })),
    ).toBe('no-host');
  });

  it.each([
    'http://127.0.0.1/',
    'http://2130706433/',
    'http://[::1]/',
    'http://169.254.169.254/latest/meta-data/',
    'http://localhost:8787/',
    'http://router.local/',
    'https://archive.example:8443/',
    'https://dot:secret@archive.example/',
    'ftp://archive.example/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    `${ORIGIN}/admin`,
    `//${new URL(ORIGIN).host}/`,
  ])('are not followed to %s', async (to) => {
    const network = fakeNetwork({ [LINK]: { to: OTHER }, [OTHER]: { to } });
    expect(await check(network)).toBe('unclear');
    expect(network.asked).toEqual([`HEAD ${LINK}`, `HEAD ${OTHER}`]);
  });

  it.each(['127.0.0.1', '10.0.0.8', '169.254.169.254', '::1', 'fd00::1', '::ffff:10.0.0.1'])(
    'are not followed to a name that leads to %s, and neither is a link',
    async (ip) => {
      const inside = { 'archive.example': [PUBLIC_IP, ip] };
      const network = fakeNetwork({ [LINK]: { to: OTHER } }, inside);
      expect(await check(network)).toBe('unclear');
      expect(network.asked).toEqual([`HEAD ${LINK}`]);
      const direct = fakeNetwork({}, inside);
      expect(await check(direct, undefined, OTHER)).toBe('unclear');
      expect(direct.asked).toEqual([]);
    },
  );

  it('end after a few, and GET would not help', async () => {
    const network = fakeNetwork({ [LINK]: { to: LINK } });
    expect(await check(network)).toBe('unclear');
    expect(network.asked).toHaveLength(6);
  });

  it('never take more requests than a run keeps for a link', async () => {
    const at = (i: number, kind: string) => `https://${kind}-${i}.example/`;
    const answers = Object.fromEntries(
      [0, 1, 2, 3, 4, 5].flatMap((i) => [
        [at(i, 'head'), { to: at(i + 1, 'head') }],
        [at(i, 'get'), i < 5 ? { to: at(i + 1, 'get') } : 404],
      ]),
    );
    const network = fakeNetwork({
      ...answers,
      [at(5, 'head')]: 404,
      [LINK]: { HEAD: { to: at(1, 'head') }, GET: { to: at(1, 'get') } },
    });
    expect(await check(network)).toBe('not-found');
    const used = network.asked.length + 2 * network.lookups.length;
    expect(used).toBeGreaterThan(30);
    expect(used).toBeLessThanOrEqual(MAX_REQUESTS_PER_LINK);
  });

  it('look each host up once, also for GET', async () => {
    const network = fakeNetwork({
      [LINK]: { to: '/new' },
      'https://history.example/new': { to: OTHER },
      [OTHER]: 404,
    });
    expect(await check(network)).toBe('not-found');
    expect(network.asked).toHaveLength(6);
    expect(network.lookups).toEqual(['history.example', 'archive.example']);
  });

  it('wait for another time if the host of one belongs to another link', async () => {
    const network = fakeNetwork({ [LINK]: { to: OTHER } });
    const mayContact = (host: string) => host !== 'archive.example';
    expect(await checkLink(LINK, ORIGIN, network, undefined, mayContact)).toBe('later');
    expect(network.asked).toEqual([`HEAD ${LINK}`]);
    expect(network.lookups).toEqual(['history.example']);
  });

  it('can go to https, back to http and to https again, and HEAD can fail at the end', async () => {
    const plain = LINK.replace('https', 'http');
    const last = 'https://history.example/last';
    const network = fakeNetwork({
      [LINK]: { to: plain },
      [plain]: { to: last },
      [last]: { HEAD: 405, GET: 200 },
    });
    expect(await check(network)).toBe('works');
    expect(network.asked.at(-1)).toBe(`GET ${last}`);
  });

  it('say nothing without an address to go to', async () => {
    const network = { ...fakeNetwork(), fetch: async () => new Response(null, { status: 301 }) };
    expect(await check(network)).toBe('unclear');
    const bad = fakeNetwork({ [LINK]: { to: 'https://' } });
    expect(await check(bad)).toBe('unclear');
    expect(bad.asked).toEqual([`HEAD ${LINK}`]);
  });
});

describe('the lookup of a host', () => {
  /** A resolver with these answers for each type of record. */
  function resolver(answers: Record<string, unknown>, status = 200) {
    const asked: string[] = [];
    const network = internet(async (address) => {
      asked.push(address);
      const type = new URL(address).searchParams.get('type') ?? '';
      return Response.json(answers[type], { status });
    });
    return { asked, find: () => network.addressesOf('a.example', new AbortController().signal) };
  }
  const answer = (...records: [type: number, data: string][]) => ({
    Status: 0,
    Answer: records.map(([type, data]) => ({ name: 'a.example', type, TTL: 60, data })),
  });

  it('has the IPv4 and IPv6 addresses, without other records', async () => {
    const { find, asked } = resolver({
      A: answer([5, 'b.example.'], [1, PUBLIC_IP]),
      AAAA: answer([5, 'b.example.'], [28, '2606:4700::1111']),
    });
    expect(await find()).toEqual([PUBLIC_IP, '2606:4700::1111']);
    expect(asked).toEqual([
      'https://cloudflare-dns.com/dns-query?name=a.example&type=A',
      'https://cloudflare-dns.com/dns-query?name=a.example&type=AAAA',
    ]);
  });

  it('tells a name that does not exist from one without an address', async () => {
    expect(await resolver({ A: { Status: 3 }, AAAA: { Status: 3 } }).find()).toBe('no-host');
    expect(await resolver({ A: { Status: 0 }, AAAA: { Status: 0 } }).find()).toEqual([]);
  });

  it('says that a host does not exist only if both answers say so', async () => {
    const [ipv4, ipv6] = [answer([1, PUBLIC_IP]), answer([28, '2606:4700::1111'])];
    const none = { Status: 3 };
    expect(await resolver({ A: ipv4, AAAA: none }).find()).toEqual([PUBLIC_IP]);
    expect(await resolver({ A: none, AAAA: ipv6 }).find()).toEqual(['2606:4700::1111']);
    expect(await resolver({ A: { Status: 0 }, AAAA: none }).find()).toEqual([]);
    expect(await resolver({ A: none, AAAA: { Status: 0 } }).find()).toEqual([]);
  });

  it('fails if the resolver can’t tell', async () => {
    await expect(resolver({ A: { Status: 2 }, AAAA: answer() }).find()).rejects.toThrow('error 2');
    await expect(resolver({ A: {}, AAAA: {} }).find()).rejects.toThrow('DNS has the error');
    await expect(resolver({}, 503).find()).rejects.toThrow('503');
  });
});
