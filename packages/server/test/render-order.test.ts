import { createExecutionContext, createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import type { RenderTarget } from '@local-gazetteer/core';
import { routesFor } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublishDeps } from '../src/index.js';
import {
  D1RenderQueue,
  D1VocabularyRepository,
  LocalCachePurger,
  R2HtmlStore,
  rebuildAll,
  renderQueued,
  saveEntry,
  submitRevision,
} from '../src/index.js';
import { RENDERS_PER_REQUEST } from '../src/publish.js';
import { FIRST_RETRY_MS } from '../src/render-queue.js';
import { cacheKeyFor, serveStatic } from '../src/serve.js';
import {
  ORIGIN,
  admin,
  enqueue,
  makeDeps,
  pauseAfter,
  pauseBefore,
  queueRows,
  revision,
  source,
  waitingKeys,
} from './helpers.js';
import { call, postForm, signedIn } from './http.js';
import worker from './worker.js';

// Renders of different publishes that overlap (decision 0016). Each test stops one render
// after it read its data, lets another one finish, and then lets the first one go on.

const place = (title: string, extra: Record<string, string> = {}, body = 'Text.') =>
  source({ title, type: 'place', ...extra }, body);

const html = async (path: string) =>
  (await new R2HtmlStore(env.CONTENT).get(`html${path}.html`))?.html;

afterEach(() => vi.restoreAllMocks());

/** Dependencies of one request. Each has its own ids, as two Workers have. */
const request = (overrides: Partial<PublishDeps> = {}) =>
  makeDeps({ newId: () => crypto.randomUUID(), ...overrides });

describe('two publishes at once', () => {
  it('leave the home page and recent changes with both edits', async () => {
    const slow = request();
    const point = pauseAfter(slow.repo, 'recentChanges');
    const first = submitRevision(slow, revision('elm-park', place('Elm Park')));
    await point.reachedBy(first);
    await submitRevision(request(), revision('diner', place('Diner')));
    expect(await html('/index')).toContain('Diner');
    point.resume();
    expect((await first).ok).toBe(true);

    expect(await html('/index')).toContain('Diner');
    expect(await html('/index')).toContain('Elm Park');
    expect(await html('/recent')).toContain('Diner');
    expect(await html('/recent')).toContain('Elm Park');
  });

  it('leave the newer revision of the page that both changed', async () => {
    await submitRevision(request(), revision('elm-park', place('Elm Park', {}, 'First.')));
    const slow = request();
    const point = pauseAfter(slow.repo, 'backlinks');
    const second = submitRevision(slow, revision('elm-park', place('Elm Park', {}, 'Second.')));
    await point.reachedBy(second);
    await submitRevision(request(), revision('elm-park', place('Elm Park', {}, 'Third.')));
    point.resume();
    await second;
    expect(await html('/elm-park')).toContain('Third.');
  });

  it('do not bring back a listing that the newer one emptied', async () => {
    const slow = request();
    const point = pauseAfter(slow.repo, 'listPages');
    const first = submitRevision(slow, revision('inn', place('Inn', { place_type: 'park' })));
    await point.reachedBy(first);
    await submitRevision(request(), revision('inn', place('Inn', { place_type: 'restaurant' })));
    point.resume();
    await first;
    expect(await html('/types/park')).toBeUndefined();
    expect(await html('/types/restaurant')).toContain('Inn');
  });

  it('do not remove a listing that the newer one filled', async () => {
    await submitRevision(request(), revision('inn', place('Inn', { place_type: 'park' })));
    const slow = request();
    const point = pauseAfter(slow.repo, 'listPages');
    const moved = place('Inn', { place_type: 'restaurant' });
    const first = submitRevision(slow, revision('inn', moved));
    await point.reachedBy(first);
    await submitRevision(request(), revision('barn', place('Barn', { place_type: 'park' })));
    point.resume();
    await first;
    expect(await html('/types/park')).toContain('Barn');
  });

  it('leave the map data with both places', async () => {
    const at = (title: string, lat: number) =>
      place(title, { location: `{ lat: ${lat}, lng: -100.002 }` });
    const slow = request();
    const point = pauseAfter(slow.repo, 'listPages');
    const first = submitRevision(slow, revision('elm-park', at('Elm Park', 40.001)));
    await point.reachedBy(first);
    await submitRevision(request(), revision('diner', at('Diner', 40.002)));
    point.resume();
    await first;
    const map = JSON.parse((await html('/map/places.geojson')) ?? '') as { features: unknown[] };
    expect(map.features).toHaveLength(2);
  });
});

describe('a link that is published together with its page', () => {
  it('is not left red', async () => {
    const slow = request();
    // The new page looks for links to it before the other page has one.
    const point = pauseAfter(slow.repo, 'linkedFrom');
    const first = submitRevision(slow, revision('elm-park', place('Elm Park')));
    await point.reachedBy(first);
    await submitRevision(request(), revision('diner', place('Diner', {}, 'By [[elm-park]].')));
    point.resume();
    await first;
    expect(await html('/diner')).not.toContain('wikilink-missing');
    expect(await html('/elm-park')).toContain('Pages that link here');
  });
});

describe('a publish in the middle of rebuildAll', () => {
  it('is not undone, and its new pages stay', async () => {
    await submitRevision(request(), revision('elm-park', place('Elm Park', {}, 'Old.')));
    const slow = request();
    const point = pauseAfter(slow.repo, 'recentChanges');
    const rebuild = rebuildAll(slow);
    await point.reachedBy(rebuild);
    await submitRevision(request(), revision('elm-park', place('Elm Park', {}, 'New.')));
    await submitRevision(request(), revision('diner', place('Diner', { tags: '[breakfast]' })));
    point.resume();
    await rebuild;
    expect(await html('/elm-park')).toContain('New.');
    expect(await html('/index')).toContain('Diner');
    expect(await html('/diner')).toContain('Diner');
    expect(await html('/tags/breakfast')).toContain('Diner');
  });
});

describe('a slow reader and a publish', () => {
  const read = (path: string, store: R2HtmlStore) => {
    const work: Promise<unknown>[] = [];
    const response = serveStatic(new Request(`${ORIGIN}${path}`), {
      routes: routesFor(testConfig),
      cacheOrigin: ORIGIN,
      html: store,
      cache: caches.default,
      waitUntil: (promise) => work.push(promise),
    });
    return response.then(async (r) => {
      const text = await r?.text();
      await Promise.all(work);
      return text;
    });
  };
  const edgeCopy = async (path: string) =>
    (await caches.default.match(cacheKeyFor(ORIGIN, path)))?.text();
  const purger = () => new LocalCachePurger(caches.default, ORIGIN) as never;

  it('do not leave the old page in the edge cache', async () => {
    await submitRevision(request(), revision('elm-park', place('Elm Park', {}, 'Old.')));
    const store = new R2HtmlStore(env.CONTENT);
    const point = pauseAfter(store, 'get');
    const slow = read('/elm-park', store);
    await point.reachedBy(slow);
    await submitRevision(
      request({ purger: purger() }),
      revision('elm-park', place('Elm Park', {}, 'New.')),
    );
    point.resume();
    // The reader still gets the page that was current when the request started.
    expect(await slow).toContain('Old.');
    expect((await edgeCopy('/elm-park')) ?? 'New.').toContain('New.');
    expect(await read('/elm-park', new R2HtmlStore(env.CONTENT))).toContain('New.');
    expect(await edgeCopy('/elm-park')).toContain('New.');
  });

  it('do not leave a page at the edge that is gone', async () => {
    await submitRevision(request(), revision('inn', place('Inn', { place_type: 'park' })));
    const store = new R2HtmlStore(env.CONTENT);
    const point = pauseAfter(store, 'get');
    const slow = read('/types/park', store);
    await point.reachedBy(slow);
    await submitRevision(
      request({ purger: purger() }),
      revision('inn', place('Inn', { place_type: 'restaurant' })),
    );
    point.resume();
    await slow;
    expect(await edgeCopy('/types/park')).toBeUndefined();
  });

  it('do not keep a page at the edge that nobody could check', async () => {
    await submitRevision(request(), revision('elm-park', place('Elm Park')));
    const store = new R2HtmlStore(env.CONTENT);
    vi.spyOn(store, 'isCurrent').mockRejectedValue(new Error('R2 is down'));
    expect(await read('/elm-park', store)).toContain('Elm Park');
    expect(await edgeCopy('/elm-park')).toBeUndefined();
  });
});

const queue = () => new D1RenderQueue(env.DB);

/** Storage that refuses some pages, for every request in this test. */
function refuse(fails: (key: string) => boolean) {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const put = R2HtmlStore.prototype.put;
  return vi.spyOn(R2HtmlStore.prototype, 'put').mockImplementation(async function (
    this: R2HtmlStore,
    key,
    value,
  ) {
    if (fails(key)) throw new Error('storage down');
    return put.call(this, key, value);
  });
}

const runSchedule = async () => {
  if (!worker.scheduled) throw new Error('no scheduled handler');
  await worker.scheduled(createScheduledController(), env as never, createExecutionContext());
};

describe('a page that fails after the edit is stored', () => {
  it('is rendered by the next publish', async () => {
    const broken = refuse((key) => key === 'html/areas/old-town.html');
    const result = await submitRevision(
      request(),
      revision('inn', place('Inn', { area: 'old-town' })),
    );
    expect(result).toMatchObject({ ok: true, waiting: ['html/areas/old-town.html'] });
    broken.mockRestore();
    // This publish has nothing to do with the area.
    const next = await submitRevision(request(), revision('elm-park', place('Elm Park')));
    expect(next).toMatchObject({ waiting: [] });
    expect(await html('/areas/old-town')).toContain('Inn');
    expect(await waitingKeys()).toEqual([]);
  });

  it('is rendered by the scheduled job', async () => {
    const broken = refuse((key) => key === 'html/index.html');
    await submitRevision(request(), revision('inn', place('Inn')));
    broken.mockRestore();
    expect(await html('/index')).toBeUndefined();
    await runSchedule();
    expect(await html('/index')).toContain('Inn');
    expect(await waitingKeys()).toEqual([]);
  });

  it('is rendered later if the Worker stops right after the transaction', async () => {
    const stopped = request();
    // The Worker is gone: nothing after the transaction runs, not even error handling.
    const publishRevision = stopped.repo.publishRevision.bind(stopped.repo);
    vi.spyOn(stopped.repo, 'publishRevision').mockImplementation(async (...args) => {
      await publishRevision(...args);
      return new Promise(() => {});
    });
    void submitRevision(stopped, revision('inn', place('Inn')));
    await expect.poll(waitingKeys).toContain('html/inn.html');
    expect(await html('/inn')).toBeUndefined();

    // The pages still belong to that request for a while.
    const started = stopped.now().getTime();
    expect(await renderQueued(request({ now: () => new Date(started) }))).toBe(0);
    expect(await html('/inn')).toBeUndefined();
    expect(await renderQueued(request({ now: () => new Date(started + FIRST_RETRY_MS) }))).toBe(0);
    expect(await html('/inn')).toContain('Inn');
    expect(await html('/index')).toContain('Inn');
    expect(await waitingKeys()).toEqual([]);
  });

  it('waits if the database fails after the transaction', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = request();
    const publishRevision = deps.repo.publishRevision.bind(deps.repo);
    vi.spyOn(deps.repo, 'publishRevision').mockImplementation(async (...args) => {
      const version = await publishRevision(...args);
      for (const method of ['getPage', 'listPages', 'recentChanges'] as const)
        vi.spyOn(deps.repo, method).mockRejectedValue(new Error('D1 is down'));
      return version;
    });
    const result = await submitRevision(deps, revision('inn', place('Inn')));
    if (!result.ok || result.status !== 'published') throw new Error('not published');
    expect(result.waiting).toContain('html/inn.html');
    expect(await waitingKeys()).toEqual(result.waiting);
    await runSchedule();
    expect(await html('/inn')).toContain('Inn');
  });

  it('waits if the purge failed, because the edge can hold the old copy', async () => {
    const deps = request({
      purger: { purgeTags: () => Promise.reject(new Error('purge down')) } as never,
      onPurgeError: () => {},
    });
    const result = await submitRevision(deps, revision('inn', place('Inn')));
    if (!result.ok || result.status !== 'published') throw new Error('not published');
    expect(result.rendered).toContain('html/inn.html');
    expect(result.waiting).toContain('html/inn.html');
    const next = request();
    expect(await renderQueued(next)).toBe(0);
    expect(next.purger.calls.flat()).toContain('path:/inn');
  });
});

describe('the render queue', () => {
  const item = (key: string, target: RenderTarget = { kind: 'recent' }) => ({ key, target });
  const at = (ms: number) => new Date(ms);
  const MINUTE = 60_000;

  it('spaces out the attempts of a page that always fails, and renders the others', async () => {
    const broken = refuse((key) => key === 'html/recent.html');
    await submitRevision(request(), revision('inn', place('Inn')));
    expect(await waitingKeys()).toEqual(['html/recent.html']);

    const start = Date.parse('2026-07-01T00:00:00.000Z');
    let attempts = 0;
    const put = () => broken.mock.calls.filter(([key]) => key === 'html/recent.html').length;
    let before = put();
    // One run every five minutes, for a day.
    for (let minute = 0; minute < 24 * 60; minute += 5) {
      const now = () => at(start + minute * MINUTE);
      if (minute === 60) await enqueue(item('html/index.html', { kind: 'home' }));
      expect(await renderQueued(request({ now }))).toBe(1);
      attempts += put() - before;
      before = put();
    }
    expect(attempts).toBeGreaterThan(4);
    expect(attempts).toBeLessThan(12);
    expect(await waitingKeys()).toEqual(['html/recent.html']);

    // An admin does not have to wait for the next attempt.
    broken.mockRestore();
    const now = () => at(start + 24 * 60 * MINUTE);
    expect(await renderQueued(request({ now }))).toBe(1);
    expect(await renderQueued(request({ now }), { early: true })).toBe(0);
    expect(await html('/recent')).toContain('Inn');
  }, 30_000);

  it('gives pages that were never tried a turn before those that failed', async () => {
    await enqueue(item('html/a.html'), item('html/b.html'));
    await queue().take(2, at(0));
    await enqueue(item('html/c.html'));
    const { targets } = await queue().take(1, at(FIRST_RETRY_MS));
    expect(targets[0]?.key).toBe('html/c.html');
  });

  it('gives two requests at once different pages', async () => {
    const all = Array.from({ length: 10 }, (_, i) => item(`html/p${i}.html`));
    await enqueue(...all);
    const taken = await Promise.all([queue().take(6, at(0)), queue().take(6, at(0))]);
    const keys = taken.flatMap((t) => t.targets).map((t) => t.key);
    expect(keys).toHaveLength(10);
    expect(new Set(keys).size).toBe(10);
    // A page that is being rendered for the first time does not count as waiting.
    expect(await queue().count(at(0))).toBe(0);
    expect(await queue().count(at(FIRST_RETRY_MS))).toBe(10);
  });

  it('keeps a page that a newer change asked for, and tries that one from the start', async () => {
    await enqueue(item('html/a.html'));
    const { version } = await queue().take(1, at(0));
    await submitRevision(request(), revision('inn', place('Inn')), { render: false });
    await enqueue(item('html/a.html'));
    await queue().settle(version, ['html/a.html']);
    await queue().settle(version, [], ['html/a.html']);
    expect(await queueRows()).toEqual([{ key: 'html/a.html', attempts: 0, retry_at: 0 }]);
  });

  it('never waits longer than a day, however often a page failed', async () => {
    await enqueue(item('html/a.html'));
    await env.DB.prepare('UPDATE render_queue SET attempts = 60').run();
    await queue().take(1, at(0));
    expect((await queueRows())[0]?.retry_at).toBe(24 * 60 * MINUTE);
  });

  it('is empty again after two requests rendered it at once', async () => {
    await submitRevision(request(), revision('inn', place('Inn', { place_type: 'park' })));
    const vocabulary = new D1VocabularyRepository(env.DB);
    const loaded = await vocabulary.loadForChange();
    const type = loaded.vocabulary.placeTypes.find((t) => t.slug === 'park');
    if (!type) throw new Error('no park');
    const entry = { kind: 'place-type' as const, ...type };
    const version = (await vocabulary.version(entry)) ?? '';
    const change = { actorId: admin.id, now: new Date(), newId: () => crypto.randomUUID() };
    const loadVocabulary = () => vocabulary.load();
    // This request read the vocabulary before the change, and renders the queue after it.
    const old = request({ loadVocabulary });
    await saveEntry(
      { publish: request(), vocabulary, version: loaded.version },
      { entry },
      { ...entry, name: 'Green' },
      version,
      change,
    );
    const point = pauseBefore(old.html, 'put');
    const first = renderQueued(old, { limit: 2 });
    await point.reachedBy(first);
    await renderQueued(request({ loadVocabulary }), { early: true });
    // The other request rendered everything except what the first one holds.
    expect(await waitingKeys()).toHaveLength(2);
    point.resume();
    await first;
    expect(await waitingKeys()).toEqual([]);
    expect(await html('/inn')).toContain('>Green</a>');
    expect(await html('/types/park')).toContain('<h1>Greens</h1>');
  });

  it('takes the pages of a publish that has too many for one request', async () => {
    const count = RENDERS_PER_REQUEST + 5;
    const importer = request();
    for (let i = 0; i < count; i++)
      await submitRevision(
        importer,
        revision(`p${i}`, place(`Page ${i}`, {}, 'By [[elm-park]].')),
        { render: false },
      );
    const work: Promise<unknown>[] = [];
    const result = await submitRevision(
      request({ waitUntil: (promise) => work.push(promise) }),
      revision('elm-park', place('Elm Park')),
    );
    if (!result.ok || result.status !== 'published') throw new Error('not published');
    expect(result.rendered).toHaveLength(RENDERS_PER_REQUEST);
    expect(result.rendered[0]).toBe('html/elm-park.html');
    expect(result.waiting.length).toBeGreaterThan(0);
    await Promise.all(work);
    expect(await waitingKeys()).toEqual([]);
    expect(await html(`/p${count - 1}`)).not.toContain('wikilink-missing');
  }, 60_000);
});

describe('rebuildAll', () => {
  it('renders the other pages when one fails, queues that one, and removes nothing', async () => {
    await submitRevision(request(), revision('inn', place('Inn', { area: 'old-town' })));
    await submitRevision(request(), revision('elm-park', place('Elm Park')));
    const broken = refuse((key) => key === 'html/inn.html');
    await expect(rebuildAll(request())).rejects.toThrow('storage down');
    expect(await html('/inn')).toContain('Inn');
    expect(await html('/areas/old-town')).toContain('Inn');
    expect(await waitingKeys()).toEqual(['html/inn.html']);
    broken.mockRestore();
    await rebuildAll(request());
    expect(await waitingKeys()).toEqual([]);
  });

  it('writes every page again when only the layout changed', async () => {
    const icons = { svg: '/assets/icon-1.svg', appleTouch: '/assets/touch-1.png' };
    await submitRevision(request(), revision('inn', place('Inn', { tags: '[dogs]' })));
    await submitRevision(
      request(),
      revision('areas/old-town', source({ title: 'Old Town', type: 'description' })),
    );
    await rebuildAll(request());
    const deps = request();
    await rebuildAll({ ...deps, assets: { ...deps.assets, icons } });
    const stored = (await deps.html.list('html/')).filter((o) => !o.removed);
    expect(stored.length).toBeGreaterThan(5);
    for (const { key } of stored) {
      const page = await deps.html.get(key);
      if (page?.contentType?.startsWith('text/html') && page.redirect === undefined)
        expect(page.html, key).toContain(icons.svg);
    }
  });

  it('replaces every page after the database went back to an earlier state', async () => {
    await submitRevision(request(), revision('inn', place('Inn')));
    // As after a restore: the stored pages are from a later state than the database.
    await env.DB.prepare('UPDATE site_version SET version = 1').run();
    const store = new R2HtmlStore(env.CONTENT);
    const newer = { html: 'from later', etag: 'x', cacheTags: [], version: 900 };
    for (const key of ['html/inn.html', 'html/index.html', 'html/lost.html'])
      await store.put(key, newer);
    await rebuildAll(request());
    expect(await html('/inn')).toContain('<h1>Inn</h1>');
    expect(await html('/index')).toContain('Inn');
    expect(await html('/lost')).toBeUndefined();
    await submitRevision(request(), revision('inn', place('Inn', {}, 'Edited.')));
    expect(await html('/inn')).toContain('Edited.');
  });
});

describe('what people see when pages have to wait', () => {
  const text = place('Elm Park', {}, 'New text.');
  const NOTE = 'usually within an hour';

  beforeEach(async () => {
    await submitRevision(
      makeDeps({ newId: () => 'rev-1' }),
      revision('elm-park', place('Elm Park', {}, 'Old text.')),
    );
    refuse((key) => key === 'html/index.html');
  });

  const form = (visitor: string) => ({
    title: 'Elm Park',
    type: 'place',
    body: visitor,
    base_revision_id: 'rev-1',
    action: 'publish',
  });

  it('an author reads that the edit is published, and the draft is cleared', async () => {
    const visitor = await signedIn('trusted');
    const response = await postForm('/edit/elm-park', form('New text.'), { visitor });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const out = await response.text();
    expect(out).toContain('<h1>Your edit is published</h1>');
    expect(out).toContain(NOTE);
    expect(out).toContain('<a href="/elm-park">Go to the page</a>');
    expect(out).toContain('data-clear-draft="elm-park"');
    expect(await html('/elm-park')).toContain('New text.');
    // The edit counts for the author like any other.
    const row = await env.DB.prepare('SELECT author_id FROM revisions WHERE id <> ?')
      .bind('rev-1')
      .first();
    expect(row).toEqual({ author_id: visitor.id });
  });

  it('an author goes straight to the page when every page is up to date', async () => {
    vi.restoreAllMocks();
    const visitor = await signedIn('trusted');
    const response = await postForm('/edit/elm-park', form('New text.'), { visitor });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/elm-park');
  });

  it('a reviewer reads that the edit is approved', async () => {
    const newcomer = await signedIn('new');
    await postForm('/edit/elm-park', form('From a newcomer.'), { visitor: newcomer });
    const pending = await env.DB.prepare(
      "SELECT id FROM revisions WHERE status = 'pending'",
    ).first<string>('id');
    const visitor = await signedIn('moderator');
    const response = await postForm(`/admin/review/${pending}`, { action: 'approve' }, { visitor });
    expect(response.status).toBe(200);
    const out = await response.text();
    expect(out).toContain('<h1>The edit is approved and published</h1>');
    expect(out).toContain(NOTE);
    expect(await html('/elm-park')).toContain('From a newcomer.');
    const audit = await env.DB.prepare('SELECT action FROM audit_log').all();
    expect(audit.results).toEqual([{ action: 'revision.approve' }]);
  });

  it('the JSON API names the pages that wait', async () => {
    const visitor = await signedIn('trusted');
    const response = await call(
      new Request(`${ORIGIN}/api/pages/elm-park/revisions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: visitor.cookie, origin: ORIGIN },
        body: JSON.stringify({ source: text, baseRevisionId: 'rev-1' }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      status: 'published',
      waiting: ['html/index.html'],
    });
  });
});
