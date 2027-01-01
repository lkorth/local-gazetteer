import { createExecutionContext, createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { photoFilePaths, photoPath } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublishDeps } from '../src/index.js';
import {
  D1VocabularyRepository,
  type D1PageRepository,
  LocalCachePurger,
  R2HtmlStore,
  REBUILD_CRON,
  createWorker,
  rebuildAll,
  renderQueued,
  submitRevision,
} from '../src/index.js';
import type { RebuildOptions } from '../src/site-rebuild.js';
import { D1SiteRebuild, continueRebuild, lookOf } from '../src/site-rebuild.js';
import {
  ORIGIN,
  enqueue,
  makeDeps,
  pauseAfter,
  pauseBefore,
  queueRows,
  revision,
  source,
  waitingKeys,
} from './helpers.js';
import type { Visitor } from './http.js';
import { get, postForm, signedIn } from './http.js';
import worker from './worker.js';

// A rebuild of the whole site in parts (decision 0033).

const PATH = '/admin/update-pages';
const NEW_DESIGN = { stylesheets: ['/assets/theme-new.css'] };

const place = (title: string, extra: Record<string, string> = {}, body = 'Text.') =>
  source({ title, type: 'place', ...extra }, body);
const store = () => new R2HtmlStore(env.CONTENT);
const html = async (path: string) => (await store().get(`html${path}.html`))?.html;
const request = (overrides: Partial<PublishDeps> = {}) =>
  makeDeps({
    now: () => new Date(),
    newId: () => crypto.randomUUID(),
    loadVocabulary: () => new D1VocabularyRepository(env.DB).load(),
    ...overrides,
  });
const publish = async (slug: string, src: string, deps = request()) => {
  const result = await submitRevision(deps, revision(slug, src));
  if (!result.ok || result.status !== 'published') throw new Error(`${slug} is not published`);
};

const rebuilds = () => new D1SiteRebuild(env.DB);
const find = async () => {
  const row = await rebuilds().find();
  if (!row) throw new Error('there is no rebuild');
  return row;
};
/** Presses the button, without the first part of the work. */
async function start(deps: PublishDeps = request()): Promise<void> {
  const after = (await rebuilds().find())?.run ?? '';
  const by = { actorId: 'system', region: null, look: lookOf(deps.config, deps.assets) };
  const change = { ...by, now: new Date(), newId: () => crypto.randomUUID() };
  expect(await rebuilds().start(after, change)).toBe('started');
}
/** One run of the job. */
const run = (deps: PublishDeps = request(), options: Partial<RebuildOptions> = {}) =>
  continueRebuild(env.DB, deps, { time: 60_000, ...options });

/** Every stored page, without the versions. */
async function everyPage(): Promise<Record<string, unknown>> {
  const keys = (await store().list('html/')).filter((o) => !o.removed).map((o) => o.key);
  const pages = await Promise.all(
    keys.sort().map(async (key) => [key, { ...(await store().get(key)), version: 0 }] as const),
  );
  return Object.fromEntries(pages);
}

const refuse = (method: 'put' | 'remove', fails: (key: string) => boolean) => {
  const original = R2HtmlStore.prototype[method] as (...args: unknown[]) => Promise<number>;
  return vi.spyOn(R2HtmlStore.prototype, method).mockImplementation(async function (
    this: R2HtmlStore,
    ...args: unknown[]
  ) {
    if (fails(args[0] as string)) throw new Error('storage down');
    return original.apply(this, args);
  });
};

/** A site with pages, listings, a redirect, and a page whose source is gone. */
async function smallSite(): Promise<void> {
  await publish('inn', place('Inn', { place_type: 'restaurant', area: 'old-town' }));
  await publish('elm-park', place('Elm Park', { place_type: 'park', tags: '[dogs]' }, '[[inn]]'));
  await publish('areas/old-town', source({ title: 'Old Town', type: 'description' }, 'Old.'));
  await env.DB.prepare(
    "UPDATE vocabulary SET status = 'retired', replacement = 'old-town' WHERE kind = 'area' AND slug = 'riverside'",
  ).run();
  await store().put('html/lost.html', { html: 'lost', etag: 'x', cacheTags: [], version: 3 });
}

/** Publishes short pages without rendering them. */
async function manyPages(count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    const text = source({ title: `P${i}`, type: 'topic' });
    await submitRevision(request(), revision(`p-${1000 + i}`, text), { render: false });
  }
}

/** The data center of the job: the local purger, and what it deletes. */
function localCache(onDelete: (path: string) => void) {
  const cache = { delete: async (key: Request) => onDelete(new URL(key.url).pathname) };
  return new LocalCachePurger(cache as unknown as Cache, ORIGIN);
}

const minutes = (n: number) => ({ now: () => new Date(Date.now() + n * 60_000) });

const photoId = (n: number) => n.toString(16).padStart(32, '0');
const addPhoto = (id: string, status: string) =>
  env.DB.prepare(
    `INSERT INTO photos (id, uploader_id, description, caption, width, height, widths, type,
       bytes, status, created_at, published_at)
     VALUES (?, 'system', 'A map', '', 10, 10, '[320]', 'image/png', 1, ?, '2026-05-01T00:00:00.000Z',
       '2026-05-01T00:00:00.000Z')`,
  )
    .bind(id, status)
    .run();

/** R2 refuses every write until this is restored. */
const outage = () => vi.spyOn(env.CONTENT, 'put').mockRejectedValue(new Error('R2 is down'));
/** A store that doesn't wait before it tries again. Each request gets its own. */
const impatient = () => ({ html: new R2HtmlStore(env.CONTENT, async () => {}) });
const failingPurge = {
  purger: { purgeTags: () => Promise.reject(new Error('purge down')) } as never,
  onPurgeError: () => {},
};

let errors: unknown[] = [];
beforeEach(() => {
  errors = [];
  vi.spyOn(console, 'error').mockImplementation((...args) => void errors.push(args));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('a rebuild in parts', () => {
  it('leaves the same pages as rebuildAll, and the same search', async () => {
    await smallSite();
    await env.DB.exec('DELETE FROM search_documents');
    const deps = request({ assets: NEW_DESIGN });
    await start(deps);
    let runs = 0;
    while (await run(deps, { limit: 4 })) runs++;
    expect(runs).toBeGreaterThan(3);
    const inParts = await everyPage();
    expect(inParts['html/inn.html']).toMatchObject({
      html: expect.stringContaining('theme-new.css') as string,
    });
    expect(inParts).toHaveProperty(['html/areas/riverside.html', 'redirect']);
    expect(inParts).not.toHaveProperty(['html/lost.html']);
    expect(await waitingKeys()).toEqual([]);
    const search = () => env.DB.prepare('SELECT * FROM search_documents ORDER BY slug').all();
    const { results } = await search();
    expect(results).toHaveLength(3);

    await rebuildAll(deps);
    expect(inParts).toEqual(await everyPage());
    expect((await search()).results).toEqual(results);
  });

  it('does nothing if no rebuild runs', async () => {
    expect(await run()).toBe(false);
    await start();
    expect(await run()).toBe(true);
    expect((await find()).step).toBe('done');
    expect(await run()).toBe(false);
  });

  it('gives readers the old pages until the new ones are there', async () => {
    await smallSite();
    const before = await everyPage();
    const deps = request({ assets: NEW_DESIGN });
    await start(deps);
    await run(deps, { limit: 0 });
    expect(await find()).toMatchObject({ step: 'pages', left: (await find()).total });
    expect(await everyPage()).toEqual(before);
    await run(deps, { limit: 5 });
    expect((await find()).left).toBe((await find()).total - 5);
    expect(Object.keys(await everyPage())).toEqual(expect.arrayContaining(Object.keys(before)));
  });

  it('gives description pages the names of their entries', async () => {
    await smallSite();
    await env.DB.prepare(
      "UPDATE vocabulary SET name = 'Oldest Town' WHERE kind = 'area' AND slug = 'old-town'",
    ).run();
    await start();
    await run();
    expect(await html('/areas/old-town')).toContain('<h1>Oldest Town</h1>');
    const page = env.DB.prepare("SELECT title FROM pages WHERE slug = 'areas/old-town'");
    expect(await page.first('title')).toBe('Oldest Town');
  });

  it('removes the pages under a former area path', async () => {
    await smallSite();
    const config = { ...testConfig, areaPath: 'wards', formerAreaPaths: ['areas'] };
    expect(await html('/areas/old-town')).toBeDefined();
    await start();
    await run(request({ config }));
    expect(await html('/wards/old-town')).toContain('Old Town');
    expect(await html('/areas/old-town')).toBeUndefined();
  });

  it('purges every page with one tag, and each page for the local cache', async () => {
    await smallSite();
    const deps = request();
    await start();
    await run(deps);
    const [pages, removed] = deps.purger.calls;
    expect(pages).toEqual(expect.arrayContaining(['html', 'path:/', 'path:/inn']));
    expect(removed).toEqual(['html', 'path:/lost']);
  });

  it('renders edits that wait before its own pages, and never counts its own as theirs', async () => {
    await smallSite();
    await enqueue({ key: 'html/inn.html', target: { kind: 'page', slug: 'inn' } });
    await start();
    await run(request(), { limit: 0 });
    expect(await waitingKeys()).not.toContain('html/inn.html');
    expect((await waitingKeys()).length).toBe((await find()).total);
    expect(await request().queue.count(new Date())).toBe(0);
    // An edit takes a page over, so it doesn't wait for the rebuild.
    await publish('elm-park', place('Elm Park', {}, 'New.'), request());
    expect((await queueRows()).map((r) => r.key)).not.toContain('html/elm-park.html');
    expect(await html('/elm-park')).toContain('New.');
  });
});

describe('a rebuild never brings back an older page', () => {
  it('when someone publishes in the middle of a part', async () => {
    await smallSite();
    await start();
    const slow = request();
    const point = pauseBefore(slow.html, 'put');
    const part = run(slow);
    await point.reachedBy(part);
    await publish('inn', place('The New Inn'));
    await publish('barn', place('Barn'));
    point.resume();
    await part;
    expect((await find()).step).toBe('done');
    expect(await html('/inn')).toContain('<h1>The New Inn</h1>');
    expect(await html('/barn')).toContain('<h1>Barn</h1>');
    expect(await html('/index')).toContain('Barn');
    expect(await waitingKeys()).toEqual([]);
  });

  it('when a new page comes while old ones are removed', async () => {
    await smallSite();
    await start();
    const slow = request();
    const point = pauseAfter(slow.html, 'list');
    const first = run(slow);
    await point.reachedBy(first);
    await publish('barn', place('Barn'));
    await publish('lost', place('Found'));
    point.resume();
    await first;
    expect(await html('/barn')).toContain('<h1>Barn</h1>');
    expect(await html('/lost')).toContain('<h1>Found</h1>');
  });

  it('after the database went back to an earlier state', async () => {
    await smallSite();
    const fromLater = { html: 'from later', etag: 'x', cacheTags: [], version: 900 };
    for (const key of ['index', 'inn', 'lost-later'])
      await store().put(`html/${key}.html`, fromLater);
    await start();
    await run();
    expect(await html('/index')).toContain('Inn');
    expect(await html('/inn')).toContain('<h1>Inn</h1>');
    expect(await html('/lost-later')).toBeUndefined();
    await publish('inn', place('The New Inn'));
    expect(await html('/index')).toContain('The New Inn');
  });
});

describe('a second start', () => {
  it('starts only once for a form that comes twice', async () => {
    const by = { actorId: 'system', region: null, look: 'x', now: new Date() };
    const press = () => rebuilds().start('', { ...by, newId: () => crypto.randomUUID() });
    expect((await Promise.all([press(), press()])).sort()).toEqual(['started', 'started-before']);
    const log = await env.DB.prepare('SELECT action, target FROM audit_log').all();
    expect(log.results).toEqual([{ action: 'site.rebuild', target: 'site' }]);
  });

  it('begins again in the middle, while another request still works on the first one', async () => {
    await smallSite();
    await start();
    const slow = request();
    const point = pauseBefore(slow.queue, 'settle');
    const first = run(slow, { limit: 5 });
    await point.reachedBy(first);
    const deps = request({ assets: NEW_DESIGN });
    await start(deps);
    await run(deps);
    point.resume();
    await first;
    await run(deps);
    await renderQueued(deps);
    expect(await waitingKeys()).toEqual([]);
    for (const page of Object.values(await everyPage()))
      expect(page).toMatchObject({
        html: expect.stringMatching(/theme-new\.css|^$|^\{/) as string,
      });
  });

  it('wins over a request that still counts the pages of the first one', async () => {
    await smallSite();
    await start();
    const slow = request();
    const point = pauseBefore(slow.photos, 'publicIds');
    const first = run(slow, { time: 1, clock: () => 0 });
    await point.reachedBy(first);
    await start();
    const second = (await find()).run;
    point.resume();
    await first;
    expect(await find()).toMatchObject({ run: second, step: 'done' });
  });
});

describe('a rebuild that meets a problem', () => {
  const later = (minutes: number) => ({ now: () => new Date(Date.now() + minutes * 60_000) });

  it('goes on after a Worker stopped halfway', async () => {
    await smallSite();
    await start();
    const stopped = request(later(0));
    await new Promise<void>((resolve) => {
      vi.spyOn(stopped.html, 'put').mockImplementation(() => {
        resolve();
        return new Promise(() => {});
      });
      void run(stopped);
    });
    // Another request leaves the pages alone that the first one holds, and the rebuild waits.
    await run(request(later(1)));
    expect((await find()).step).toBe('pages');
    expect(await html('/inn')).toContain('<h1>Inn</h1>');
    await run(request(later(6)));
    expect((await find()).step).toBe('done');
    expect(await waitingKeys()).toEqual([]);
    expect(await html('/lost')).toBeUndefined();
  });

  it.each(['queue', 'search', 'remove'] as const)('goes on after a stop in "%s"', async (step) => {
    await smallSite();
    await start();
    const broken = vi.spyOn(D1SiteRebuild.prototype, 'advance').mockImplementation(async function (
      this: D1SiteRebuild,
      row,
      ...rest
    ) {
      if (row.step === step) throw new Error('D1 is down');
      return advance.call(this, row, ...rest);
    });
    await expect(run()).rejects.toThrow('D1 is down');
    expect((await find()).step).toBe(step);
    broken.mockRestore();
    await run();
    expect((await find()).step).toBe('done');
    await rebuildAllChangesNothing();
  });

  it('ends although a page always fails, and the queue keeps that page', async () => {
    await smallSite();
    const broken = refuse('put', (key) => key === 'html/inn.html');
    const deps = request({ assets: NEW_DESIGN });
    await start(deps);
    await run(deps);
    expect((await find()).step).toBe('done');
    expect(await waitingKeys()).toEqual(['html/inn.html']);
    // Readers still have the old one.
    expect(await html('/inn')).toContain('theme-test.css');
    broken.mockRestore();
    await run(deps);
    expect(await html('/inn')).toContain('theme-new.css');
  });

  it('tries a page again that failed before', async () => {
    await smallSite();
    await enqueue({ key: 'html/inn.html', target: { kind: 'page', slug: 'inn' } });
    await env.DB.prepare('UPDATE render_queue SET attempts = 9, retry_at = ?')
      .bind(Date.now() * 2)
      .run();
    await start();
    await run();
    expect(await waitingKeys()).toEqual([]);
  });

  it('leaves every page in the queue whose purge failed', async () => {
    await smallSite();
    const down = { purgeTags: () => Promise.reject(new Error('purge down')) };
    await start();
    await run(request({ purger: down as never, onPurgeError: () => {} }));
    const { step, total } = await find();
    expect(step).toBe('done');
    const keys = await waitingKeys();
    expect(keys).toEqual(expect.arrayContaining(['html/index.html', 'html/inn.html']));
    // The page that it removed can still be at the edge.
    expect(keys).toContain('html/lost.html');
    expect(keys.length).toBeGreaterThan(total);
    const deps = request();
    await run(deps);
    expect(deps.purger.calls.flat()).toEqual(expect.arrayContaining(['path:/', 'path:/lost']));
    expect(await waitingKeys()).toEqual([]);
  });

  it('stops while storage is down, without giving up on any page', async () => {
    for (let i = 0; i < 12; i++) await publish(`p${i}`, source({ title: `P${i}`, type: 'topic' }));
    const deps = request({ assets: NEW_DESIGN });
    await start(deps);
    const put = vi.spyOn(env.CONTENT, 'put').mockRejectedValue(new Error('R2 is down'));
    const quick = new R2HtmlStore(env.CONTENT, async () => {});
    await run({ ...deps, html: quick });
    expect((await find()).step).toBe('pages');
    put.mockRestore();
    await run(deps);
    await run(deps);
    expect(await waitingKeys()).toEqual([]);
    for (let i = 0; i < 12; i++) expect(await html(`/p${i}`)).toContain('theme-new.css');
  });

  it('queues a page that it cannot remove', async () => {
    await smallSite();
    const broken = refuse('remove', () => true);
    await start();
    await run();
    expect(await waitingKeys()).toEqual(['html/lost.html']);
    broken.mockRestore();
    await run();
    expect(await html('/lost')).toBeUndefined();
  });

  it('comes to the same end with two jobs at once', async () => {
    await smallSite();
    await start();
    await Promise.all([run(request(), { limit: 30 }), run(request(), { limit: 30 })]);
    while (await run());
    await run();
    expect(await waitingKeys()).toEqual([]);
    await rebuildAllChangesNothing();
  });

  async function rebuildAllChangesNothing() {
    const pages = await everyPage();
    await rebuildAll(request());
    expect(pages).toEqual(await everyPage());
  }
});
const { advance } = D1SiteRebuild.prototype;

describe('the scheduled job', () => {
  const schedule = async (cron?: string) => {
    if (!worker.scheduled) throw new Error('no scheduled handler');
    const controller = createScheduledController(cron === undefined ? {} : { cron });
    await worker.scheduled(controller, env as never, createExecutionContext());
  };

  it.each([REBUILD_CRON, '17 * * * *'])(
    'carries on a rebuild with the trigger "%s"',
    async (cron) => {
      await smallSite();
      await start();
      await schedule(cron);
      expect((await find()).step).toBe('done');
      expect(await html('/lost')).toBeUndefined();
    },
  );

  it('does nothing else once a minute', async () => {
    await enqueue({ key: 'html/index.html', target: { kind: 'home' } });
    await schedule(REBUILD_CRON);
    expect(await waitingKeys()).toEqual(['html/index.html']);
    await schedule('17 * * * *');
    expect(await waitingKeys()).toEqual([]);
  });
});

describe('the page for admins', () => {
  const read = async (path: string, visitor: Visitor) => {
    const response = await get(path, { visitor });
    expect(response.status, path).toBe(200);
    return response.text();
  };
  const runOf = (page: string) => /name="run" value="([^"]*)"/.exec(page)?.[1] ?? 'none';

  it('starts a rebuild that a small site finishes at once', async () => {
    await smallSite();
    const root = await signedIn('admin', { name: 'Dot' });
    const form = { run: runOf(await read(PATH, root)) };
    expect(form.run).toBe('');
    const response = await postForm(PATH, form, { visitor: root });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(PATH);
    const done = await read(PATH, root);
    expect(done).toContain('Started by Dot');
    expect(done).toContain('Every page is up to date.');
    expect(await html('/lost')).toBeUndefined();
    const log = await env.DB.prepare(
      "SELECT actor_id, target FROM audit_log WHERE action = 'site.rebuild'",
    ).all();
    expect(log.results).toEqual([{ actor_id: root.id, target: 'site' }]);
    // The same form again, for example from a reload, starts nothing.
    const { run } = await find();
    await postForm(PATH, form, { visitor: root });
    expect((await find()).run).toBe(run);
  });

  it('shows how far it is, and what still waits', async () => {
    await smallSite();
    const root = await signedIn('admin');
    await start();
    expect(await read(PATH, root)).toContain('The update has started.');
    await run(request(), { limit: 5 });
    const { total } = await find();
    expect(await read(PATH, root)).toContain(`5 of ${total} pages done.`);
    const broken = refuse('put', (key) => key === 'html/inn.html');
    await run();
    broken.mockRestore();
    expect(await read(PATH, root)).toContain('One page is still waiting for an update.');
  });

  it('is only for admins, and only with the token of the session', async () => {
    expect((await get(PATH)).headers.get('location')).toBe('/login?next=%2Fadmin%2Fupdate-pages');
    expect((await postForm(PATH, { run: '' })).status).toBe(303);
    const moderator = await signedIn('moderator');
    expect((await get(PATH, { visitor: moderator })).status).toBe(403);
    expect((await postForm(PATH, { run: '' }, { visitor: moderator })).status).toBe(403);
    const root = await signedIn('admin');
    const old = await postForm(PATH, { run: '', csrf: 'old' }, { visitor: root });
    expect(old.status).toBe(403);
    expect(await old.text()).toContain('so nothing happened');
    const elsewhere = { visitor: root, originHeader: 'https://x.example' };
    expect((await postForm(PATH, { run: '' }, elsewhere)).status).toBe(403);
    expect(await rebuilds().find()).toBeNull();
  });

  it('refuses someone who stops being an admin in the same moment', async () => {
    const root = await signedIn('admin');
    // The last admin can't lose the role.
    await signedIn('admin', { id: 'u-other' });
    const original = D1SiteRebuild.prototype.start;
    vi.spyOn(D1SiteRebuild.prototype, 'start').mockImplementation(async function (
      this: D1SiteRebuild,
      ...args
    ) {
      await env.DB.prepare("UPDATE users SET trust_level = 'trusted' WHERE id = ?")
        .bind(root.id)
        .run();
      return original.apply(this, args);
    });
    const response = await postForm(PATH, { run: '' }, { visitor: root });
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain('section-menu');
    expect(await rebuilds().find()).toBeNull();
  });

  it('changes nothing if the site uses the address of a page itself', async () => {
    await publish('wards', source({ title: 'Wards', type: 'topic' }));
    const handler = createWorker({ ...testConfig, areaPath: 'wards' });
    const root = await signedIn('admin');
    const response = await postForm(PATH, { run: '' }, { visitor: root, handler });
    expect(response.status).toBe(422);
    expect(await response.text()).toContain('Nobody can open the page “wards” anymore');
    expect(await rebuilds().find()).toBeNull();
  });

  it('reminds admins after a change to the design or the settings', async () => {
    const notice = 'design or the settings of the site have changed';
    const root = await signedIn('admin');
    expect(await read('/admin', root)).not.toContain(notice);
    await postForm(PATH, { run: '' }, { visitor: root });
    expect(await read('/admin', root)).not.toContain(notice);
    await env.DB.exec("UPDATE site_rebuild SET look = 'old'");
    expect(await read('/admin', root)).toContain(notice);
    expect(await read(PATH, root)).toContain(notice);
    expect(await read('/admin', await signedIn('moderator'))).not.toContain(notice);
  });

  it('compares only what stored pages show', () => {
    const look = lookOf(testConfig, NEW_DESIGN);
    expect(lookOf(testConfig, { ...NEW_DESIGN, editorScript: '/assets/e.js' })).toBe(look);
    expect(lookOf(testConfig, { ...NEW_DESIGN, visualScript: '/assets/v.js' })).toBe(look);
    expect(lookOf({ ...testConfig, moderation: { editsUntilTrusted: 99 } }, NEW_DESIGN)).toBe(look);
    expect(lookOf(testConfig, { ...NEW_DESIGN, readerScript: '/assets/r.js' })).not.toBe(look);
    // Only without reports do pages lose a link.
    const withReports = (reports: 'accounts' | 'off') =>
      lookOf({ ...testConfig, moderation: { editsUntilTrusted: 3, reports } }, NEW_DESIGN);
    expect(withReports('accounts')).toBe(look);
    expect(withReports('off')).not.toBe(look);
    const contact = { ...testConfig.site, contactEmail: 'hello@anytown.example' };
    expect(lookOf({ ...testConfig, site: contact }, NEW_DESIGN)).toBe(look);
    const site = { ...testConfig.site, name: 'Another Name' };
    expect(lookOf({ ...testConfig, site }, NEW_DESIGN)).not.toBe(look);
  });
});

describe('after a restore into an empty bucket', () => {
  it('lets an admin sign in and bring every page back', async () => {
    await smallSite();
    const before = await everyPage();
    for (const { key } of (await env.CONTENT.list()).objects) await env.CONTENT.delete(key);
    await env.DB.prepare(
      `INSERT INTO users (id, display_name, email, trust_level, status, created_at)
       VALUES ('u-dot', 'Dot', 'dot@anytown.example', 'admin', 'active', '2026-01-01T00:00:00.000Z')`,
    ).run();
    // The build answers for the styles and scripts, and never the bucket.
    const ASSETS = { fetch: async () => Response.json({ ...NEW_DESIGN, readerScript: '/a.js' }) };
    const bindings = { ...env, ASSETS } as unknown as typeof env;
    const sent: string[] = [];
    const handler = createWorker(testConfig, {
      mailer: () => ({ send: async (message) => void sent.push(message.text) }),
    });
    const options = { bindings, handler };

    expect((await get('/', options)).status).toBe(404);
    const page = await (await get('/login?next=%2Fadmin', options)).text();
    expect(page).toContain('theme-new.css');
    await postForm('/login', { email: 'dot@anytown.example', next: PATH }, options);
    const token = /token=([\w-]+)/.exec(sent[0] ?? '')?.[1] ?? '';
    const signIn = await postForm('/login/verify', { token, next: PATH }, options);
    const cookie = signIn.headers.getSetCookie()[0]?.split(';')[0] ?? '';
    const visitor = { id: 'u-dot', cookie, csrf: '' };
    expect(await (await get('/admin', { ...options, visitor })).text()).toContain(PATH);
    const form = await (await get(PATH, { ...options, visitor })).text();
    expect(form).toContain('theme-new.css');
    visitor.csrf = /name="csrf" value="([^"]+)"/.exec(form)?.[1] ?? '';
    await postForm(PATH, { run: '' }, { ...options, visitor });

    expect((await get('/', options)).status).toBe(200);
    expect(await (await get('/inn', options)).text()).toContain('<h1>Inn</h1>');
    const expected = Object.keys(before).filter((key) => key !== 'html/lost.html');
    expect(Object.keys(await everyPage())).toEqual(expect.arrayContaining(expected));
    expect(await waitingKeys()).toEqual([]);
  });
});

it('the local purger takes the pages of a rebuild off this data center', async () => {
  await smallSite();
  const deleted: string[] = [];
  const cache = {
    delete: async (key: Request) => deleted.push(new URL(key.url).pathname),
  } as unknown as Cache;
  await start();
  await run({ ...request(), purger: new LocalCachePurger(cache, ORIGIN) });
  expect(deleted).toEqual(expect.arrayContaining(['/', '/inn', '/lost']));
});

describe('two runs that overlap', () => {
  const stale = { html: 'stale', etag: 'x', cacheTags: [], version: 3 };

  it('never end the rebuild while one still renders, and leave no old empty listing', async () => {
    await smallSite();
    await store().put('html/tags/breakfast.html', stale);
    const root = await signedIn('admin');
    await start();
    const slow = request();
    const point = pauseBefore(slow.queue, 'settle');
    const first = run(slow);
    await point.reachedBy(first);
    await run();
    expect((await find()).step).toBe('pages');
    expect(await (await get(PATH, { visitor: root })).text()).not.toContain('up to date');
    point.resume();
    await first;
    while (await run());
    expect((await find()).step).toBe('done');
    expect(await html('/tags/breakfast')).toBeUndefined();
    expect(await waitingKeys()).toEqual([]);
  });

  it('say that pages wait while a later attempt renders them', async () => {
    await smallSite();
    const broken = refuse('put', (key) => key === 'html/inn.html');
    await start();
    await run();
    broken.mockRestore();
    expect((await find()).step).toBe('done');
    const slow = request();
    const point = pauseBefore(slow.html, 'put');
    const later = run(slow);
    await point.reachedBy(later);
    const page = await (await get(PATH, { visitor: await signedIn('admin') })).text();
    expect(page).toContain('One page is still waiting for an update.');
    point.resume();
    await later;
    expect(await waitingKeys()).toEqual([]);
  });

  it('never go back in the search index', async () => {
    await manyPages(120);
    await start();
    await env.DB.exec("UPDATE site_rebuild SET step = 'search'");
    const slow = request();
    const point = pauseAfter(slow.repo as D1PageRepository, 'rebuildSearchIndex');
    const first = run(slow, { time: 2, clock: ticks() });
    await point.reachedBy(first);
    for (let i = 0; i < 2; i++) await run(request(), { time: 2, clock: ticks() });
    expect((await find()).search_after).toBe('p-1099');
    point.resume();
    await first;
    expect((await find()).search_after).toBe('p-1099');
  });
});

/** A clock with which a run does one step. */
const ticks = () => {
  let now = -1;
  return () => now++;
};

describe('a rebuild while storage is down', () => {
  it.each([1, 10])('does not end in %i runs, and goes on afterwards', async (runs) => {
    await manyPages(20);
    await rebuildAll(request());
    const deps = request({ assets: NEW_DESIGN });
    await start(deps);
    const down = outage();
    for (let i = 0; i < runs; i++)
      await run(request({ assets: NEW_DESIGN, ...impatient(), ...minutes(i) }), { limit: 8 });
    const row = await find();
    expect(row).toMatchObject({ step: 'pages', left: row.total });
    down.mockRestore();
    while (await run(request({ assets: NEW_DESIGN, ...minutes(runs) })));
    expect(await waitingKeys()).toEqual([]);
    for (let i = 0; i < 20; i++) expect(await html(`/p-${1000 + i}`)).toContain('theme-new.css');
  });

  it('does not end if too few pages are left to count storage as down', async () => {
    await manyPages(3);
    await start();
    await env.DB.exec("UPDATE site_rebuild SET step = 'queue'");
    await run(request(), { limit: 0 });
    await env.DB.exec("DELETE FROM render_queue WHERE key NOT LIKE 'html/p-%'");
    const down = outage();
    for (let i = 0; i < 4; i++) await run(request({ ...impatient(), ...minutes(i) }));
    expect(await find()).toMatchObject({ step: 'pages', left: 3 });
    down.mockRestore();
    await run(request(minutes(5)));
    expect((await find()).step).toBe('done');
  });

  it('leaves its own pages alone if the pages of edits already found it down', async () => {
    await manyPages(8);
    await start();
    await run(request(), { limit: 0 });
    for (let i = 0; i < 8; i++) {
      const slug = `p-${1000 + i}`;
      await enqueue({ key: `html/${slug}.html`, target: { kind: 'page', slug } });
    }
    const deps = request();
    const take = vi.spyOn(deps.queue, 'take');
    const down = outage();
    await run({ ...deps, ...impatient() });
    down.mockRestore();
    expect(take).toHaveBeenCalledTimes(1);
  });

  it('does not end the removal, and removes only a few pages at once', async () => {
    await smallSite();
    await start();
    await env.DB.exec("UPDATE site_rebuild SET step = 'remove', version = 50");
    for (let i = 0; i < 20; i++)
      await store().put(`html/lost-${i}.html`, { html: 'x', etag: 'x', cacheTags: [], version: 3 });
    let active = 0;
    let most = 0;
    const watch = request();
    const original = watch.html.remove.bind(watch.html);
    watch.html.remove = async (...args) => {
      most = Math.max(most, ++active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      try {
        return await original(...args);
      } finally {
        active--;
      }
    };
    const down = outage();
    await run(request(impatient()));
    expect((await find()).step).toBe('remove');
    down.mockRestore();
    await run(watch);
    expect((await find()).step).toBe('done');
    expect(most).toBeLessThanOrEqual(6);
    expect(await html('/lost-7')).toBeUndefined();
  });
});

describe('the purges of a rebuild', () => {
  it('cover all pages again after a second press, if the first purge failed', async () => {
    await smallSite();
    await start();
    await run(request(failingPurge));
    expect((await find()).step).toBe('done');
    const { total } = await find();
    expect((await waitingKeys()).length).toBeGreaterThanOrEqual(total);
    await start();
    const deps = request();
    while (await run(deps));
    expect((await find()).total).toBe(total);
    expect(await waitingKeys()).toEqual([]);
    for (const tags of deps.purger.calls) expect(tags).toContain('html');
  });

  it('leave room for edits: pages of an edit come first after a failed purge', async () => {
    await smallSite();
    await start();
    await run(request(failingPurge));
    await request().repo.raiseSiteVersion(0);
    await enqueue({ key: 'html/fair.html', target: { kind: 'page', slug: 'fair' } });
    await renderQueued(request(), { limit: 1 });
    expect(await waitingKeys()).not.toContain('html/fair.html');
  });

  it('do not happen if nothing was stored or removed', async () => {
    await manyPages(8);
    await rebuildAll(request());
    await start();
    const down = outage();
    const failing = request(impatient());
    await run(failing);
    expect(failing.purger.calls).toEqual([]);
    down.mockRestore();
    await run(request(), { limit: 500, time: 60_000 });
    await start();
    await env.DB.exec("UPDATE site_rebuild SET step = 'remove'");
    await env.DB.exec('DELETE FROM render_queue');
    const nothing = request();
    await run(nothing);
    expect((await find()).step).toBe('done');
    expect(nothing.purger.calls).toEqual([]);
  });

  it('are at most two in one run, however many pages it renders', async () => {
    await smallSite();
    await manyPages(230);
    for (let i = 0; i < 40; i++)
      await enqueue({
        key: `html/p-${1000 + i}.html`,
        target: { kind: 'page', slug: `p-${1000 + i}` },
      });
    await start();
    const deps = request();
    await run(deps);
    expect((await find()).step).toBe('done');
    expect(deps.purger.calls.length).toBeLessThanOrEqual(2);
  });

  it.each(['hidden', 'deleted'])(
    'take the files of a %s photo off the data center',
    async (status) => {
      const [shown, other, lost] = [photoId(1), photoId(2), photoId(3)];
      await addPhoto(shown, 'published');
      await addPhoto(other, 'published');
      await rebuildAll(request());
      // As a restore of the database does it.
      await env.DB.prepare(
        `UPDATE photos SET status = ?1, description = IIF(?1 = 'deleted', '', description) WHERE id = ?2`,
      )
        .bind(status, other)
        .run();
      const page = { html: 'lost', etag: 'x', cacheTags: [], version: 1 };
      await store().put(`html${photoPath(lost)}.html`, page);
      const deleted: string[] = [];
      await start();
      await run({ ...request(), purger: localCache((path) => void deleted.push(path)) });
      for (const id of [other, lost])
        for (const path of photoFilePaths(id)) expect(deleted).toContain(path);
      expect(deleted).toContain(photoPath(shown));
      expect(deleted).not.toContain(photoFilePaths(shown)[0]);
    },
  );

  it('stay within the limit on calls to the Cache API', async () => {
    for (let i = 0; i < 260; i++) await addPhoto(photoId(i), 'hidden');
    await start();
    let most = 0;
    while ((await rebuilds().find())?.step !== 'done') {
      let calls = 0;
      await run({ ...request(), purger: localCache(() => void calls++) });
      most = Math.max(most, calls);
    }
    expect(most).toBeGreaterThan(300);
    expect(most).toBeLessThanOrEqual(900);
  });
});

describe('rows in the queue that another run or another Worker left', () => {
  const AREA = {
    key: 'html/areas/old-town.html',
    target: { kind: 'area', slug: 'old-town' },
  } as const;
  const config = { ...testConfig, areaPath: 'wards', formerAreaPaths: ['areas'] };

  it('leave the queue after a change of the area path, and so does the old page', async () => {
    await smallSite();
    await enqueue(AREA);
    await start();
    while (await run(request({ config })));
    await renderQueued(request({ config }));
    expect(await waitingKeys()).toEqual([]);
    expect(await html('/wards/old-town')).toContain('Old Town');
    expect(await html('/areas/old-town')).toBeUndefined();
  });

  it('are cleared at the start if an earlier rebuild asked for them', async () => {
    await smallSite();
    await start();
    await run(request(), { limit: 0 });
    expect(await waitingKeys()).toContain(AREA.key);
    await start();
    await run(request({ config }), { limit: 0 });
    expect(await waitingKeys()).not.toContain(AREA.key);
  });

  it('stay if an edit asked for a page that the last step is about to remove', async () => {
    await smallSite();
    const key = 'html/cafe.html';
    const page = { key, target: { kind: 'page', slug: 'cafe' } } as const;
    await store().put(key, { html: 'old', etag: 'x', cacheTags: [], version: 1 });
    await start();
    const deps = request();
    const list = deps.html.list.bind(deps.html);
    vi.spyOn(deps.html, 'list').mockImplementation(async (prefix) => {
      const listed = await list(prefix);
      // The request that publishes the edit hasn't rendered its pages yet.
      if ((await find()).step === 'remove') {
        await submitRevision(
          request(),
          revision('cafe', place('Cafe', { place_type: 'restaurant' })),
          { render: false },
        );
        await enqueue(page);
      }
      return listed;
    });
    await run(deps);
    expect((await find()).step).toBe('done');
    expect(await waitingKeys()).toContain(key);
    await renderQueued(request());
    expect(await html('/cafe')).toContain('<h1>Cafe</h1>');
  });

  it('do not keep a run busy that can take none of them', async () => {
    await smallSite();
    await start();
    await run(request(), { limit: 0 });
    // The Worker from before migration 0030 doesn't know the mark.
    await env.DB.prepare('UPDATE render_queue SET attempts = 1, retry_at = ?')
      .bind(Date.now() + 300_000)
      .run();
    let reads = 0;
    const clock = () => {
      if (++reads > 50) throw new Error('it never stops');
      return 0;
    };
    expect(await run(request(), { time: 1, clock })).toBe(true);
    expect((await find()).step).toBe('pages');
  });
});

describe('a job without what it needs', () => {
  const schedule = async (cron: string, bindings: object = env) => {
    const controller = createScheduledController({ cron });
    await worker.scheduled?.(controller, bindings as never, createExecutionContext());
  };

  it('does the rest of the hourly work if the rebuild fails', async () => {
    await start();
    await enqueue({ key: 'html/index.html', target: { kind: 'home' } });
    vi.spyOn(D1SiteRebuild.prototype, 'advance').mockRejectedValue(new Error('D1 is down'));
    vi.spyOn(R2HtmlStore.prototype, 'list').mockRejectedValue(new Error('R2 is down'));
    await schedule('17 * * * *');
    expect(await html('/index')).toBeDefined();
    expect(errors.flat().join()).toMatch(/is down/);
  });

  it('waits if it cannot read which stylesheet the site has', async () => {
    await smallSite();
    const before = await everyPage();
    let status = 500;
    const ASSETS = { fetch: async () => Response.json(NEW_DESIGN, { status }) };
    const bindings = { ...env, ASSETS };
    await start();
    await schedule(REBUILD_CRON, bindings);
    expect((await find()).step).toBe('queue');
    expect(await everyPage()).toEqual(before);
    expect(errors.flat().join()).toContain('stylesheet');
    // The button says so too, and starts nothing.
    const root = await signedIn('admin');
    const { run: current } = await find();
    const options = { visitor: root, bindings: bindings as unknown as typeof env };
    const answer = await postForm(PATH, { run: current }, options);
    expect(answer.status).toBe(503);
    expect(await answer.text()).toContain('nothing happened');
    expect((await find()).run).toBe(current);
    status = 200;
    await schedule(REBUILD_CRON, bindings);
    expect((await find()).step).toBe('done');
    expect(await html('/inn')).toContain('theme-new.css');
  });
});
