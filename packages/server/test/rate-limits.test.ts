import { env } from 'cloudflare:workers';
import { RATE_LIMITS, SIGN_IN_TOKEN_TTL_MS } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailMessage } from '../src/index.js';
import { D1PageRepository, R2HtmlStore, createApp, submitRevision } from '../src/index.js';
import { sha256Hex } from '../src/accounts.js';
import { D1RateLimiter } from '../src/rate-limiter.js';
import { makeDeps, revision, source } from './helpers.js';
import type { RequestOptions, Visitor } from './http.js';
import { call, get, postForm, signedIn } from './http.js';

const CLIENT = '203.0.113.7';
const OTHER_CLIENT = '198.51.100.20';

/** 20 minutes into an hour, so 40 minutes remain. */
const NOW = new Date('2026-06-01T12:20:00.000Z');

let logged: string[] = [];

/**
 * The bindings of an isolate that has not read the secret of the day yet. The Worker keeps the
 * secret per bucket object, and that outlives the reset of the storage between tests.
 */
function coldEnv(overrides: Partial<R2Bucket> = {}): typeof env {
  const real = env.CONTENT;
  const bucket = {
    get: (key: string) => real.get(key),
    put: (key: string, value: ArrayBufferView, options?: R2PutOptions) =>
      real.put(key, value, options),
    list: (options?: R2ListOptions) => real.list(options),
    delete: (keys: string | string[]) => real.delete(keys),
    ...overrides,
  };
  return { ...env, CONTENT: bucket as unknown as R2Bucket };
}

async function secretNames(): Promise<string[]> {
  const { objects } = await env.CONTENT.list({ prefix: 'rate-limit/' });
  return objects.map((o) => o.key);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  logged = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => {
      logged.push(parts.map(String).join(' '));
    });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Counts like Cloudflare's binding, with the clock of the test. */
class ClockedLimiter implements RateLimit {
  readonly counts = new Map<string, number>();
  limit({ key }: RateLimitOptions): Promise<RateLimitOutcome> {
    const { requests, periodSeconds } = RATE_LIMITS.search;
    const slot = `${key} ${Math.floor(Date.now() / (periodSeconds * 1000))}`;
    const count = this.counts.get(slot) ?? 0;
    if (count < requests) this.counts.set(slot, count + 1);
    return Promise.resolve({ success: count < requests });
  }
}

const storageDown = () => Promise.reject(new Error('storage is down'));
const BROKEN_BUCKET = {
  get: storageDown,
  put: storageDown,
  list: storageDown,
  delete: storageDown,
} as unknown as Partial<R2Bucket>;

/** D1 that fails each statement that matches. */
function failingDatabase(matches: RegExp): D1Database {
  return {
    prepare(sql: string) {
      if (matches.test(sql)) throw new Error('D1 is down');
      return env.DB.prepare(sql);
    },
    batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements),
  } as unknown as D1Database;
}

async function rows(): Promise<{ key: string; expires_at: string; count: number }[]> {
  const { results } = await env.DB.prepare('SELECT * FROM rate_limits ORDER BY key').all();
  return results as { key: string; expires_at: string; count: number }[];
}

describe('D1RateLimiter', () => {
  const rule = { requests: 5, periodSeconds: 3600 };
  const limiter = () => new D1RateLimiter(env.DB);

  it('never passes the limit, even with many requests at the same moment', async () => {
    const slots = await Promise.all(
      Array.from({ length: 30 }, () => limiter().take('edit:a', rule, NOW)),
    );
    expect(slots.filter((s) => s.allowed)).toHaveLength(5);
    expect(slots.find((s) => !s.allowed)).toEqual({ allowed: false, retryAfter: 40 * 60 });
  });

  it('counts each key alone, and starts again with the next period', async () => {
    for (let i = 0; i < 5; i++) await limiter().take('edit:a', rule, NOW);
    expect((await limiter().take('edit:b', rule, NOW)).allowed).toBe(true);
    const before = new Date('2026-06-01T12:59:59.999Z');
    expect(await limiter().take('edit:a', rule, before)).toEqual({ allowed: false, retryAfter: 1 });
    const after = new Date('2026-06-01T13:00:00.000Z');
    expect((await limiter().take('edit:a', rule, after)).allowed).toBe(true);
  });

  it('deletes the rows of periods that are over', async () => {
    await limiter().take('edit:a', rule, NOW);
    await limiter().take('edit:b', rule, new Date('2026-06-01T13:00:00.000Z'));
    expect((await rows()).map((r) => r.key)).toEqual(['edit:b']);
  });

  it('deletes a flood of old rows in parts, so one request never deletes them all', async () => {
    await env.DB.prepare(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 250)
       INSERT INTO rate_limits (key, expires_at, count)
       SELECT 'sign-in:' || i, '2026-06-01T12:00:00.000Z', 1 FROM n`,
    ).run();
    const left: number[] = [];
    for (let i = 0; i < 3; i++) {
      await limiter().take('edit:a', rule, NOW);
      left.push((await rows()).filter((r) => r.key !== 'edit:a').length);
    }
    expect(left).toEqual([150, 50, 0]);
  });

  it('takes a released slot again', async () => {
    for (let i = 0; i < 4; i++) await limiter().take('edit:a', rule, NOW);
    const slot = await limiter().take('edit:a', rule, NOW);
    if (!slot.allowed) throw new Error('no slot');
    await limiter().release(slot);
    expect((await limiter().take('edit:a', rule, NOW)).allowed).toBe(true);
    expect((await limiter().take('edit:a', rule, NOW)).allowed).toBe(false);
  });
});

describe('the search limit', () => {
  const { requests } = RATE_LIMITS.search;
  let words = 0;
  /** A query that no cache has seen, because the edge cache outlives a test. */
  const word = () => `limitword${++words}`;
  const bindings = () => ({ ...coldEnv(), SEARCH_LIMITER: new ClockedLimiter() });

  async function spend(options: RequestOptions, count: number): Promise<void> {
    for (let i = 0; i < count; i++)
      expect((await get(`/search/suggest?q=${word()}`, options)).status).toBe(200);
  }

  it('answers 429 to a search and to suggestions, which count together', async () => {
    const options = { client: CLIENT, bindings: bindings() };
    await spend(options, requests - 1);
    expect((await get(`/search?q=${word()}`, options)).status).toBe(200);

    const search = await get('/search?q=pancakes&type=history&area=old-town', options);
    expect(search.status).toBe(429);
    expect(search.headers.get('retry-after')).toBe('60');
    expect(search.headers.get('cache-control')).toBe('no-store');
    const html = await search.text();
    expect(html).toContain('Too many searches');
    expect(html).toContain('value="pancakes"');
    expect(html).toContain('<option value="history" selected>');
    expect(html).toContain('name="area" value="old-town"');

    const suggest = await get(`/search/suggest?q=${word()}`, options);
    expect(suggest.status).toBe(429);
    expect(suggest.headers.get('retry-after')).toBe('60');
    expect(suggest.headers.get('cache-control')).toBe('no-store');
    expect(await suggest.json()).toEqual({ results: [] });
  });

  it('works again after a minute, and never refuses another client', async () => {
    const options = { client: CLIENT, bindings: bindings() };
    await spend(options, requests);
    const path = `/search?q=${word()}`;
    expect((await get(path, options)).status).toBe(429);
    expect((await get(path, { ...options, client: OTHER_CLIENT })).status).toBe(200);
    vi.setSystemTime(NOW.getTime() + 60_000);
    // Another word, because the other client's answer is in the cache now.
    expect((await get(`/search?q=${word()}`, options)).status).toBe(200);
  });

  it('answers a repeated query from the cache, also above the limit', async () => {
    const options = { client: CLIENT, bindings: bindings() };
    const repeated = `/search/suggest?q=${word()}`;
    for (let i = 0; i < 5; i++) await get(repeated, options);
    expect([...options.bindings.SEARCH_LIMITER.counts.values()]).toEqual([1]);
    await spend(options, requests - 1);
    expect((await get(`/search/suggest?q=${word()}`, options)).status).toBe(429);
    expect((await get(repeated, options)).status).toBe(200);
  });

  it('counts the addresses of one IPv6 network as one client', async () => {
    const limiter = new ClockedLimiter();
    const bindings = { ...coldEnv(), SEARCH_LIMITER: limiter };
    const ask = (client: string) => get(`/search/suggest?q=${word()}`, { client, bindings });
    await ask('2001:db8:1:2::1');
    await ask('2001:db8:1:2:ffff::9');
    expect([...limiter.counts.values()]).toEqual([2]);
    await ask('2001:db8:1:3::1');
    expect(limiter.counts.size).toBe(2);
  });

  it('ignores other address headers, and gives requests with no address one shared key', async () => {
    const limiter = new ClockedLimiter();
    const bindings = { ...coldEnv(), SEARCH_LIMITER: limiter };
    for (const forged of ['192.0.2.1', '192.0.2.2'])
      await call(
        new Request(`https://anytown.example/search/suggest?q=${word()}`, {
          headers: { 'x-forwarded-for': forged, 'x-real-ip': forged, 'true-client-ip': forged },
        }),
        bindings,
      );
    expect([...limiter.counts.values()]).toEqual([2]);
  });

  it('gives the binding a key that is not the address or a plain hash of it', async () => {
    const limiter = new ClockedLimiter();
    const bindings = { ...coldEnv(), SEARCH_LIMITER: limiter };
    const ask = () => get(`/search/suggest?q=${word()}`, { client: CLIENT, bindings });
    await ask();
    const [key = ''] = limiter.counts.keys();
    expect(key).toMatch(/^search:[0-9a-f]{64} /);
    expect(key).not.toContain(await sha256Hex(CLIENT));
    expect(await secretNames()).toEqual(['rate-limit/2026-06-01']);
    // The secret changes with the day, and so does the key.
    vi.setSystemTime(new Date('2026-06-02T12:20:00.000Z'));
    await ask();
    expect(new Set([...limiter.counts.keys()].map((k) => k.split(' ')[0])).size).toBe(2);
  });

  it('keeps the secret of yesterday for late requests, and deletes the older ones', async () => {
    const limiter = new ClockedLimiter();
    const ask = async (iso: string, bindings = coldEnv()) => {
      vi.setSystemTime(new Date(iso));
      const before = new Set(limiter.counts.keys());
      await get(`/search/suggest?q=${word()}`, {
        client: CLIENT,
        bindings: { ...bindings, SEARCH_LIMITER: limiter },
      });
      const key = [...limiter.counts.keys()].find((k) => !before.has(k)) ?? '';
      return key.split(' ')[0];
    };
    const first = await ask('2026-06-01T23:50:00.000Z');
    await ask('2026-06-02T00:00:01.000Z');
    expect(await secretNames()).toEqual(['rate-limit/2026-06-01', 'rate-limit/2026-06-02']);
    // An isolate whose clock is behind still counts the client under the same key.
    expect(await ask('2026-06-01T23:59:59.000Z')).toBe(first);
    await ask('2026-06-03T00:00:01.000Z');
    expect(await secretNames()).toEqual(['rate-limit/2026-06-02', 'rate-limit/2026-06-03']);
  });

  it('agrees on one secret when the first requests of a day arrive together', async () => {
    const limiter = new ClockedLimiter();
    // Each environment stands for an isolate of its own.
    const isolates = [coldEnv(), coldEnv()].map((e) => ({ ...e, SEARCH_LIMITER: limiter }));
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        get(`/search/suggest?q=${word()}`, {
          client: CLIENT,
          bindings: isolates[i % isolates.length],
        }),
      ),
    );
    expect(await secretNames()).toEqual(['rate-limit/2026-06-01']);
    expect([...limiter.counts.values()]).toEqual([12]);
  });

  it('reads and writes the secret once for the simultaneous requests of one isolate', async () => {
    const calls: string[] = [];
    const bucket = env.CONTENT;
    const bindings = {
      ...coldEnv({
        put: ((key: string, value: ArrayBufferView, options?: R2PutOptions) => {
          calls.push('put');
          return bucket.put(key, value, options);
        }) as R2Bucket['put'],
        list: (options) => {
          calls.push('list');
          return bucket.list(options);
        },
      }),
      SEARCH_LIMITER: new ClockedLimiter(),
    };
    await Promise.all(
      Array.from({ length: 6 }, () => get(`/search/suggest?q=${word()}`, { bindings })),
    );
    expect(calls).toEqual(['put', 'list']);
  });

  it('uses the secret of another request when R2 refuses a second write', async () => {
    const limiter = new ClockedLimiter();
    const refusing = coldEnv({
      // R2 allows about one write a second to one key, and answers the others with an error.
      put: (async (key: string, value: ArrayBufferView) => {
        await env.CONTENT.put(key, value);
        throw new Error('put: rate limited (10058)');
      }) as unknown as R2Bucket['put'],
    });
    for (const bindings of [refusing, coldEnv()])
      await get(`/search/suggest?q=${word()}`, {
        client: CLIENT,
        bindings: { ...bindings, SEARCH_LIMITER: limiter },
      });
    expect([...limiter.counts.values()]).toEqual([2]);
    expect(logged).toEqual([]);
  });

  describe('when R2 refuses writes of the secret', () => {
    const refused = () => Promise.reject(new Error('put: rate limited (10058)'));

    /** Searches once in a new isolate whose writes go to `put`. True if the limiter counted. */
    async function counts(put: (key: string, value: ArrayBufferView) => Promise<unknown>) {
      const limiter = new ClockedLimiter();
      const bindings = {
        ...coldEnv({ put: put as unknown as R2Bucket['put'] }),
        SEARCH_LIMITER: limiter,
      };
      await get(`/search/suggest?q=${word()}`, { client: CLIENT, bindings });
      return limiter.counts.size === 1;
    }

    /** How often an isolate tries to write before it gives up, and when, in ms. */
    async function attempts(): Promise<number[]> {
      const times: number[] = [];
      expect(
        await counts(() => {
          times.push(performance.now());
          return refused();
        }),
      ).toBe(false);
      return times;
    }

    it('waits more than a second between two writes', async () => {
      const times = await attempts();
      expect(times.length).toBeGreaterThan(1);
      for (const [i, time] of times.slice(1).entries())
        expect(time - (times[i] ?? 0)).toBeGreaterThanOrEqual(1000);
    });

    it('uses the secret that its last attempt stores', async () => {
      const last = (await attempts()).length;
      let attempt = 0;
      expect(
        await counts((key, value) => (++attempt < last ? refused() : env.CONTENT.put(key, value))),
      ).toBe(true);
      expect(await secretNames()).toEqual(['rate-limit/2026-06-01']);
    });

    it('uses the secret of another isolate that is first at its last attempt', async () => {
      const last = (await attempts()).length;
      let attempt = 0;
      expect(
        await counts(async (key, value) => {
          if (++attempt < last) return refused();
          await env.CONTENT.put(key, value);
          return null;
        }),
      ).toBe(true);
    });

    it('waits for the secret that another isolate is storing', async () => {
      let other: Promise<unknown> | undefined;
      expect(
        await counts((key) => {
          other ??= scheduler
            .wait(800)
            .then(() => env.CONTENT.put(key, crypto.getRandomValues(new Uint8Array(32))));
          return refused();
        }),
      ).toBe(true);
      await other;
    });
  });

  it('tries again after a failure, which is not kept', async () => {
    let down = true;
    const limiter = new ClockedLimiter();
    const bindings = {
      ...coldEnv({
        get: ((key: string) =>
          down ? storageDown() : env.CONTENT.get(key)) as unknown as R2Bucket['get'],
      }),
      SEARCH_LIMITER: limiter,
    };
    await get(`/search/suggest?q=${word()}`, { bindings });
    expect(limiter.counts.size).toBe(0);
    down = false;
    await get(`/search/suggest?q=${word()}`, { bindings });
    expect(limiter.counts.size).toBe(1);
  });

  it('answers searches and suggestions when R2 fails and the binding works', async () => {
    const limiter = new ClockedLimiter();
    const bindings = { ...coldEnv(BROKEN_BUCKET), SEARCH_LIMITER: limiter };
    for (const path of ['/search', '/search/suggest'])
      expect((await get(`${path}?q=${word()}`, { client: CLIENT, bindings })).status).toBe(200);
    expect(limiter.counts.size).toBe(0);
    expect(logged.join('\n')).toContain('the search rate limit failed');
  });

  it('goes on searching without the binding, or when the limiter fails', async () => {
    const without = { ...env };
    delete without.SEARCH_LIMITER;
    expect((await get(`/search?q=${word()}`, { bindings: without })).status).toBe(200);
    const failing = { limit: () => Promise.reject(new Error('limiter is down')) };
    const bindings = { ...coldEnv(), SEARCH_LIMITER: failing };
    expect((await get(`/search?q=${word()}`, { client: CLIENT, bindings })).status).toBe(200);
    expect(logged.join('\n')).toMatch(/the search rate limit failed.*limiter is down/);
  });

  it('counts with the real binding in workerd', async () => {
    // The binding uses the clock of the machine. A minute that ends during the test starts a
    // new count, so allow for two of them.
    const options = { client: CLIENT, bindings: coldEnv() };
    const statuses: number[] = [];
    while (statuses.length <= 2 * requests && !statuses.includes(429))
      statuses.push((await get(`/search/suggest?q=${word()}`, options)).status);
    expect(statuses.length).toBeGreaterThan(requests);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe('the sign-in limit', () => {
  const { requests } = RATE_LIMITS.signInPerClient;
  let sent: MailMessage[] = [];
  const handler = createApp(testConfig, {
    mailer: () => ({ send: async (m) => void sent.push(m) }),
  });
  beforeEach(() => {
    sent = [];
  });

  const ask = (email: string, options: RequestOptions = {}) =>
    postForm(
      '/login',
      { email, next: '/edit/elm-park' },
      { client: CLIENT, handler, bindings: coldEnv(), ...options },
    );

  it('refuses one client that asks for many addresses, and works again in the next hour', async () => {
    for (let i = 0; i < requests; i++)
      expect((await ask(`a${i}@anytown.example`)).status).toBe(200);
    const refused = await ask('one-more@anytown.example');
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe(String(40 * 60));
    expect(refused.headers.get('cache-control')).toBe('no-store');
    const html = await refused.text();
    expect(html).toContain('Try again in 40 minutes.');
    expect(html).toContain('value="one-more@anytown.example"');
    expect(html).toContain('name="next" value="/edit/elm-park"');
    expect(sent).toHaveLength(requests);

    expect((await ask('b@anytown.example', { client: OTHER_CLIENT })).status).toBe(200);
    vi.setSystemTime(new Date('2026-06-01T13:00:00.000Z'));
    expect((await ask('one-more@anytown.example')).status).toBe(200);
  });

  it('sends no more emails than the limit to requests at the same moment', async () => {
    await Promise.all(Array.from({ length: requests + 8 }, (_, i) => ask(`p${i}@anytown.example`)));
    expect(sent).toHaveLength(requests);
  });

  it('keeps the limit per address for requests at the same moment from many clients', async () => {
    const limit = RATE_LIMITS.signInPerEmail.requests;
    await Promise.all(
      Array.from({ length: limit + 8 }, (_, i) =>
        ask('dot@anytown.example', { client: `203.0.113.${i + 1}` }),
      ),
    );
    expect(sent).toHaveLength(limit);
    vi.setSystemTime(NOW.getTime() + 10 * 60_000);
    const refused = await ask('dot@anytown.example', { client: OTHER_CLIENT });
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe(String(5 * 60));
    expect(await refused.text()).toContain(
      'sent to this address in the last 15 minutes. Try again in 5 minutes.',
    );
  });

  it('never refuses an address whose links have all expired', async () => {
    const limit = RATE_LIMITS.signInPerEmail.requests;
    for (let i = 0; i < limit; i++)
      await ask('dot@anytown.example', { client: `203.0.113.${i + 100}` });
    const link = /https?:\S+/.exec(sent[0]?.text ?? '')?.[0] ?? '';
    const open = () => call(new Request(link), coldEnv(), handler);

    vi.setSystemTime(NOW.getTime() + SIGN_IN_TOKEN_TTL_MS - 1000);
    expect((await ask('dot@anytown.example', { client: OTHER_CLIENT })).status).toBe(429);
    expect((await open()).status).toBe(200);

    vi.setSystemTime(NOW.getTime() + SIGN_IN_TOKEN_TTL_MS);
    expect((await open()).status).toBe(400);
    expect((await ask('dot@anytown.example', { client: OTHER_CLIENT })).status).toBe(200);
  });

  it('says to try again soon when the oldest link of a full address ages out meanwhile', async () => {
    for (let i = 0; i < RATE_LIMITS.signInPerEmail.requests; i++)
      await ask('dot@anytown.example', { client: `203.0.113.${i + 100}` });
    const DB = {
      prepare: (sql: string) =>
        env.DB.prepare(sql.includes('MIN(') ? 'SELECT NULL AS oldest WHERE ?1 <> ?2' : sql),
      batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements),
    } as unknown as D1Database;
    const refused = await ask('dot@anytown.example', { bindings: { ...coldEnv(), DB } });
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('60');
    expect(await refused.text()).toContain('Try again in 1 minute.');
  });

  it('also counts requests for an address that is at its own limit', async () => {
    const limit = RATE_LIMITS.signInPerEmail.requests;
    for (let i = 0; i < limit; i++)
      await ask('dot@anytown.example', { client: `203.0.113.${i + 100}` });
    for (let i = 0; i < requests; i++)
      expect(await (await ask('dot@anytown.example')).text()).toContain('to this address');
    expect(await (await ask('dot@anytown.example')).text()).toContain('from your network');
  });

  it('does not count a mistyped address', async () => {
    for (let i = 0; i <= requests; i++) expect((await ask('not an address')).status).toBe(400);
    expect(await rows()).toEqual([]);
  });

  it.each([
    ['R2 fails', () => coldEnv(BROKEN_BUCKET)],
    ['D1 cannot count', () => ({ ...coldEnv(), DB: failingDatabase(/rate_limits/) })],
    ['D1 cannot store the link', () => ({ ...coldEnv(), DB: failingDatabase(/email_tokens/) })],
  ])('sends nothing when %s, and keeps the form', async (_, bindings) => {
    const response = await ask('dot@anytown.example', { bindings: bindings() });
    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toContain('text/html');
    const html = await response.text();
    expect(html).toContain('value="dot@anytown.example"');
    expect(html).toContain('name="next" value="/edit/elm-park"');
    expect(sent).toHaveLength(0);
  });

  it('does not count emails that stay in the development mailbox, and only those', async () => {
    const local = { client: CLIENT, origin: 'http://localhost:8787' };
    const bindings = { ...coldEnv(), LOCAL_DEV: 'true' };
    const plain = createApp(testConfig);
    for (let i = 0; i <= requests; i++) {
      const response = await ask(`d${i}@anytown.example`, { ...local, bindings, handler: plain });
      expect(response.status).toBe(200);
    }
    for (let i = 0; i <= RATE_LIMITS.signInPerEmail.requests; i++) {
      const response = await ask('dot@anytown.example', { ...local, bindings, handler: plain });
      expect(response.status).toBe(200);
    }
    // LOCAL_DEV does not turn the limits off for a site that sends real email.
    for (let i = 0; i < requests; i++) await ask(`e${i}@anytown.example`, { ...local, bindings });
    expect((await ask('f@anytown.example', { ...local, bindings })).status).toBe(429);
    expect(sent).toHaveLength(requests);
    sent = [];
    const other = { ...local, bindings, client: OTHER_CLIENT };
    for (let i = 0; i < RATE_LIMITS.signInPerEmail.requests; i++)
      expect((await ask('ron@anytown.example', other)).status).toBe(200);
    const full = await ask('ron@anytown.example', other);
    expect(full.status).toBe(429);
    expect(await full.text()).toContain('to this address');
    expect(sent).toHaveLength(RATE_LIMITS.signInPerEmail.requests);
  });
});

describe('the edit limit', () => {
  const form = (body: string, overrides: Record<string, string> = {}) => ({
    title: 'Elm Park',
    type: 'place',
    body,
    edit_summary: 'My summary',
    action: 'publish',
    ...overrides,
  });

  /** Fills all but `left` of the account's slots for this hour. */
  async function useUp(visitor: Visitor, requests: number, left = 0): Promise<void> {
    await env.DB.prepare('INSERT INTO rate_limits (key, expires_at, count) VALUES (?, ?, ?)')
      .bind(`edit:${visitor.id}`, '2026-06-01T13:00:00.000Z', requests - left)
      .run();
  }

  it('lets a new account submit its edits for review, then keeps its text', async () => {
    const visitor = await signedIn('new');
    const { requests } = RATE_LIMITS.editNew;
    for (let i = 0; i < requests; i++)
      expect((await postForm(`/edit/page-${i}`, form(`Text ${i}`), { visitor })).status).toBe(200);
    const refused = await postForm('/edit/elm-park', form('A long text about the park.'), {
      visitor,
    });
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe(String(40 * 60));
    const html = await refused.text();
    expect(html).toContain('You’ve reached your limit of 10 edits an hour');
    expect(html).toContain('A long text about the park.');
    expect(html).toContain('value="My summary"');
    expect(html).toContain('value="Elm Park"');
    expect(
      await new D1PageRepository(env.DB).countPendingRevisions({ withoutProtected: false }),
    ).toBe(requests);

    vi.setSystemTime(new Date('2026-06-01T13:00:00.000Z'));
    const again = await postForm('/edit/elm-park', form('A long text about the park.'), {
      visitor,
    });
    expect(again.status).toBe(200);
    expect(
      await new D1PageRepository(env.DB).countPendingRevisions({ withoutProtected: false }),
    ).toBe(requests + 1);
  });

  it('gives a trusted account more edits, each account its own', async () => {
    const { requests } = RATE_LIMITS.editTrusted;
    const visitor = await signedIn('trusted');
    await useUp(visitor, requests, 1);
    expect((await postForm('/edit/elm-park', form('One.'), { visitor })).status).toBe(303);
    expect((await postForm('/edit/oak-park', form('Two.'), { visitor })).status).toBe(429);
    const other = await signedIn('trusted', { id: 'u-other' });
    expect((await postForm('/edit/oak-park', form('Two.'), { visitor: other })).status).toBe(303);
  });

  it('does not count previews or refused edits, and shows a preview above the limit', async () => {
    const visitor = await signedIn('new');
    const { requests } = RATE_LIMITS.editNew;
    await postForm('/edit/elm-park', form('Text', { action: 'preview' }), { visitor });
    await postForm('/edit/elm-park', form('Text', { title: '' }), { visitor });
    expect(await rows()).toEqual([]);
    const conflict = form('Text', { base_revision_id: 'gone' });
    expect((await postForm('/edit/elm-park', conflict, { visitor })).status).toBe(409);
    expect((await rows()).map((r) => r.count)).toEqual([0]);

    await env.DB.prepare('DELETE FROM rate_limits').run();
    await useUp(visitor, requests);
    const preview = await postForm('/edit/elm-park', form('Text', { action: 'preview' }), {
      visitor,
    });
    expect(preview.status).toBe(200);
  });

  it('counts an edit that is stored but whose pages have to wait', async () => {
    const visitor = await signedIn('trusted');
    const { requests } = RATE_LIMITS.editTrusted;
    await useUp(visitor, requests, 1);
    vi.spyOn(R2HtmlStore.prototype, 'put').mockRejectedValue(new Error('storage down'));
    const stored = await postForm('/edit/elm-park', form('One.'), { visitor });
    expect(stored.status).toBe(200);
    expect(await stored.text()).toContain('Some pages still show the old version.');
    expect(await new D1PageRepository(env.DB).getPage('elm-park')).not.toBeNull();
    expect((await rows()).map((r) => r.count)).toEqual([requests]);
    expect((await postForm('/edit/oak-park', form('Two.'), { visitor })).status).toBe(429);
  });

  it('does not count an edit that a busy site refuses, and keeps its text', async () => {
    const visitor = await signedIn('trusted');
    const { requests } = RATE_LIMITS.editTrusted;
    await useUp(visitor, requests, 1);
    // Another change goes live each time before this one is stored.
    const siteVersion = D1PageRepository.prototype.siteVersion;
    const busy = vi
      .spyOn(D1PageRepository.prototype, 'siteVersion')
      .mockImplementation(async function (this: D1PageRepository) {
        return (await siteVersion.call(this)) - 1;
      });
    const send = () => postForm('/edit/elm-park', form('A long text about the park.'), { visitor });
    const refused = await send();
    expect(refused.status).toBe(422);
    const html = await refused.text();
    expect(html).toContain('The site is very busy right now.');
    expect(html).toContain('\nA long text about the park.</textarea>');
    expect(html).toContain('value="My summary"');
    expect(await new D1PageRepository(env.DB).getPage('elm-park')).toBeNull();
    expect((await rows()).map((r) => r.count)).toEqual([requests - 1]);
    // The last slot is still free.
    busy.mockRestore();
    expect((await send()).status).toBe(303);
  });

  it('never stores more than the limit when edits arrive at the same moment', async () => {
    const visitor = await signedIn('new');
    await useUp(visitor, RATE_LIMITS.editNew.requests, 2);
    const statuses = await Promise.all(
      Array.from({ length: 8 }, async (_, i) => {
        return (await postForm(`/edit/page-${i}`, form(`Text ${i}`), { visitor })).status;
      }),
    );
    expect(statuses.filter((s) => s === 200)).toHaveLength(2);
    expect(statuses.filter((s) => s === 429)).toHaveLength(6);
  });

  it('counts a restore, and says when to try again', async () => {
    const deps = makeDeps();
    const fields = { title: 'Elm Park', type: 'place' };
    const first = await submitRevision(deps, revision('elm-park', source(fields, 'One.')));
    await submitRevision(deps, revision('elm-park', source(fields, 'Two.')));
    if (!first.ok) throw new Error('not stored');
    const visitor = await signedIn('trusted');
    await useUp(visitor, RATE_LIMITS.editTrusted.requests);
    const path = `/edit/elm-park/revisions/${first.revisionId}/restore`;
    const response = await postForm(path, {}, { visitor });
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe(String(40 * 60));
    expect(await response.text()).toContain('Try again in 40 minutes.');
  });

  it('answers the JSON API with 429 in JSON', async () => {
    const visitor = await signedIn('trusted');
    await useUp(visitor, RATE_LIMITS.editTrusted.requests, 1);
    const post = (slug: string) =>
      call(
        new Request(`https://anytown.example/api/pages/${slug}/revisions`, {
          method: 'POST',
          headers: {
            cookie: visitor.cookie,
            origin: 'https://anytown.example',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            source: source({ title: 'Elm Park', type: 'place' }, 'Text'),
            baseRevisionId: null,
          }),
        }),
      );
    expect((await post('elm-park')).status).toBe(200);
    const refused = await post('oak-park');
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe(String(40 * 60));
    expect(refused.headers.get('cache-control')).toBe('no-store');
    expect(await refused.json()).toMatchObject({
      error: 'rate_limited',
      message: expect.stringContaining('Try again in 40 minutes.'),
    });
  });

  it('reads nothing for the publish of an edit that it refuses', async () => {
    const visitor = await signedIn('trusted');
    await useUp(visitor, RATE_LIMITS.editTrusted.requests, 1);
    // The statement that counts the published edits of the author.
    const bindings = { ...env, DB: failingDatabase(/edits_before_new/) };
    const send = () => postForm('/edit/elm-park', form('One.'), { visitor, bindings });
    // Below the limit, the publish needs that statement. Without this check, the test would
    // also pass if the statement had another text.
    expect((await send()).status).toBe(500);
    await env.DB.prepare('UPDATE rate_limits SET count = ?')
      .bind(RATE_LIMITS.editTrusted.requests)
      .run();
    expect((await send()).status).toBe(429);
  });

  it('uses the limit of the new role at once, also in an open session', async () => {
    const visitor = await signedIn('trusted');
    await useUp(visitor, RATE_LIMITS.editNew.requests);
    const setLevel = (level: string) =>
      env.DB.prepare('UPDATE users SET trust_level = ? WHERE id = ?').bind(level, visitor.id).run();
    const send = () => postForm('/edit/elm-park', form('One.'), { visitor });
    await setLevel('new');
    expect((await send()).status).toBe(429);
    await setLevel('trusted');
    expect((await send()).status).toBe(303);
  });

  it('stores the edit when the limiter fails', async () => {
    const visitor = await signedIn('trusted');
    await env.DB.exec('DROP TABLE rate_limits');
    expect((await postForm('/edit/elm-park', form('One.'), { visitor })).status).toBe(303);
    expect(logged.join('\n')).toContain('the edit rate limit failed');
  });

  it('does not limit imports, which call submitRevision', async () => {
    const deps = makeDeps();
    const count = RATE_LIMITS.editTrusted.requests + 1;
    for (let i = 0; i < count; i++) {
      const page = source({ title: `Page ${i}`, type: 'topic' }, 'Text');
      const result = await submitRevision(deps, revision(`page-${i}`, page), { render: false });
      expect(result.ok).toBe(true);
    }
    expect(await rows()).toEqual([]);
  });
});

describe('privacy', () => {
  it('leaves no address in the database, in R2 or in the log', async () => {
    const handler = createApp(testConfig, {
      mailer: () => ({ send: () => Promise.reject(new Error('provider is down')) }),
    });
    const visitor = await signedIn('new');
    const addresses = [CLIENT, '2001:db8:1:2::77'];
    const failing = { limit: () => Promise.reject(new Error('limiter is down')) };
    const bindings = coldEnv();
    for (const client of addresses) {
      const options = { client, handler, bindings };
      for (let i = 0; i <= RATE_LIMITS.signInPerClient.requests; i++)
        await postForm('/login', { email: `x${i}@anytown.example` }, options);
      await get('/search?q=privacyword', options);
      await get('/search?q=otherprivacyword', {
        ...options,
        bindings: { ...bindings, SEARCH_LIMITER: failing },
      });
      await postForm(
        '/edit/elm-park',
        { title: 'Elm Park', type: 'place', body: 'Text', action: 'publish' },
        { ...options, visitor },
      );
    }
    expect(await secretNames()).toEqual(['rate-limit/2026-06-01']);
    const stored: string[] = [];
    const { results: tables } = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%search%' AND name NOT LIKE '%suggest%' AND name NOT LIKE '\\_cf%' ESCAPE '\\'",
    ).all<{ name: string }>();
    expect(tables.map((t) => t.name)).toContain('rate_limits');
    for (const { name } of tables)
      stored.push(JSON.stringify((await env.DB.prepare(`SELECT * FROM "${name}"`).all()).results));
    for (const { key } of (await env.CONTENT.list()).objects)
      stored.push(key, (await (await env.CONTENT.get(key))?.text()) ?? '');
    expect((await rows()).filter((r) => r.key.startsWith('sign-in:'))).toHaveLength(2);
    expect(logged.join('\n')).toContain('sending a sign-in email failed');

    const everything = [...stored, ...logged].join('\n');
    for (const text of [CLIENT, '2001:db8:1:2', await sha256Hex(CLIENT)])
      expect(everything).not.toContain(text);
  });
});
