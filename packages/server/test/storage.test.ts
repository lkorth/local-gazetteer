import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { D1PageRepository, D1UserRepository, R2HtmlStore, submitRevision } from '../src/index.js';
import { makeDeps, revision, source } from './helpers.js';

describe('D1 schema', () => {
  it('refuses to delete revisions', async () => {
    await submitRevision(
      makeDeps(),
      revision('elm-park', source({ title: 'Elm Park', type: 'place' })),
    );
    await expect(env.DB.prepare('DELETE FROM revisions').run()).rejects.toThrow(/append-only/);
  });

  it('refuses to change a revision source but allows a status change', async () => {
    await submitRevision(
      makeDeps(),
      revision('elm-park', source({ title: 'Elm Park', type: 'place' })),
    );
    await expect(env.DB.prepare("UPDATE revisions SET source = 'x'").run()).rejects.toThrow(
      /immutable/,
    );
    await env.DB.prepare("UPDATE revisions SET status = 'reverted'").run();
  });

  it('treats email addresses that differ only in case as the same account', async () => {
    const insert = (id: string, email: string) =>
      env.DB.prepare(
        "INSERT INTO users (id, display_name, email, created_at) VALUES (?, 'A', ?, '2026-01-01')",
      )
        .bind(id, email)
        .run();
    await insert('u1', 'alice@example.com');
    await expect(insert('u2', 'Alice@Example.com')).rejects.toThrow(/UNIQUE/);
  });
});

describe('R2HtmlStore', () => {
  const page = (html: string, version: number) => ({
    html,
    etag: `etag of ${html}`,
    cacheTags: ['html', 'path:/x'],
    version,
  });
  const KEY = 'html/x.html';
  /** A store that never really waits, with the waits it asked for. */
  const storeWith = (bucket: R2Bucket = env.CONTENT) => {
    const waits: number[] = [];
    return { store: new R2HtmlStore(bucket, async (ms) => void waits.push(ms)), waits };
  };
  /** The bucket, with something that happens once between the check and the write. */
  const bucketWith = (between: () => Promise<unknown>) => {
    let done = false;
    return {
      head: (key: string) => env.CONTENT.head(key),
      put: async (key: string, body: string, options: R2PutOptions) => {
        if (!done) {
          done = true;
          await between();
        }
        return env.CONTENT.put(key, body, options);
      },
    } as unknown as R2Bucket;
  };

  it('lists keys under a prefix across pages of results', async () => {
    const { store } = storeWith();
    // More keys than one R2 list call returns, to cover the cursor.
    const keys = Array.from({ length: 1005 }, (_, i) => `html/p${String(i).padStart(4, '0')}.html`);
    const options = { customMetadata: { version: '3' } };
    await Promise.all(keys.map((key) => env.CONTENT.put(key, 'x', options)));
    await store.put('other/x.html', page('x', 3));
    await store.remove('html/p0000.html', 4);

    const listed = await store.list('html/');
    expect(listed).toHaveLength(1005);
    expect(listed.slice(0, 2)).toEqual([
      { key: 'html/p0000.html', version: 4, removed: true },
      { key: 'html/p0001.html', version: 3, removed: false },
    ]);
  });

  it('gives back exactly what was stored', async () => {
    const { store } = storeWith();
    const redirect = { ...page('', 2), redirect: '/types/park' };
    const html = { ...page('line\n', 2), contentType: 'application/geo+json' };
    await store.put(KEY, html);
    expect(await store.get(KEY)).toEqual(html);
    await store.put(KEY, redirect);
    expect(await store.get(KEY)).toEqual({ ...redirect, contentType: 'text/html; charset=utf-8' });
  });

  it('keeps a stored page that is newer, and replaces one that is older or as old', async () => {
    const { store } = storeWith();
    expect(await store.put(KEY, page('five', 5))).toBe(5);
    expect(await store.put(KEY, page('four', 4))).toBe(5);
    expect(await store.remove(KEY, 4)).toBe(5);
    expect((await store.get(KEY))?.html).toBe('five');
    expect(await store.put(KEY, page('also five', 5))).toBe(5);
    expect((await store.get(KEY))?.html).toBe('also five');
    // Versions are numbers, not text.
    expect(await store.put(KEY, page('ten', 10))).toBe(10);
    expect((await store.get(KEY))?.html).toBe('ten');
  });

  it('does not bring back a removed page from older data, only from newer', async () => {
    const { store } = storeWith();
    // Also if there was no page: a slow render can still be on its way.
    await store.remove(KEY, 5);
    await store.put(KEY, page('four', 4));
    expect(await store.get(KEY)).toBeNull();
    await store.put(KEY, page('six', 6));
    expect((await store.get(KEY))?.html).toBe('six');
  });

  it('replaces a page from before versions existed, which counts as the oldest', async () => {
    const { store } = storeWith();
    await env.CONTENT.put(KEY, 'old', { customMetadata: { etag: 'e', cacheTags: 'html' } });
    expect(await store.get(KEY)).toMatchObject({ html: 'old', etag: 'e', version: 0 });
    await store.put(KEY, page('new', 1));
    expect((await store.get(KEY))?.html).toBe('new');
  });

  it('checks again if another write came between, and then keeps the newer page', async () => {
    const newer = bucketWith(() => storeWith().store.put(KEY, page('six', 6)));
    // Once with no page, and once with one.
    expect(await storeWith(newer).store.put(KEY, page('five', 5))).toBe(6);
    const removed = bucketWith(() => storeWith().store.remove(KEY, 8));
    expect(await storeWith(removed).store.put(KEY, page('seven', 7))).toBe(8);
    expect(await storeWith().store.get(KEY)).toBeNull();

    const older = bucketWith(() => storeWith().store.put(KEY, page('nine', 9)));
    const { store, waits } = storeWith(older);
    expect(await store.put(KEY, page('ten', 10))).toBe(10);
    expect((await storeWith().store.get(KEY))?.html).toBe('ten');
    // Only R2 itself needs a wait. The other write can already hold everything.
    expect(waits).toEqual([]);
  });

  it('notices a newer page with the same text as the one that it read', async () => {
    await storeWith().store.put(KEY, page('same', 5));
    // An edit and its restore: the text of the page is the same again.
    const bucket = bucketWith(() => storeWith().store.put(KEY, page('same', 7)));
    expect(await storeWith(bucket).store.put(KEY, page('between', 6))).toBe(7);
    expect((await storeWith().store.get(KEY))?.html).toBe('same');
  });

  it('relies on R2, which lets one of many conditional writes at once win', async () => {
    const race = async (onlyIf: R2PutOptions['onlyIf']) => {
      const writes = Array.from({ length: 20 }, (_, i) =>
        env.CONTENT.put(KEY, `${i} ${JSON.stringify(onlyIf)}`, { onlyIf }),
      );
      return (await Promise.all(writes)).filter((written) => written !== null);
    };
    const created = await race(new Headers({ 'if-none-match': '*' }));
    expect(created).toHaveLength(1);
    expect(await race({ etagMatches: created[0]?.etag ?? '' })).toHaveLength(1);
  });

  it('ends with the newest of many writes at once', async () => {
    // Every write reads the empty bucket first, so all but one find that another came between.
    const versions = [3, 9, 1, 7, 5];
    let reads = 0;
    let allRead = () => {};
    const everyoneRead = new Promise<void>((resolve) => (allRead = resolve));
    const bucket = {
      get: (key: string) => env.CONTENT.get(key),
      head: async (key: string) => {
        const stored = await env.CONTENT.head(key);
        if (++reads === versions.length) allRead();
        await everyoneRead;
        return stored;
      },
      put: (...args: Parameters<R2Bucket['put']>) => env.CONTENT.put(...args),
    } as unknown as R2Bucket;
    const { store } = storeWith(bucket);
    await Promise.all(versions.map((v) => store.put(KEY, page(`v${v}`, v))));
    expect(reads).toBeGreaterThan(versions.length);
    expect(await store.get(KEY)).toMatchObject({ version: 9, html: 'v9' });
  });

  it('tries again when R2 refuses a write, and gives up after a few times', async () => {
    let failures = 1;
    const flaky = {
      head: (key: string) => env.CONTENT.head(key),
      put: async (...args: Parameters<R2Bucket['put']>) => {
        if (failures-- > 0) throw new Error('put: Too many requests (10058)');
        return env.CONTENT.put(...args);
      },
    } as unknown as R2Bucket;
    const { store, waits } = storeWith(flaky);
    expect(await store.put(KEY, page('x', 2))).toBe(2);
    // R2 takes one write per second to a key.
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThan(1000);
    failures = 100;
    await expect(store.put(KEY, page('y', 3))).rejects.toThrow('Too many requests');
    expect(waits).toHaveLength(3);
  });

  it('does not make a request wait for every page while R2 is down', async () => {
    let down = true;
    const calls: string[] = [];
    const bucket = {
      head: async (key: string) => {
        calls.push(key);
        if (down) throw new Error('R2 is down');
        return env.CONTENT.head(key);
      },
      put: (...args: Parameters<R2Bucket['put']>) => env.CONTENT.put(...args),
    } as unknown as R2Bucket;
    const { store, waits } = storeWith(bucket);
    // As many pages as one request renders, one after the other.
    for (let i = 0; i < 100; i++)
      await expect(store.put(`html/p${i}.html`, page('x', 2))).rejects.toThrow();
    expect(new Set(calls).size).toBe(6);
    // A request writes six pages at a time, so it waits for one of these at most.
    expect(waits.slice(0, 2).reduce((a, b) => a + b)).toBeLessThan(5000);
    expect(waits).toHaveLength(12);
    down = false;
    expect(await storeWith(bucket).store.put(KEY, page('x', 2))).toBe(2);
  });

  it('gives up if other writes keep coming between', async () => {
    const busy = {
      head: (key: string) => env.CONTENT.head(key),
      put: async () => null,
    } as unknown as R2Bucket;
    await expect(storeWith(busy).store.put(KEY, page('x', 2))).rejects.toThrow('kept coming');
  });

  it('says if a copy is still the stored page', async () => {
    const { store } = storeWith();
    await store.put(KEY, page('x', 2));
    const copy = await store.get(KEY);
    if (!copy) throw new Error('not stored');
    expect(await store.isCurrent(KEY, copy)).toBe(true);
    await store.put(KEY, page('y', 2));
    expect(await store.isCurrent(KEY, copy)).toBe(false);
    await store.remove(KEY, 3);
    expect(await store.isCurrent(KEY, copy)).toBe(false);
    expect(await store.isCurrent('html/none.html', copy)).toBe(false);
  });
});

describe('D1PageRepository', () => {
  it('filters listings by area, place type and tag', async () => {
    const deps = makeDeps();
    await submitRevision(
      deps,
      revision(
        'a',
        source({
          title: 'A',
          type: 'place',
          place_type: 'park',
          area: 'old-town',
          tags: '[dogs]',
        }),
      ),
    );
    await submitRevision(
      deps,
      revision(
        'b',
        source({ title: 'B', type: 'place', place_type: 'restaurant', area: 'old-town' }),
      ),
    );
    const repo = new D1PageRepository(env.DB);
    expect((await repo.listPages({ area: 'old-town' })).map((p) => p.slug)).toEqual(['a', 'b']);
    expect((await repo.listPages({ placeType: 'park' })).map((p) => p.slug)).toEqual(['a']);
    expect((await repo.listPages({ tag: 'dogs' })).map((p) => p.slug)).toEqual(['a']);
    expect((await repo.getPage('a'))?.tags).toEqual(['dogs']);
  });

  it('checks existence for more slugs than one statement can bind', async () => {
    await submitRevision(makeDeps(), revision('a', source({ title: 'A', type: 'topic' })));
    const slugs = [...Array.from({ length: 200 }, (_, i) => `x${i}`), 'a'];
    expect(await new D1PageRepository(env.DB).existingSlugs(slugs)).toEqual(new Set(['a']));
  });

  it('shows author names in recent changes', async () => {
    await new D1UserRepository(env.DB).upsert({
      id: 'u1',
      displayName: 'Sam',
      trustLevel: 'trusted',
      createdAt: '2026-01-01T00:00:00Z',
    });
    const author = {
      id: 'u1',
      trustLevel: 'trusted',
      publishedEditCount: 0,
      status: 'active',
    } as const;
    await submitRevision(
      makeDeps(),
      revision('a', source({ title: 'A', type: 'topic' }), { author }),
    );
    expect(await new D1PageRepository(env.DB).recentChanges(5)).toMatchObject([
      { slug: 'a', authorName: 'Sam' },
    ]);
  });
});
