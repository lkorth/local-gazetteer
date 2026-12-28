import { createExecutionContext, createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import type { CachePurger } from '@local-gazetteer/core';
import { findEntry, routesFor } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublishDeps } from '../src/index.js';
import {
  D1PageRepository,
  D1VocabularyRepository,
  R2HtmlStore,
  VocabularyConflictError,
  approveRevision,
  rebuildAll,
  renderQueued,
  retireEntry,
  saveEntry,
  submitRevision,
} from '../src/index.js';
import { RENDERS_PER_REQUEST } from '../src/publish.js';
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
import { postForm, signedIn } from './http.js';
import worker from './worker.js';

// Cases where a page stayed old although nothing in the queue would repair it (decision 0016).

const place = (title: string, extra: Record<string, string> = {}, body = 'Text.') =>
  source({ title, type: 'place', ...extra }, body);
const description = (title: string, body: string) => source({ title, type: 'description' }, body);

const vocabulary = () => new D1VocabularyRepository(env.DB);
const html = async (path: string) =>
  (await new R2HtmlStore(env.CONTENT).get(`html${path}.html`))?.html;
/** Dependencies of one request, with the vocabulary of the database. */
const request = (overrides: Partial<PublishDeps> = {}) =>
  makeDeps({
    newId: () => crypto.randomUUID(),
    loadVocabulary: () => vocabulary().load(),
    ...overrides,
  });

const change = () => ({ actorId: admin.id, now: new Date(), newId: () => crypto.randomUUID() });

async function vocabularyDeps(publish: PublishDeps = request()) {
  const loaded = await vocabulary().loadForChange();
  return {
    publish: { ...publish, vocabulary: loaded.vocabulary },
    vocabulary: vocabulary(),
    version: loaded.version,
  };
}

async function found(slug: string) {
  const entry = findEntry(await vocabulary().load(), slug);
  if (!entry) throw new Error(`no entry ${slug}`);
  return { entry, version: (await vocabulary().version(entry.entry)) ?? '' };
}

/** Renames an entry, and does not render anything yet. */
async function rename(slug: string, name: string, publish?: PublishDeps) {
  const { entry, version } = await found(slug);
  const deps = await vocabularyDeps(publish);
  await saveEntry(deps, entry, { ...entry.entry, name }, version, change());
}

/** Storage that refuses to write or remove some pages, for every request in this test. */
function refuse(method: 'put' | 'remove', fails: (key: string) => boolean) {
  const original = R2HtmlStore.prototype[method] as (...args: unknown[]) => Promise<number>;
  return vi.spyOn(R2HtmlStore.prototype, method).mockImplementation(async function (
    this: R2HtmlStore,
    ...args: unknown[]
  ) {
    if (fails(args[0] as string)) throw new Error('storage down');
    return original.apply(this, args);
  });
}

const runSchedule = async () => {
  if (!worker.scheduled) throw new Error('no scheduled handler');
  await worker.scheduled(createScheduledController(), env as never, createExecutionContext());
};

let errors: unknown[] = [];
let warnings: unknown[] = [];
beforeEach(() => {
  errors = [];
  warnings = [];
  vi.spyOn(console, 'error').mockImplementation((...args) => void errors.push(args));
  vi.spyOn(console, 'warn').mockImplementation((...args) => void warnings.push(args));
});
afterEach(() => vi.restoreAllMocks());

describe('after a restore of the database', () => {
  const FROM_LATER = { html: 'from later', etag: 'x', cacheTags: [] };

  it('a publish leaves every page that it lost to in the queue', async () => {
    const store = new R2HtmlStore(env.CONTENT);
    await store.put('html/index.html', { ...FROM_LATER, version: 900 });
    await store.put('html/recent.html', { ...FROM_LATER, version: 900 });
    await store.put('html/inn.html', { ...FROM_LATER, version: 500 });
    const deps = request();
    // The home page and recent changes find version 900 first. The inn then finds a version
    // that is lower than the one of the database.
    const raised = new Promise<void>((resolve) => {
      const raise = deps.repo.raiseSiteVersion.bind(deps.repo);
      vi.spyOn(deps.repo, 'raiseSiteVersion').mockImplementation(async (version) => {
        const next = await raise(version);
        resolve();
        return next;
      });
    });
    const put = deps.html.put.bind(deps.html);
    vi.spyOn(deps.html, 'put').mockImplementation(async (key, value) => {
      if (key === 'html/inn.html') await raised;
      return put(key, value);
    });
    const result = await submitRevision(deps, revision('inn', place('Inn')));
    if (!result.ok || result.status !== 'published') throw new Error('not published');
    const keys = ['html/inn.html', 'html/index.html', 'html/recent.html'];
    expect(result.waiting).toEqual(expect.arrayContaining(keys));
    // The stored copies are still the old ones.
    for (const key of keys) expect(result.rendered).not.toContain(key);
    expect(await waitingKeys()).toEqual(expect.arrayContaining(keys));
    await runSchedule();
    expect(await waitingKeys()).toEqual([]);
    for (const path of ['/inn', '/index', '/recent']) expect(await html(path)).toContain('Inn');
  });

  it('so does another publish that runs at the same time', async () => {
    const store = new R2HtmlStore(env.CONTENT);
    await store.put('html/index.html', { ...FROM_LATER, version: 900 });
    await store.put('html/barn.html', { ...FROM_LATER, version: 500 });
    const slow = request();
    const point = pauseBefore(slow.html, 'put');
    const first = submitRevision(slow, revision('barn', place('Barn')));
    await point.reachedBy(first);
    await submitRevision(request(), revision('inn', place('Inn')));
    point.resume();
    await first;
    await runSchedule();
    expect(await waitingKeys()).toEqual([]);
    expect(await html('/barn')).toContain('<h1>Barn</h1>');
    expect(await html('/index')).toContain('Barn');
  });

  it('nothing waits longer when the next run finds an even higher version', async () => {
    const store = new R2HtmlStore(env.CONTENT);
    await store.put('html/index.html', { ...FROM_LATER, version: 900 });
    await store.put('html/barn.html', { ...FROM_LATER, version: 1800 });
    // This request holds its pages, and never stores any of them.
    const stopped = request();
    await new Promise<void>((resolve) => {
      vi.spyOn(stopped.html, 'put').mockImplementation(() => {
        resolve();
        return new Promise(() => {});
      });
      void submitRevision(stopped, revision('barn', place('Barn')));
    });
    // This publish finds version 900, and the scheduled job then finds 1800.
    await submitRevision(request(), revision('inn', place('Inn')));
    await runSchedule();
    expect(await waitingKeys()).toContain('html/barn.html');
    expect((await queueRows()).filter((r) => r.attempts || r.retry_at)).toEqual([]);
    await runSchedule();
    expect(await waitingKeys()).toEqual([]);
    expect(await html('/barn')).toContain('<h1>Barn</h1>');
  });
});

describe('a page that links to a new page', () => {
  const linking = (body: string) => place('Diner', {}, `${body} By [[elm-park]].`);

  it('keeps its place in the queue when the publish of the new page is slow', async () => {
    await submitRevision(request(), revision('diner', linking('One.')));
    const slow = request();
    // It has rendered the page that links to the new one, and did not take it off the queue yet.
    const point = pauseBefore(slow.queue, 'settle');
    const first = submitRevision(slow, revision('elm-park', place('Elm Park')));
    await point.reachedBy(first);
    expect(await html('/diner')).not.toContain('wikilink-missing');
    const broken = refuse('put', (key) => key === 'html/diner.html');
    await submitRevision(request(), revision('diner', linking('Two.')));
    point.resume();
    expect(await first).toMatchObject({ rendered: expect.arrayContaining(['html/diner.html']) });
    expect(await html('/diner')).toContain('One.');
    expect(await waitingKeys()).toEqual(['html/diner.html']);
    broken.mockRestore();
    await env.DB.prepare('UPDATE render_queue SET retry_at = 0').run();
    await runSchedule();
    expect(await html('/diner')).toContain('Two.');
  });

  it('loses its red link also if the Worker stops right after the transaction', async () => {
    const stopped = request();
    const point = pauseBefore(stopped.repo, 'publishRevision');
    vi.spyOn(stopped.html, 'put').mockReturnValue(new Promise(() => {}));
    const publish = submitRevision(stopped, revision('elm-park', place('Elm Park')));
    await point.reachedBy(publish);
    await submitRevision(request(), revision('diner', linking('One.')));
    expect(await html('/diner')).toContain('wikilink-missing');
    point.resume();
    await expect.poll(waitingKeys).toContain('html/elm-park.html');
    await env.DB.prepare('UPDATE render_queue SET retry_at = 0').run();
    await runSchedule();
    expect(await html('/diner')).not.toContain('wikilink-missing');
  });
});

describe('a page that is published during a change of the vocabulary', () => {
  it('is in the queue from the transaction of the change on', async () => {
    const publish = request();
    const { entry, version } = await found('areas/old-town');
    const deps = await vocabularyDeps(publish);
    const point = pauseBefore(deps.vocabulary, 'apply');
    const saved = saveEntry(
      deps,
      entry,
      { ...entry.entry, name: 'Old Quarter' },
      version,
      change(),
    );
    await point.reachedBy(saved);
    await submitRevision(request(), revision('inn', place('Inn', { area: 'old-town' })));
    point.resume();
    await saved;
    // The change looked at the pages again before it was stored, and does nothing after that.
    expect(await waitingKeys()).toContain('html/inn.html');
    await runSchedule();
    expect(await html('/inn')).toContain('Old Quarter');
  });
});

describe('a publish that reads the vocabulary just before it changes', () => {
  it('shows the new name', async () => {
    const slow = request();
    const point = pauseAfter(slow, 'loadVocabulary');
    const publish = submitRevision(slow, revision('inn', place('Inn', { area: 'old-town' })));
    await point.reachedBy(publish);
    // The change does not know the page yet, so it cannot queue it.
    await rename('areas/old-town', 'Old Quarter');
    expect(await waitingKeys()).not.toContain('html/inn.html');
    point.resume();
    await publish;
    expect(await html('/inn')).toContain('Old Quarter');
  });
});

describe('a site that never stops changing', () => {
  it('refuses the edit, and stores nothing', async () => {
    const deps = request();
    // Another change goes live each time before this one is stored.
    const siteVersion = deps.repo.siteVersion.bind(deps.repo);
    vi.spyOn(deps.repo, 'siteVersion').mockImplementation(async () => (await siteVersion()) - 1);
    const result = await submitRevision(deps, revision('inn', place('Inn')));
    expect(result).toEqual({ ok: false, errors: [expect.stringContaining('very busy')] });
    expect(await deps.repo.getPage('inn')).toBeNull();

    const { entry, version } = await found('areas/old-town');
    const renamed = { ...entry.entry, name: 'Old Quarter' };
    const saved = saveEntry(await vocabularyDeps(deps), entry, renamed, version, change());
    await expect(saved).rejects.toBeInstanceOf(VocabularyConflictError);
    expect((await found('areas/old-town')).entry.entry.name).toBe('Old Town');
    expect(await waitingKeys()).toEqual([]);
  });
});

describe('the new name of an entry with a description page', () => {
  beforeEach(async () => {
    await submitRevision(request(), revision('elm-park', place('Elm Park')));
    await submitRevision(
      request(),
      revision('areas/old-town', description('Old Town', 'By [[elm-park]].')),
    );
    expect(await html('/elm-park')).toContain('>Old Town</a>');
  });
  const expectNewName = async () => {
    expect(await html('/elm-park')).toContain('>Historic Old Town</a>');
    expect(await html('/index')).toContain('Renamed to');
    expect(await html('/recent')).toContain('Renamed to');
    expect(await waitingKeys()).toEqual([]);
  };

  it('reaches every page when someone publishes before the queue is rendered', async () => {
    await rename('areas/old-town', 'Historic Old Town');
    await submitRevision(
      request({ waitUntil: () => {} }),
      revision('elm-park', place('Elm Park', {}, 'New text.')),
    );
    await runSchedule();
    await runSchedule();
    await expectNewName();
  });

  it('reaches every page when it changes during rebuildAll', async () => {
    const slow = request();
    const point = pauseBefore(slow.repo, 'rebuildSearchIndex' as never);
    const rebuild = rebuildAll(slow);
    await point.reachedBy(rebuild);
    await rename('areas/old-town', 'Historic Old Town');
    point.resume();
    await rebuild;
    await renderQueued(request());
    await expectNewName();
  });

  it('is tried again after a failure, also with an empty queue', async () => {
    await rename('areas/old-town', 'Historic Old Town');
    const failing = request();
    vi.spyOn(failing.repo, 'publishRevision').mockRejectedValue(new Error('D1 is down'));
    await renderQueued(failing);
    expect(await waitingKeys()).toEqual([]);
    expect(errors).toHaveLength(1);
    await runSchedule();
    await expectNewName();
  });
});

describe('a description page whose entry changes at the same moment', () => {
  const titles = async () =>
    (
      await env.DB.prepare(
        "SELECT source FROM revisions WHERE page_slug = 'areas/old-town' ORDER BY rowid",
      ).all<{ source: string }>()
    ).results.map((r) => /title: (.*)/.exec(r.source)?.[1]);
  const newcomer = { ...admin, trustLevel: 'new' } as const;
  const edit = revision('areas/old-town', description('Old Town', 'New text.'));

  beforeEach(async () => {
    await submitRevision(
      request(),
      revision('areas/old-town', description('Old Town', 'First text.')),
    );
  });

  it('does not get an old name back from a slow request', async () => {
    await rename('areas/old-town', 'Second');
    const slow = request();
    const point = pauseBefore(slow.repo, 'getPage');
    const drain = renderQueued(slow);
    await point.reachedBy(drain);
    await rename('areas/old-town', 'Third');
    await renderQueued(request());
    point.resume();
    await drain;
    expect(await titles()).toEqual(['Old Town', 'Third']);
    expect(await html('/areas/old-town')).toContain('<h1>Third</h1>');
  });

  it('keeps an edit that comes while a request gives it the new name', async () => {
    await rename('areas/old-town', 'Second');
    const slow = request();
    const point = pauseBefore(slow.repo, 'getRevision');
    const drain = renderQueued(slow);
    await point.reachedBy(drain);
    const newer = revision('areas/old-town', description('Second', 'Newer text.'));
    const { publish } = await vocabularyDeps();
    expect(await submitRevision(publish, newer)).toMatchObject({ ok: true });
    point.resume();
    await drain;
    expect(await titles()).toEqual(['Old Town', 'Second']);
    expect(await html('/areas/old-town')).toContain('Newer text.');
  });

  it('gets no warning when another request gave it the name first', async () => {
    await rename('areas/old-town', 'Second');
    const slow = request();
    const point = pauseBefore(slow.repo, 'getPage');
    const drain = renderQueued(slow);
    await point.reachedBy(drain);
    await renderQueued(request());
    point.resume();
    await drain;
    expect(await titles()).toEqual(['Old Town', 'Second']);
    expect(warnings).toEqual([]);
  });

  it('is not published after its entry retired', async () => {
    const deps = request();
    const point = pauseBefore(deps.repo, 'publishRevision');
    const result = submitRevision(deps, edit);
    await point.reachedBy(result);
    const { entry, version } = await found('areas/old-town');
    await retireEntry(await vocabularyDeps(), entry, null, version, change());
    point.resume();
    expect(await result).toEqual({
      ok: false,
      errors: [expect.stringContaining('no longer in use')],
    });
    expect(await titles()).toEqual(['Old Town']);
  });

  describe('and that changed before its entry retired', () => {
    /** Someone edits the page, and then an admin retires the entry. */
    const overtake = async () => {
      const newer = revision('areas/old-town', description('Old Town', 'Newer text.'));
      await submitRevision(request(), newer);
      const { entry, version } = await found('areas/old-town');
      await retireEntry(await vocabularyDeps(), entry, null, version, change());
    };
    const refused = { ok: false, errors: [expect.stringContaining('no longer in use')] };

    // The page can change before the request reads it, or later, before its transaction.
    it.each(['getPage', 'publishRevision'] as const)(
      'is no conflict for the author (before %s)',
      async (method) => {
        const deps = request();
        const base = (await deps.repo.getPage('areas/old-town'))?.currentRevisionId ?? null;
        const point = pauseBefore(deps.repo, method);
        const result = submitRevision(deps, { ...edit, baseRevisionId: base });
        await point.reachedBy(result);
        await overtake();
        point.resume();
        expect(await result).toEqual(refused);
      },
    );

    it.each(['getPage', 'publishPendingRevision'] as const)(
      'is no conflict for the reviewer (before %s)',
      async (method) => {
        const waiting = await submitRevision(request(), { ...edit, author: newcomer });
        if (!waiting.ok) throw new Error('not stored');
        const deps = request();
        const point = pauseBefore(deps.repo, method);
        const result = approveRevision(deps, waiting.revisionId, admin);
        await point.reachedBy(result);
        await overtake();
        point.resume();
        expect(await result).toEqual(refused);
      },
    );
  });

  it('gives the author the form back without a second try when the entry retired', async () => {
    const visitor = await signedIn('trusted');
    const page = await request().repo.getPage('areas/old-town');
    const publishRevision = D1PageRepository.prototype.publishRevision;
    const spy = vi.spyOn(D1PageRepository.prototype, 'publishRevision');
    spy.mockImplementationOnce(async function (this: D1PageRepository, ...args) {
      const newer = revision('areas/old-town', description('Old Town', 'Newer text.'));
      await submitRevision(request(), newer);
      const { entry, version } = await found('areas/old-town');
      await retireEntry(await vocabularyDeps(), entry, null, version, change());
      return publishRevision.apply(this, args);
    });
    const response = await postForm(
      '/edit/areas/old-town',
      {
        ...{ title: 'Old Town', type: 'description', body: 'My text.', action: 'publish' },
        base_revision_id: page?.currentRevisionId ?? '',
      },
      { visitor },
    );
    expect(response.status).toBe(422);
    const text = await response.text();
    expect(text).toContain('no longer in use');
    expect(text).not.toContain('Someone else changed this page');
    expect(text).toContain('\nMy text.</textarea>');
  });

  it('is not approved with the old name', async () => {
    const waiting = await submitRevision(request(), { ...edit, author: newcomer });
    if (!waiting.ok) throw new Error('not stored');
    const deps = request();
    const point = pauseBefore(deps.repo, 'publishPendingRevision');
    const result = approveRevision(deps, waiting.revisionId, admin);
    await point.reachedBy(result);
    await rename('areas/old-town', 'Second');
    point.resume();
    expect(await result).toMatchObject({ ok: false });
    expect((await deps.repo.getRevision(waiting.revisionId))?.status).toBe('pending');
  });

  it.each([
    ['before', 422],
    ['after', 409],
  ])(
    'gives the author the form back, %s the page has the new name, and a second save works',
    async (moment, status) => {
      const visitor = await signedIn('trusted');
      const page = await request().repo.getPage('areas/old-town');
      const mine = { summary: 'My summary.', tags: 'history', edit_summary: 'My reason' };
      const form = {
        ...{ title: 'Old Town', type: 'description', body: 'My text.', action: 'publish' },
        ...mine,
      };
      const publishRevision = D1PageRepository.prototype.publishRevision;
      const spy = vi.spyOn(D1PageRepository.prototype, 'publishRevision');
      spy.mockImplementationOnce(async function (this: D1PageRepository, ...args) {
        await rename('areas/old-town', 'Second');
        if (moment === 'after') await renderQueued(request());
        return publishRevision.apply(this, args);
      });
      const first = await postForm(
        '/edit/areas/old-town',
        { ...form, base_revision_id: page?.currentRevisionId ?? '' },
        { visitor },
      );
      expect(first.status).toBe(status);
      const text = await first.text();
      const value = (id: string) =>
        new RegExp(`<input id="${id}"[^>]* value="([^"]*)"`).exec(text)?.[1];
      expect(value('f-title')).toBe('Second');
      // The problem is tied to its field, and a refused edit gives its slot of the limit back.
      expect(/<input id="f-title"[^>]*aria-invalid="true"/.test(text)).toBe(status === 422);
      expect(await env.DB.prepare('SELECT count FROM rate_limits').first('count')).toBe(0);
      expect(text).toContain('This page describes Second,');
      expect(value('f-tags')).toBe(mine.tags);
      expect(value('f-edit-summary')).toBe(mine.edit_summary);
      expect(text).toContain(`\n${mine.summary}</textarea>`);
      expect(text).toContain('\nMy text.</textarea>');
      const base = /name="base_revision_id" value="([^"]*)"/.exec(text)?.[1] ?? '';
      const second = await postForm(
        '/edit/areas/old-town',
        { ...form, base_revision_id: base },
        { visitor },
      );
      expect(second.status).toBe(303);
      expect(await html('/areas/old-town')).toContain('My text.');
      expect(await html('/areas/old-town')).toContain('<h1>Second</h1>');
    },
  );
});

describe('pages that always fail', () => {
  it('do not keep the others from their turn, however many there are', async () => {
    // While five of the renders at once still fail, the sixth has seen six failures. So storage
    // counts as down before any render can get to a page that works.
    const slugs = Array.from({ length: 15 }, (_, i) => `p${i}`);
    for (const slug of slugs)
      await submitRevision(request(), revision(slug, place(slug)), { render: false });
    const fails = new Set(slugs.slice(0, 11).map((slug) => `html/${slug}.html`));
    const calls: string[] = [];
    // In the second run, no page fails before the others are stored, or before the failing
    // pages use all six renders at once.
    let failing = 0;
    let stored = 0;
    let release = () => {};
    let released = Promise.resolve();
    const bucket = {
      head: (key: string) => env.CONTENT.head(key),
      put: async (...args: Parameters<R2Bucket['put']>) => {
        calls.push(args[0]);
        if (fails.has(args[0])) {
          if (++failing === 6) release();
          await released;
          throw new Error('always fails');
        }
        const written = await env.CONTENT.put(...args);
        if (++stored === slugs.length - fails.size) release();
        return written;
      },
    } as unknown as R2Bucket;
    await enqueue(
      ...slugs.map((slug) => ({
        key: `html/${slug}.html`,
        target: { kind: 'page', slug } as const,
      })),
    );
    const run = (hour: number) =>
      renderQueued(
        request({
          html: new R2HtmlStore(bucket, async () => {}),
          now: () => new Date(Date.UTC(2026, 6, 1, hour)),
        }),
      );
    await run(0);
    // Pages that R2 never got are where they were, so their turn is the next one.
    for (const { key, attempts } of await queueRows())
      expect(attempts, key).toBe(calls.includes(key) ? 1 : 0);
    expect(calls.filter((key) => !fails.has(key))).toEqual([]);
    failing = 0;
    released = new Promise((resolve) => (release = resolve));
    await run(1);
    expect(await waitingKeys()).toEqual([...fails]);
    expect(await html('/p14')).toContain('<h1>p14</h1>');
  });

  it('do not take the hold off a page that a newer publish renders', async () => {
    const slow = request();
    const broken = pauseBefore(slow.html, 'put');
    const first = submitRevision(slow, revision('inn', place('Inn')));
    await broken.reachedBy(first);
    const newer = request();
    const point = pauseBefore(newer.html, 'put');
    const second = submitRevision(newer, revision('barn', place('Barn')));
    await point.reachedBy(second);
    vi.spyOn(slow.purger, 'purgeTags').mockRejectedValue(new Error('purge down'));
    broken.resume();
    await first;
    const home = (await queueRows()).find((r) => r.key === 'html/index.html');
    expect(home?.retry_at).toBeGreaterThan(0);
    point.resume();
    await second;
  });
});

describe('rebuildAll', () => {
  it('takes nothing off the queue if the purge failed', async () => {
    const down = { purgeTags: () => Promise.reject(new Error('purge down')) };
    const failing = () => request({ purger: down as never, onPurgeError: () => {} });
    await submitRevision(request(), revision('inn', place('Inn', { place_type: 'park' })));
    const { entry, version } = await found('types/park');
    await retireEntry(await vocabularyDeps(), entry, null, version, change());
    // This removes the listing, but the edge can still have it.
    await renderQueued(failing());
    expect(await waitingKeys()).toContain('html/types/park.html');
    await expect(rebuildAll(failing())).rejects.toThrow('purge');
    expect(await waitingKeys()).toContain('html/types/park.html');
    const next = request();
    await renderQueued(next);
    expect(next.purger.calls.flat()).toContain('path:/types/park');
  });

  it('leaves a page in the queue that a publish could not render in the meantime', async () => {
    const slow = request();
    const point = pauseBefore(slow.queue, 'settleRebuild');
    const rebuild = rebuildAll(slow);
    await point.reachedBy(rebuild);
    const broken = refuse('put', (key) => key === 'html/index.html');
    await submitRevision(request(), revision('inn', place('Inn')));
    broken.mockRestore();
    point.resume();
    await rebuild;
    expect(await waitingKeys()).toEqual(['html/index.html']);
    await runSchedule();
    expect(await html('/index')).toContain('Inn');
  });

  it('keeps a page in the queue that it could not remove', async () => {
    await submitRevision(request(), revision('inn', place('Inn', { place_type: 'park' })));
    const { entry, version } = await found('types/park');
    await retireEntry(await vocabularyDeps(), entry, null, version, change());
    expect(await waitingKeys()).toContain('html/types/park.html');
    const broken = refuse('remove', (key) => key === 'html/types/park.html');
    await expect(rebuildAll(request())).rejects.toThrow('storage down');
    expect(await waitingKeys()).toEqual(['html/types/park.html']);
    broken.mockRestore();
    await runSchedule();
    expect(await html('/types/park')).toBeUndefined();
    expect(await waitingKeys()).toEqual([]);
  });

  it('queues the page of a lost edit that it could not remove', async () => {
    const lost = { html: 'from later', etag: 'x', cacheTags: [], version: 900 };
    await new R2HtmlStore(env.CONTENT).put('html/lost.html', lost);
    const broken = refuse('remove', () => true);
    await expect(rebuildAll(request())).rejects.toThrow('storage down');
    broken.mockRestore();
    await runSchedule();
    expect(await html('/lost')).toBeUndefined();
    expect(await waitingKeys()).toEqual([]);
  });

  it('fails if the purge failed, and leaves every page to the queue', async () => {
    await submitRevision(request(), revision('inn', place('Inn')));
    // A page that the rebuild removes, but that the edge still has.
    const lost = { html: 'from later', etag: 'x', cacheTags: [], version: 900 };
    await new R2HtmlStore(env.CONTENT).put('html/lost.html', lost);
    const down = { purgeTags: () => Promise.reject(new Error('purge down')) };
    const rebuild = rebuildAll(request({ purger: down as never, onPurgeError: () => {} }));
    await expect(rebuild).rejects.toThrow('purge');
    const purged: string[] = [];
    const purger: CachePurger = { purgeTags: async (tags) => void purged.push(...tags) };
    await renderQueued(request({ purger: purger as never }));
    expect(purged).toEqual(
      expect.arrayContaining(['path:/', 'path:/inn', 'path:/types', 'path:/lost']),
    );
    expect(await waitingKeys()).toEqual([]);
  });

  it('also purges a page that was removed before, when that purge failed', async () => {
    await submitRevision(request(), revision('inn', place('Inn', { place_type: 'park' })));
    const down = { purgeTags: () => Promise.reject(new Error('purge down')) };
    const moved = revision('inn', place('Inn', { place_type: 'restaurant' }));
    await submitRevision(request({ purger: down as never, onPurgeError: () => {} }), moved);
    expect(await html('/types/park')).toBeUndefined();
    const deps = request();
    await rebuildAll(deps);
    // The queue does not know about the page any more, so this was the last chance.
    expect(await waitingKeys()).toEqual([]);
    expect(deps.purger.calls.flat()).toContain('path:/types/park');
  });

  it('never loses a failed page from the queue, whatever fails next', async () => {
    await submitRevision(request(), revision('inn', place('Inn')));
    const deps = request();
    await enqueue({ key: 'html/inn.html', target: { kind: 'page', slug: 'inn' } });
    refuse('put', (key) => key === 'html/inn.html');
    vi.spyOn(deps.queue, 'settleRebuild').mockRejectedValue(new Error('D1 is down'));
    await expect(rebuildAll(deps)).rejects.toThrow();
    expect(await waitingKeys()).toContain('html/inn.html');
  });
});

describe('the pages that a publish renders right now', () => {
  it('are left alone by an admin who renders the queue', async () => {
    const slow = request();
    const point = pauseBefore(slow.html, 'put');
    const publish = submitRevision(slow, revision('inn', place('Inn')));
    await point.reachedBy(publish);
    expect(await renderQueued(request(), { early: true })).toBe(0);
    const rows = await queueRows();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.attempts === 1)).toBe(true);
    refuse('put', (key) => key === 'html/index.html');
    point.resume();
    await publish;
  });

  it('do not include those past the limit, which count as never tried', async () => {
    const importer = request();
    for (let i = 0; i < RENDERS_PER_REQUEST; i++)
      await submitRevision(importer, revision(`p${i}`, place(`P ${i}`, {}, 'By [[elm-park]].')), {
        render: false,
      });
    await submitRevision(
      request({ waitUntil: (work) => void work.catch(() => {}), queue: undoneQueue() }),
      revision('elm-park', place('Elm Park')),
    );
    const rows = await queueRows();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.attempts === 0 && r.retry_at === 0)).toBe(true);
  }, 60_000);

  /** A queue that gives out nothing, so the rest of a publish stays as the publish left it. */
  function undoneQueue() {
    const { queue } = makeDeps();
    vi.spyOn(queue, 'take').mockResolvedValue({ version: 1, targets: [] });
    return queue;
  }
});

describe('a copy at the edge that is old', () => {
  const read = async (path: string, store: R2HtmlStore, cache: Cache) => {
    const work: Promise<unknown>[] = [];
    const response = await serveStatic(new Request(`${ORIGIN}${path}`), {
      routes: routesFor(testConfig),
      cacheOrigin: ORIGIN,
      html: store,
      cache,
      waitUntil: (promise) => work.push(promise),
    });
    await response?.text();
    await Promise.all(work);
  };
  const page = { html: 'x', etag: 'same', cacheTags: [], version: 3 };

  it('is deleted at the second try if the first one fails', async () => {
    const store = new R2HtmlStore(env.CONTENT);
    await store.put('html/inn.html', page);
    vi.spyOn(store, 'isCurrent').mockResolvedValue(false);
    let tries = 0;
    const cache = {
      match: (key: Request) => caches.default.match(key),
      put: (key: Request, response: Response) => caches.default.put(key, response),
      delete: (key: Request) =>
        ++tries === 1 ? Promise.reject(new Error('cache down')) : caches.default.delete(key),
    } as Cache;
    await read('/inn', store, cache);
    expect(await caches.default.match(cacheKeyFor(ORIGIN, '/inn'))).toBeUndefined();
  });

  it('is logged if it cannot be deleted, and the reader still gets the page', async () => {
    const store = new R2HtmlStore(env.CONTENT);
    await store.put('html/inn.html', page);
    vi.spyOn(store, 'isCurrent').mockResolvedValue(false);
    const cache = {
      match: async () => undefined,
      put: async () => {},
      delete: () => Promise.reject(new Error('cache down')),
    } as unknown as Cache;
    await read('/inn', store, cache);
    expect(String(errors)).toContain('cache down');
  });

  it('is noticed when a page and a redirect have the same version and ETag', async () => {
    const store = new R2HtmlStore(env.CONTENT);
    await store.put('html/inn.html', { ...page, redirect: '/types/park' });
    const copy = await store.get('html/inn.html');
    if (!copy) throw new Error('not stored');
    expect(await store.isCurrent('html/inn.html', copy)).toBe(true);
    await store.put('html/inn.html', page);
    expect(await store.isCurrent('html/inn.html', copy)).toBe(false);
  });
});
