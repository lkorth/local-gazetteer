import { describe, expect, it } from 'vitest';
import {
  CloudflareApiPurger,
  CompositePurger,
  LocalCachePurger,
  createPurger,
} from '../src/index.js';
import { RecordingPurger } from '@local-gazetteer/core/testing';

describe('CloudflareApiPurger', () => {
  it('posts tags to the zone purge endpoint in batches of 30', async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return new Response('{"success":true}');
    }) as unknown as typeof fetch;
    const tags = Array.from({ length: 31 }, (_, i) => `path:/p${i}`);
    await new CloudflareApiPurger('zone123', 'token456', fakeFetch).purgeTags(tags);

    expect(requests).toHaveLength(2);
    expect(requests[0]?.url).toBe('https://api.cloudflare.com/client/v4/zones/zone123/purge_cache');
    expect(requests[0]?.init.headers).toMatchObject({ authorization: 'Bearer token456' });
    expect(JSON.parse(String(requests[0]?.init.body)).tags).toHaveLength(30);
    expect(JSON.parse(String(requests[1]?.init.body))).toEqual({ tags: ['path:/p30'] });
  });

  it('sends only the tag on every page when it is among the tags', async () => {
    const bodies: unknown[] = [];
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response('{"success":true}');
    }) as unknown as typeof fetch;
    await new CloudflareApiPurger('z', 't', fakeFetch).purgeTags(['html', 'path:/a', 'path:/b']);
    expect(bodies).toEqual([{ tags: ['html'] }]);
  });

  it('throws with the API message when the body reports failure', async () => {
    const fakeFetch = (async () =>
      Response.json({
        success: false,
        errors: [{ message: 'plan limit' }],
      })) as unknown as typeof fetch;
    await expect(new CloudflareApiPurger('z', 't', fakeFetch).purgeTags(['html'])).rejects.toThrow(
      'plan limit',
    );
  });

  it('throws when the API refuses', async () => {
    const fakeFetch = (async () => new Response('no', { status: 403 })) as unknown as typeof fetch;
    await expect(new CloudflareApiPurger('z', 't', fakeFetch).purgeTags(['html'])).rejects.toThrow(
      'HTTP 403',
    );
  });
});

describe('LocalCachePurger', () => {
  it('deletes the cached URL for each path tag and ignores other tags', async () => {
    const cache = await caches.open('purge-test');
    await cache.put(
      'https://anytown.example/a',
      new Response('a', { headers: { 'cache-control': 'max-age=60' } }),
    );
    await new LocalCachePurger(cache, 'https://anytown.example').purgeTags(['html', 'path:/a']);
    expect(await cache.match('https://anytown.example/a')).toBeUndefined();
  });
});

describe('createPurger', () => {
  it('adds the API purger only when the zone and token are configured', async () => {
    const env = { CF_ZONE_ID: 'z', CF_PURGE_TOKEN: 't' } as never;
    expect(createPurger({} as never, 'https://x.example', null)).toEqual(new CompositePurger([]));
    const purger = createPurger(env, 'https://x.example', caches.default);
    expect(purger).toEqual(
      new CompositePurger([
        new LocalCachePurger(caches.default, 'https://x.example'),
        new CloudflareApiPurger('z', 't'),
      ]),
    );
  });

  it('runs every purger', async () => {
    const a = new RecordingPurger();
    const b = new RecordingPurger();
    await new CompositePurger([a, b]).purgeTags(['x']);
    expect([a.calls, b.calls]).toEqual([[['x']], [['x']]]);
  });

  const failing = (message: string) => ({
    purgeTags: async () => Promise.reject(new Error(message)),
  });

  it('still runs the other purgers when one fails, then throws its error', async () => {
    const b = new RecordingPurger();
    await expect(new CompositePurger([failing('local'), b]).purgeTags(['x'])).rejects.toThrow(
      'local',
    );
    expect(b.calls).toEqual([['x']]);
  });

  it('reports every failure when several purgers fail', async () => {
    await expect(
      new CompositePurger([failing('a'), failing('b')]).purgeTags(['x']),
    ).rejects.toBeInstanceOf(AggregateError);
  });
});
