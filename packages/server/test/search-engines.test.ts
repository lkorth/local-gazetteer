import { env } from 'cloudflare:workers';
import type { GeoGateConfig, SearchEngine } from '@local-gazetteer/core';
import { SEARCH_ENGINES } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorker, submitRevision } from '../src/index.js';
import { refreshSearchEngines } from '../src/search-engines.js';
import { ORIGIN, makeDeps, revision, source } from './helpers.js';
import { call } from './http.js';

// Search engines and the limit on reading (decision 0028). No test asks a real search engine.

const DAY_MS = 24 * 60 * 60 * 1000;
const AGENTS: Record<SearchEngine, string> = {
  google: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  bing: 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
  duckduckgo: 'DuckDuckBot/1.1; (+http://duckduckgo.com/duckduckbot.html)',
  apple: 'Mozilla/5.0 Safari/600 (Applebot/0.1; +http://www.apple.com/go/applebot)',
};
/** Networks for documentation, one for each engine, and an address in it. */
const NETWORKS: Record<SearchEngine, [prefix: string, address: string]> = {
  google: ['2001:db8:10::/64', '2001:db8:10::7'],
  bing: ['192.0.2.0/25', '192.0.2.9'],
  duckduckgo: ['198.51.100.4/32', '198.51.100.4'],
  apple: ['203.0.113.64/27', '203.0.113.70'],
};
const ENGINES = Object.keys(AGENTS) as SearchEngine[];

const config = (geoGate: GeoGateConfig) => ({ ...testConfig, geoGate });
const ALL = config({ read: { countries: ['US'] }, searchEngines: ENGINES });

/** The server keeps the lists in memory for each bucket, so each test has a bucket of its own. */
let bindings: typeof env;
let warnings: ReturnType<typeof vi.spyOn>;
let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  const CONTENT = new Proxy(env.CONTENT, {
    get(bucket, key) {
      const value = Reflect.get(bucket, key) as unknown;
      return typeof value === 'function' ? (value.bind(bucket) as unknown) : value;
    },
  });
  bindings = { ...env, CONTENT };
  warnings = vi.spyOn(console, 'warn').mockReturnValue();
  errors = vi.spyOn(console, 'error').mockReturnValue();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const listOf = (prefix: string) =>
  JSON.stringify({
    prefixes: [prefix.includes(':') ? { ipv6Prefix: prefix } : { ipv4Prefix: prefix }],
  });

/** An answer from an address, which can be another one after a redirect. */
const from = (url: string, response: Response) =>
  Object.defineProperty(response, 'url', { value: url }) as Response;

/** What each engine publishes, or a file of the test for all of them. */
function internet(file?: () => Response) {
  const asked: string[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    asked.push(url);
    if (file) {
      const response = file();
      return response.url ? response : from(url, response);
    }
    const engine = ENGINES.find((name) => SEARCH_ENGINES[name].ranges === url);
    return from(
      url,
      engine ? new Response(listOf(NETWORKS[engine][0])) : new Response('', { status: 404 }),
    );
  }) as typeof fetch;
  return { fetcher, asked };
}

const refresh = (now = new Date(), fetcher = internet().fetcher, site = ALL) =>
  refreshSearchEngines(bindings, site, now, fetcher);

async function crawl(
  agent: string,
  address: string | null,
  { site = ALL, path = '/elm-park', method = 'GET', country = 'CA' } = {},
) {
  const headers = new Headers({ 'user-agent': agent, accept: 'text/html' });
  if (address !== null) headers.set('cf-connecting-ip', address);
  const request = new Request(ORIGIN + path, { method, headers, cf: { country } } as RequestInit);
  return call(request, bindings, createWorker(site));
}

async function publishPark() {
  const result = await submitRevision(
    makeDeps({ newId: () => crypto.randomUUID() }),
    revision('elm-park', source({ title: 'Elm Park', type: 'topic' }, 'A quiet park.')),
  );
  if (!result.ok) throw new Error(result.errors.join(', '));
}

describe('a named search engine outside the limit', () => {
  beforeEach(publishPark);

  it.each(ENGINES)('%s reads from its own addresses only', async (engine) => {
    await refresh();
    const [, address] = NETWORKS[engine];
    const response = await crawl(AGENTS[engine], address);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('A quiet park.');
    expect(response.headers.has('x-robots-tag')).toBe(false);
    expect((await crawl(AGENTS[engine], address, { method: 'HEAD' })).status).toBe(200);
    for (const other of ENGINES.filter((name) => name !== engine))
      expect((await crawl(AGENTS[engine], NETWORKS[other][1])).status, other).toBe(403);
    // The address without the name, and a request that changes something.
    expect((await crawl('Mozilla/5.0 Firefox/140.0', address)).status).toBe(403);
    expect((await crawl(AGENTS[engine], address, { method: 'POST' })).status).toBe(403);
  });

  it('is found by its address if a user agent names several', async () => {
    await refresh();
    const agent = `${AGENTS.google} ${AGENTS.bing}`;
    const site = config({ read: { countries: ['US'] }, searchEngines: ['bing'] });
    expect((await crawl(agent, NETWORKS.bing[1])).status).toBe(200);
    expect((await crawl(agent, NETWORKS.bing[1], { site })).status).toBe(200);
    expect((await crawl(agent, NETWORKS.google[1], { site })).status).toBe(403);
    expect((await crawl(agent, NETWORKS.apple[1])).status).toBe(403);
    await env.CONTENT.delete('search-engines/bing.json');
    bindings = { ...bindings, CONTENT: Object.create(bindings.CONTENT) as R2Bucket };
    expect((await crawl(agent, NETWORKS.google[1])).status).toBe(200);
    expect((await crawl(agent, NETWORKS.apple[1])).status).toBe(503);
  });

  it.each([
    ['an empty object', '{}'],
    ['no JSON', '{"fetchedAt": '],
    ['nothing', 'null'],
    ['no date', '{"fetchedAt": "yesterday", "prefixes": ["192.0.2.0/24"]}'],
    ['no networks', '{"fetchedAt": "2026-12-29T00:00:00.000Z", "prefixes": [7]}'],
  ])('is asked to come back later if its list is broken: %s', async (_name, stored) => {
    await env.CONTENT.put('search-engines/google.json', stored);
    for (let i = 0; i < 2; i++)
      expect((await crawl(AGENTS.google, '192.0.2.200')).status).toBe(503);
    // The next run of the job repairs it.
    await refresh();
    bindings = { ...bindings, CONTENT: Object.create(bindings.CONTENT) as R2Bucket };
    expect((await crawl(AGENTS.google, NETWORKS.google[1])).status).toBe(200);
  });

  it('is refused if the site does not name it', async () => {
    await refresh();
    const site = config({ read: { countries: ['US'] }, searchEngines: ['google'] });
    expect((await crawl(AGENTS.google, NETWORKS.google[1], { site })).status).toBe(200);
    expect((await crawl(AGENTS.bing, NETWORKS.bing[1], { site })).status).toBe(403);
    const none = config({ read: { countries: ['US'] } });
    expect((await crawl(AGENTS.google, NETWORKS.google[1], { site: none })).status).toBe(403);
  });

  it('is asked to come back later while the site has no list', async () => {
    const response = await crawl(AGENTS.google, NETWORKS.google[1]);
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('3600');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(String(warnings.mock.calls)).toContain('no addresses of google');
    // Never the address in a log.
    expect(JSON.stringify([warnings.mock.calls, errors.mock.calls])).not.toContain('2001:db8');
  });

  it('is asked to come back later if R2 fails', async () => {
    bindings = {
      ...bindings,
      CONTENT: { get: () => Promise.reject(new Error('R2 is down')) } as unknown as R2Bucket,
    };
    expect((await crawl(AGENTS.google, NETWORKS.google[1])).status).toBe(503);
  });

  it('still reads with an old list, which refuses nobody', async () => {
    await refresh(new Date(Date.now() - 15 * DAY_MS));
    expect((await crawl(AGENTS.google, NETWORKS.google[1])).status).toBe(200);
    expect((await crawl(AGENTS.google, '192.0.2.200')).status).toBe(503);
  });

  it('needs no list from inside', async () => {
    expect((await crawl(AGENTS.google, '192.0.2.200', { country: 'US' })).status).toBe(200);
  });
});

describe('the lists of addresses', () => {
  const stored = async (engine: SearchEngine) =>
    (await env.CONTENT.get(`search-engines/${engine}.json`))?.json();

  it('are fetched once a day, for the named engines only', async () => {
    const site = config({ read: { countries: ['US'] }, searchEngines: ['bing', 'google'] });
    const { fetcher, asked } = internet();
    const start = new Date('2026-06-01T12:17:00.000Z');
    const later = (hours: number) => new Date(start.getTime() + hours * 3_600_000);
    await refresh(start, fetcher, site);
    expect(asked).toEqual([SEARCH_ENGINES.bing.ranges, SEARCH_ENGINES.google.ranges]);
    expect(await stored('bing')).toEqual({
      fetchedAt: start.toISOString(),
      prefixes: [NETWORKS.bing[0]],
    });
    await refresh(later(22), fetcher, site);
    expect(asked).toHaveLength(2);
    await refresh(later(24), fetcher, site);
    expect(asked).toHaveLength(4);
  });

  it.each<[string, () => Response]>([
    ['an error', () => new Response('no', { status: 500 })],
    ['a page', () => new Response('<!doctype html>')],
    ['an empty list', () => new Response('{"prefixes": []}')],
    ['the whole internet', () => new Response(listOf('0.0.0.0/0'))],
    ['a file without end', () => new Response(' '.repeat(2_000_001))],
    [
      'an answer that came without encryption',
      () => from('http://insecure.example/list.json', new Response(listOf('192.0.2.0/24'))),
    ],
    [
      'no answer',
      () => {
        throw new Error('no route');
      },
    ],
  ])('stay as they were after %s', async (_name, file) => {
    const start = new Date('2026-06-01T12:17:00.000Z');
    await refresh(start);
    await refresh(new Date(start.getTime() + 20 * DAY_MS), internet(file).fetcher);
    expect(await stored('google')).toMatchObject({ fetchedAt: start.toISOString() });
    expect(String(errors.mock.calls[0])).toContain('too old to refuse anyone');
  });

  it('are not read from an error or from an answer that is too large', async () => {
    const answers = [
      new Response('no', { status: 500 }),
      new Response('{}', { headers: { 'content-length': '2000001' } }),
    ];
    for (const answer of answers) {
      const text = vi.spyOn(answer, 'text');
      await refresh(
        new Date(),
        internet(() => answer).fetcher,
        config({
          read: { countries: ['US'] },
          searchEngines: ['google'],
        }),
      );
      expect(text).not.toHaveBeenCalled();
      expect(errors).toHaveBeenCalled();
    }
    expect(await stored('google')).toBeUndefined();
  });

  it('come after the pages that wait for a render, which matter more', async () => {
    const seen: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      seen.push('fetch');
      return Promise.reject(new Error('no route'));
    });
    const DB = new Proxy(env.DB, {
      get(db, key) {
        const value = Reflect.get(db, key) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (String(args[0]).includes('photo_cleanup')) seen.push('photos');
          return (value as (...a: unknown[]) => unknown).apply(db, args);
        };
      },
    });
    const { scheduled } = createWorker(
      config({ read: { countries: ['US'] }, searchEngines: ['google'] }),
    );
    await scheduled?.({} as ScheduledController, { ...bindings, DB }, {} as ExecutionContext);
    expect(seen[0]).toBe('photos');
    expect(seen.at(-1)).toBe('fetch');
  });

  it('are not needed without a limit on reading, or without engines', async () => {
    const { fetcher, asked } = internet();
    await refresh(new Date(), fetcher, config({ searchEngines: ['google'] }));
    await refresh(new Date(), fetcher, config({ read: { countries: ['US'] } }));
    await refresh(new Date(), fetcher, testConfig as ReturnType<typeof config>);
    expect(asked).toEqual([]);
  });
});

describe('robots.txt and the index', () => {
  const site = config({ read: { countries: ['US'] }, searchEngines: ['google'] });

  it('follow the setting, from anywhere', async () => {
    const response = await crawl('Mozilla/5.0', null, { site, path: '/robots.txt' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(await response.text()).toMatch(
      /^User-agent: Googlebot\n[^]*User-agent: \*\nDisallow: \/\n\nSitemap: https:\/\/anytown\.example\/sitemap\.xml\n$/,
    );
  });

  it('ask a crawler inside the limit not to index, unless it is named', async () => {
    await publishPark();
    const tag = async (agent: string) =>
      (await crawl(agent, null, { site, country: 'US' })).headers.get('x-robots-tag');
    expect(await tag(AGENTS.google)).toBeNull();
    expect(await tag(AGENTS.bing)).toBe('noindex');
    expect(await tag('SomeCrawler/1.0')).toBe('noindex');
    expect(await tag(`${AGENTS.bing} ${AGENTS.google}`)).toBeNull();
  });

  it('tell a cache that the answer depends on the user agent', async () => {
    await publishPark();
    for (const agent of [AGENTS.google, 'Mozilla/5.0'])
      expect((await crawl(agent, null, { site, country: 'US' })).headers.get('vary')).toMatch(
        /\bUser-Agent\b/i,
      );
    const without = config({ read: { countries: ['US'] } });
    const response = await crawl('Mozilla/5.0', null, { site: without, country: 'US' });
    expect(response.headers.get('vary') ?? '').not.toMatch(/User-Agent/i);
  });

  it('say so in the log if a static file hides the rules', async () => {
    const assets = (status: number) =>
      ({ fetch: () => Promise.resolve(new Response('', { status })) }) as unknown as Fetcher;
    const { fetcher } = internet();
    await refreshSearchEngines({ ...bindings, ASSETS: assets(404) }, site, new Date(), fetcher);
    expect(warnings).not.toHaveBeenCalled();
    await refreshSearchEngines({ ...bindings, ASSETS: assets(200) }, site, new Date(), fetcher);
    expect(String(warnings.mock.calls)).toContain('public/robots.txt hides the rules');
  });
});
