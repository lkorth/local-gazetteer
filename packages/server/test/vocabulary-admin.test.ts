import { env } from 'cloudflare:workers';
import type { EntryData, Vocabulary } from '@local-gazetteer/core';
import { DEFAULT_VOCABULARY, findEntry, withEntry } from '@local-gazetteer/core';
import { testVocabulary } from '@local-gazetteer/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublishDeps } from '../src/index.js';
import {
  D1PageRepository,
  D1RenderQueue,
  D1VocabularyRepository,
  R2HtmlStore,
  VocabularyConflictError,
  addEntries,
  moveEntry,
  rebuildAll,
  renderQueued,
  retireEntry,
  saveEntry,
  submitRevision,
} from '../src/index.js';
import type { VocabularyDeps } from '../src/index.js';
import { pagesNaming } from '../src/vocabulary-admin.js';
import { admin, makeDeps, revision, source } from './helpers.js';
import type { Visitor } from './http.js';
import { get, postForm, signedIn } from './http.js';

const repo = () => new D1VocabularyRepository(env.DB);
const BASE = '/admin/vocabulary';

afterEach(() => vi.restoreAllMocks());

const place = (title: string, type: string, extra: Record<string, string> = {}, body = '') =>
  source({ title, type: 'place', place_type: type, ...extra }, body);

async function publish(pages: Record<string, string>) {
  const publishDeps = makeDeps({
    vocabulary: await repo().load(),
    newId: () => crypto.randomUUID(),
  });
  for (const [slug, text] of Object.entries(pages)) {
    const result = await submitRevision(publishDeps, revision(slug, text));
    if (!result.ok) throw new Error(result.errors.join());
  }
}

async function deps(overrides: Partial<PublishDeps> = {}): Promise<VocabularyDeps> {
  const { vocabulary, version } = await repo().loadForChange();
  const publishDeps = makeDeps({ vocabulary, newId: () => crypto.randomUUID(), ...overrides });
  return { publish: publishDeps, vocabulary: repo(), version };
}

let tick = 0;
const change = () => ({
  actorId: admin.id,
  now: new Date(Date.parse('2026-06-01T00:00:00.000Z') + ++tick * 1000),
  newId: () => crypto.randomUUID(),
});

async function found(slug: string) {
  const result = findEntry(await repo().load(), slug);
  if (!result) throw new Error(`no entry ${slug}`);
  const version = (await repo().version(result.entry)) ?? '';
  return { ...result, version };
}

async function retire(slug: string, replacement: string | null) {
  const { version, ...entry } = await found(slug);
  await retireEntry(await deps(), entry, replacement, version, change());
}

async function save(
  slug: string,
  fields: Pick<Partial<EntryData>, 'name' | 'group' | 'schemaType' | 'symbol'>,
) {
  const before = await found(slug);
  const entry = { ...before.entry, ...fields };
  await saveEntry(await deps(), before, entry, before.version, change());
}

const drain = async () => renderQueued((await deps()).publish);
const queue = () => new D1RenderQueue(env.DB);
const waitingPages = () => queue().count(new Date());
const html = async (path: string) =>
  (await new R2HtmlStore(env.CONTENT).get(`html${path}.html`))?.html;

async function audit(): Promise<{ action: string; target: string; detail: string | null }[]> {
  const { results } = await env.DB.prepare(
    'SELECT action, target, detail FROM audit_log ORDER BY rowid',
  ).all<{ action: string; target: string; detail: string | null }>();
  return results;
}

/** Every stored page, to compare one way of making the site with another. */
async function site(): Promise<Record<string, string>> {
  const store = new R2HtmlStore(env.CONTENT);
  const out: Record<string, string> = {};
  for (const { key } of await store.list('html/')) {
    const page = await store.get(key);
    if (page) out[key] = `${page.redirect ?? ''}|${page.html}`;
  }
  return out;
}

describe('the vocabulary in D1 after a change', () => {
  it('matches the change that core makes, for each kind of change', async () => {
    const steps: (() => Promise<void>)[] = [
      async () =>
        addEntries(
          await deps(),
          [
            { kind: 'group', slug: 'shops', name: 'Shop' },
            { kind: 'place-type', slug: 'cafe', name: 'Café', group: 'shops', terms: ['tea'] },
          ],
          change(),
        ),
      () => save('types/cafe', { name: 'Coffee house', group: 'food-and-drink' }),
      async () => {
        const { entry } = await found('types/cafe');
        await moveEntry(await deps(), entry, 'up', change());
      },
      () => retire('types/restaurant', 'cafe'),
      () => retire('types/cafe', 'park'),
      () => save('types/restaurant', {}),
      () => retire('types/cafe', null),
      () => retire('types/shops', 'food-and-drink'),
      () => retire('areas/old-town', 'riverside'),
      () => save('areas/old-town', {}),
    ];
    // The plan and the queue come from the change in memory, so D1 must agree with it.
    const apply = vi.spyOn(D1VocabularyRepository.prototype, 'apply');
    for (const step of steps) await step();
    expect(apply).toHaveBeenCalledTimes(steps.length);

    const v = await repo().load();
    expect(v.areas.map((a) => a.slug)).toEqual(['riverside', 'old-town']);
    expect(v.placeTypes.map((t) => t.slug)).toEqual(['park', 'restaurant']);
    expect(v.retired?.map((e) => [e.slug, e.replacement])).toEqual([
      ['shops', 'food-and-drink'],
      ['cafe', undefined],
    ]);
    // Swap and restore keep every position distinct among the active entries.
    const { results } = await env.DB.prepare(
      "SELECT kind, position FROM vocabulary WHERE status = 'active' GROUP BY kind, position HAVING COUNT(*) > 1",
    ).all();
    expect(results).toEqual([]);
  });

  it('is recorded in the audit log with the old and the new value', async () => {
    await save('types/park', { name: 'Green' });
    await retire('types/park', 'restaurant');
    await save('types/park', {});
    expect(await audit()).toEqual([
      { action: 'vocabulary.change', target: 'types/park', detail: '{"name":["Park","Green"]}' },
      { action: 'vocabulary.retire', target: 'types/park', detail: '{"replacement":"restaurant"}' },
      { action: 'vocabulary.restore', target: 'types/park', detail: '{}' },
    ]);
  });

  it('does not change when the entry changed since the admin saw it', async () => {
    const stale = await found('types/park');
    await save('types/park', { name: 'Green' });
    const mine = { ...stale.entry, name: 'Mine' };
    await env.DB.exec('DELETE FROM render_queue');
    await expect(
      saveEntry(await deps(), stale, mine, stale.version, change()),
    ).rejects.toBeInstanceOf(VocabularyConflictError);
    await expect(
      retireEntry(await deps(), stale, null, stale.version, change()),
    ).rejects.toBeInstanceOf(VocabularyConflictError);
    expect((await found('types/park')).entry.name).toBe('Green');
    expect(await audit()).toHaveLength(1);
    expect(await waitingPages()).toBe(0);
  });

  it('gives two changes in one millisecond different versions', async () => {
    const at = change();
    const first = await found('types/park');
    await saveEntry(await deps(), first, { ...first.entry, name: 'A' }, first.version, at);
    const second = await found('types/park');
    await saveEntry(await deps(), second, { ...second.entry, name: 'B' }, second.version, at);
    const third = await found('types/park');
    await saveEntry(await deps(), third, { ...third.entry, name: 'C' }, third.version, at);
    const versions = [first, second, third, await found('types/park')].map((e) => e.version);
    expect(new Set(versions).size).toBe(4);
  });

  it('does not change when another entry changed since the vocabulary was read', async () => {
    const bar = { kind: 'place-type', slug: 'bar', name: 'Bar', group: 'food-and-drink' } as const;
    await addEntries(await deps(), [bar], change());
    const stale = await deps();
    const { entry, version } = await found('types/bar');
    // This change makes "bar" a replacement, which the stale plan does not know.
    await retire('types/restaurant', 'bar');
    const area = await found('areas/riverside');
    for (const attempt of [
      () => retireEntry(stale, { entry }, null, version, change()),
      () => moveEntry(stale, area.entry, 'up', change()),
      () => addEntries(stale, [{ kind: 'area', slug: 'x', name: 'X' }], change()),
    ])
      await expect(attempt()).rejects.toBeInstanceOf(VocabularyConflictError);
    const { retired, areas } = await repo().load();
    expect(retired?.map((e) => [e.slug, e.replacement])).toEqual([['restaurant', 'bar']]);
    expect(areas).toEqual(testVocabulary.areas);
  });
});

describe('the rules of the table', () => {
  const run = (sql: string) => env.DB.prepare(sql).run();

  it('keep every replacement active and of the same kind', async () => {
    await expect(
      run(
        `UPDATE vocabulary SET status = 'retired', replacement = 'food-and-drink' WHERE slug = 'park'`,
      ),
    ).rejects.toThrow(/active entry of the same kind/);
    await expect(
      run(`INSERT INTO vocabulary (kind, slug, name, position, status, replacement, created_at, updated_at)
           VALUES ('area', 'x', 'X', 9, 'retired', 'nowhere', '', '')`),
    ).rejects.toThrow(/active entry of the same kind/);
    await retire('types/park', 'restaurant');
    await expect(
      run(`UPDATE vocabulary SET status = 'retired' WHERE slug = 'restaurant'`),
    ).rejects.toThrow(/replaces others cannot retire/);
  });
});

describe('pages after a change', () => {
  const PAGES = {
    diner: place(
      'Diner',
      'restaurant',
      { area: 'old-town', tags: '[breakfast]', address: '{ street: 12 Hill Street }' },
      'By [[elm-park]].',
    ),
    'elm-park': place('Elm Park', 'park', { area: 'riverside' }, 'A [[types/restaurant]] is near.'),
    'types/restaurant': source(
      { title: 'Restaurant', type: 'description', tags: '[dogs]', summary: 'Eat.' },
      'See [[elm-park]].',
    ),
    'areas/old-town': source({ title: 'Old Town', type: 'description' }, 'Old.'),
    fair: source({ title: 'Fair', type: 'event', event_categories: '[festival, meeting]' }),
    'events/festival': source({ title: 'Festival', type: 'description' }, 'Fun.'),
  };

  // Each case makes its earlier changes, then compares the pages after the last one.
  it.each<[string, (() => Promise<void>)[]]>([
    ['a new name', [() => save('types/restaurant', { name: 'Eatery' })]],
    ['a new name of a group', [() => save('types/food-and-drink', { name: 'Food' })]],
    ['another group', [() => save('types/restaurant', { group: 'parks-and-outdoors' })]],
    ['a new name of an area', [() => save('areas/old-town', { name: 'Old Quarter' })]],
    ['a new name of an event category', [() => save('events/festival', { name: 'Fete' })]],
    ['an event category replaced', [() => retire('events/festival', 'meeting')]],
    [
      'an event category whose replacement is gone too',
      [() => retire('events/festival', 'meeting'), () => retire('events/meeting', null)],
    ],
    [
      'an event category back in use',
      [() => retire('events/festival', 'meeting'), () => save('events/festival', {})],
    ],
    [
      'a new Schema.org type of a replacement',
      [
        () => retire('types/park', 'restaurant'),
        () => save('types/restaurant', { schemaType: 'Restaurant' }),
      ],
    ],
    ['an event category gone', [() => retire('events/festival', null)]],
    ['a new Schema.org type', [() => save('types/park', { schemaType: 'Playground' })]],
    ['a new symbol of a place type', [() => save('types/park', { symbol: 'water' })]],
    ['a new symbol of a group', [() => save('types/food-and-drink', { symbol: 'cafe' })]],
    [
      'a new symbol of a replacement',
      [
        () => retire('types/park', 'restaurant'),
        () => save('types/restaurant', { symbol: 'restaurant' }),
      ],
    ],
    ['a retirement with a replacement', [() => retire('types/restaurant', 'park')]],
    ['a retirement with none', [() => retire('types/restaurant', null)]],
    [
      'a retirement of the replacement',
      [() => retire('areas/old-town', 'riverside'), () => retire('areas/riverside', null)],
    ],
    [
      'a return to use',
      [() => retire('types/restaurant', 'park'), () => save('types/restaurant', {})],
    ],
    [
      'the first area',
      [
        () => retire('areas/old-town', null),
        () => retire('areas/riverside', null),
        () => save('areas/old-town', {}),
      ],
    ],
  ])('are the same as after a full rebuild: %s', async (_, steps) => {
    await publish(PAGES);
    for (const step of steps) {
      await step();
      expect(await drain()).toBe(0);
    }
    const after = await site();
    await rebuildAll((await deps()).publish);
    expect(after).toEqual(await site());
  });

  it('show the new name, also as the title of the description page', async () => {
    await publish(PAGES);
    await save('types/restaurant', { name: 'Eatery' });
    await drain();
    expect(await html('/diner')).toContain('<a href="/types/restaurant">Eatery</a>');
    expect(await html('/elm-park')).toContain('>Eatery</a> is near');
    expect((await new D1PageRepository(env.DB).getPage('types/restaurant'))?.title).toBe('Eatery');
  });

  it('show a new symbol, which the audit log records and a return to use keeps', async () => {
    await publish(PAGES);
    await save('types/restaurant', { symbol: 'cafe' });
    await drain();
    expect(await html('/diner')).toContain('symbol--cafe');
    const details = (await audit()).map((row) => row.detail ?? '');
    expect(details.some((d) => d.includes('"symbol":[null,"cafe"]'))).toBe(true);
    await retire('types/restaurant', 'park');
    await save('types/restaurant', {});
    expect((await found('types/restaurant')).entry.symbol).toBe('cafe');
  });

  it('count under the replacement, and the old address redirects until the entry is back', async () => {
    await publish(PAGES);
    expect((await get('/types/restaurant')).status).toBe(200);
    await retire('types/restaurant', 'park');
    await drain();
    // The test purger records tags, so delete the edge copy as the real one does.
    await caches.default.delete('https://anytown.example/types/restaurant');

    const old = await get('/types/restaurant?x=1');
    expect(old.status).toBe(301);
    expect(old.headers.get('location')).toBe('/types/park?x=1');
    expect(old.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
    expect(old.headers.get('cache-tag')).toBeNull();
    expect((await get('/types/restaurant')).status).toBe(301);

    const listing = await html('/types/park');
    expect(listing).toContain('<a href="/diner">Diner</a>');
    expect(await html('/diner')).toContain('<a href="/types/park">Park</a>');
    // The description page is out of reach, so no list links to it.
    expect(await html('/tags/dogs')).toBeUndefined();
    expect(await html('/recent')).not.toContain('Restaurant');
    expect(await html('/elm-park')).not.toContain('>Restaurant<');

    await save('types/restaurant', {});
    await drain();
    await caches.default.delete('https://anytown.example/types/restaurant');
    const back = await get('/types/restaurant');
    expect(back.status).toBe(200);
    expect(await back.text()).toContain('Eat.');
  });

  it('count backlinks of a retired entry for its replacement', async () => {
    await publish({
      ...PAGES,
      'types/park': source({ title: 'Park', type: 'description' }, 'Green.'),
      story: source({ title: 'A Story', type: 'topic' }, '[[types/park]] and [[types/restaurant]]'),
    });
    await retire('types/restaurant', 'park');
    await drain();
    const listing = (await html('/types/park')) ?? '';
    const backlinks = listing.slice(listing.indexOf('Pages that link here'));
    expect(backlinks.match(/A Story/g)).toHaveLength(1);
    expect(backlinks).toContain('Elm Park');
  });

  it('leave the other place types of a page when its primary one retires', async () => {
    await publish({ inn: place('Inn', 'park', { other_place_types: '[restaurant]' }) });
    await retire('types/park', null);
    await drain();
    expect(await html('/inn')).toContain('<span><a href="/types/restaurant">Restaurant</a></span>');
    expect(await html('/types/restaurant')).toContain('Inn');
    expect(await html('/types/park')).toBeUndefined();
    await save('types/park', {});
    await drain();
    expect(await html('/inn')).toContain('<span>also <a href="/types/restaurant">');
    expect(await html('/types/park')).toContain('Inn');
  });

  it('count a page once when its two types become one', async () => {
    const others = { other_place_types: '[restaurant]' };
    await publish({ inn: place('Inn', 'park', others) });
    expect(await html('/inn')).toContain('also <a href="/types/restaurant">');
    await retire('types/restaurant', 'park');
    await drain();
    expect(await html('/inn')).not.toContain('also');
    expect((await html('/types/park'))?.split('href="/inn"')).toHaveLength(2);
    const pages = await new D1PageRepository(env.DB).listPages();
    expect(pagesNaming(pages).get('types/restaurant')).toBe(1);
  });

  it('do not list the replacement among its own backlinks', async () => {
    await publish({
      ...PAGES,
      'types/park': source({ title: 'Park', type: 'description' }, 'Not a [[types/restaurant]].'),
    });
    await retire('types/restaurant', 'park');
    await drain();
    const listing = (await html('/types/park')) ?? '';
    const backlinks = listing.slice(listing.indexOf('Pages that link here'));
    expect(backlinks).toContain('Elm Park');
    expect(backlinks).not.toContain('>Park</a>');
  });

  it('that name a retired entry can still be edited, restored and published', async () => {
    await publish(PAGES);
    await retire('areas/old-town', 'riverside');
    const { publish: publishDeps } = await deps();
    const text = place('Diner', 'restaurant', { area: 'old-town' }, 'New text.');
    const result = await submitRevision(publishDeps, revision('diner', text));
    expect(result.ok).toBe(true);
    expect(await html('/areas/riverside')).toContain('>Diner</a>');
    const description = source({ title: 'Old Town', type: 'description' }, 'Newer.');
    expect(
      await submitRevision(publishDeps, revision('areas/old-town', description)),
    ).toMatchObject({
      ok: false,
      errors: ['"Old Town" is no longer in use, so its page can’t change'],
    });
  });

  it('render again when an entry that they link to is added', async () => {
    await publish({ story: source({ title: 'Story', type: 'topic' }, 'A [[types/cafe]].') });
    expect(await html('/story')).toContain('A types/cafe.');
    const cafe = {
      kind: 'place-type',
      slug: 'cafe',
      name: 'Café',
      group: 'food-and-drink',
    } as const;
    await addEntries(await deps(), [cafe], change());
    await drain();
    expect(await html('/story')).toContain('<a href="/types/cafe" class="wikilink">Café</a>');
  });
});

describe('the render queue', () => {
  const many = () =>
    Object.fromEntries(['a', 'b', 'c', 'd'].map((s) => [s, place(`Page ${s}`, 'park')]));

  it('renders in parts, listings first, and says how many pages wait', async () => {
    await publish(many());
    await save('types/park', { name: 'Green' });
    const waiting = await waitingPages();
    expect(await renderQueued((await deps()).publish, { limit: 5 })).toBe(waiting - 5);
    expect(await html('/types/park')).toContain('<h1>Greens</h1>');
    expect(await html('/d')).toContain('>Park</a>');
    expect(await renderQueued((await deps()).publish)).toBe(0);
    expect(await html('/d')).toContain('>Green</a>');
    expect(await drain()).toBe(0);
  });

  it('keeps the pages when a render fails, so the next request continues', async () => {
    await publish(many());
    await save('types/park', { name: 'Green' });
    const waiting = await waitingPages();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = await deps();
    vi.spyOn(broken.publish.html, 'put').mockRejectedValue(new Error('R2 is down'));
    expect(await renderQueued(broken.publish)).toBe(waiting);
    expect(error).toHaveBeenCalled();
    expect(await drain()).toBe(0);
  });

  it('keeps a page that a newer change asked for during the render', async () => {
    await publish({ a: place('Page a', 'park') });
    await save('types/park', { name: 'Green' });
    const first = await queue().take(100, new Date());
    await save('types/park', { name: 'Greener' });
    await queue().settle(
      first.version,
      first.targets.map((t) => t.key),
    );
    expect(await waitingPages()).toBe(first.targets.length);
  });
});

describe('search after a retirement', () => {
  it('finds pages of the retired area under its replacement, and no retired description', async () => {
    await publish({
      diner: place('Pancake Diner', 'restaurant', { area: 'old-town' }),
      'areas/old-town': source({ title: 'Old Town', type: 'description' }, 'Pancake streets.'),
    });
    await retire('areas/old-town', 'riverside');
    for (const area of ['riverside', 'old-town']) {
      const out = await (await get(`/search?q=pancake&area=${area}`)).text();
      expect(out).toContain('One page matches');
      expect(out).toContain('Place · Riverside');
      expect(out).toContain('<option value="riverside" selected>');
    }
    const all = await (await get('/search?q=pancake')).text();
    expect(all).not.toContain('Old Town');
  });
});

describe('the admin pages', () => {
  const post = (path: string, form: Record<string, string>, visitor: Visitor | null) =>
    postForm(`${BASE}${path}`, form, { visitor });

  it('are only for admins', async () => {
    const signedOut = await get(BASE);
    expect(signedOut.status).toBe(303);
    expect(signedOut.headers.get('location')).toBe('/login?next=%2Fadmin%2Fvocabulary');
    for (const level of ['trusted', 'moderator'] as const) {
      const visitor = await signedIn(level);
      for (const path of [
        '',
        '/defaults',
        '/new/event-category',
        '/types/park',
        '/events/festival',
      ])
        expect((await get(`${BASE}${path}`, { visitor })).status, `${level} ${path}`).toBe(403);
      for (const path of [
        '/move',
        '/defaults',
        '/new/area',
        '/new/event-category',
        '/types/park',
        '/types/park/retire',
        '/events/festival/retire',
      ])
        expect((await post(path, { name: 'X' }, visitor)).status, `${level} ${path}`).toBe(403);
    }
    expect(await repo().load()).toEqual(testVocabulary);
  });

  it('add an entry, and show it where it is in the list', async () => {
    const visitor = await signedIn('admin');
    expect(await (await get(`${BASE}/new/area`, { visitor })).text()).toContain(
      'Add a neighborhood',
    );
    const response = await post('/new/area', { name: 'North Hill' }, visitor);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`${BASE}#areas/north-hill`);
    const overview = await get(BASE, { visitor });
    expect(overview.headers.get('cache-control')).toBe('no-store');
    expect(await overview.text()).toContain('<li id="areas/north-hill">');
    const { results } = await env.DB.prepare('SELECT actor_id FROM audit_log').all();
    expect(results).toEqual([{ actor_id: visitor.id }]);
  });

  it('show how many places each group has', async () => {
    await publish({ inn: place('Inn', 'park') });
    const visitor = await signedIn('admin');
    const overview = await (await get(BASE, { visitor })).text();
    const row = overview.split('<li id="types/parks-and-outdoors">')[1]!.split('</div>')[0];
    expect(row).toContain('<span class="count">1 place</span>');
  });

  it('keep the text of a form with a problem', async () => {
    const visitor = await signedIn('admin');
    const taken = await post('/new/group', { name: 'Kept', slug: 'park' }, visitor);
    expect(taken.status).toBe(422);
    expect(await taken.text()).toContain('value="Kept"');
    for (const [path, form] of [
      ['/new/group', { name: 'Kept' }],
      ['/types/park', { name: 'Kept' }],
    ] as const) {
      const signedOut = await post(path, form, null);
      expect(signedOut.status).toBe(401);
      expect(await signedOut.text()).toContain('value="Kept"');
      const stale = await post(path, { ...form, csrf: 'old' }, visitor);
      expect(stale.status).toBe(403);
      expect(await stale.text()).toContain('value="Kept"');
    }
    expect(await repo().load()).toEqual(testVocabulary);
  });

  it('rename an entry, and the site shows the new name at once', async () => {
    await publish({ 'elm-park': place('Elm Park', 'park') });
    expect(await (await get('/elm-park')).text()).toContain('>Park</a>');
    const visitor = await signedIn('admin');
    const { version } = await found('types/park');
    const form = { name: 'Green', group: 'parks-and-outdoors', version };
    expect(await (await get(`${BASE}/types/park`, { visitor })).text()).toContain(
      `name="version" value="${version}"`,
    );
    expect((await post('/types/park', form, visitor)).status).toBe(303);
    expect(await (await get('/elm-park')).text()).toContain('>Green</a>');

    // The same form again starts from an old version.
    const stale = await post('/types/park', { ...form, name: 'Mine' }, visitor);
    expect(stale.status).toBe(409);
    const out = await stale.text();
    expect(out).toContain('value="Mine"');
    const current = await found('types/park');
    expect(out).toContain(`value="${current.version}"`);
    const again = { ...form, name: 'Mine', version: current.version };
    expect((await post('/types/park', again, visitor)).status).toBe(303);
    const bad = await post(
      '/types/park',
      { ...again, name: '', version: (await found('types/park')).version },
      visitor,
    );
    expect(bad.status).toBe(422);
  });

  it('retire an entry after an explicit choice, and use it again', async () => {
    await publish({ 'elm-park': place('Elm Park', 'park') });
    const visitor = await signedIn('admin');
    const send = async (replacement: string, version?: string) =>
      post(
        '/types/park/retire',
        { replacement, version: version ?? (await found('types/park')).version },
        visitor,
      );
    for (const unusable of ['', 'food-and-drink']) {
      const response = await send(unusable);
      expect(response.status).toBe(422);
      expect(await response.text()).toMatch(/<select id="v-replacement"[^>]* aria-invalid="true"/);
    }
    expect((await send('restaurant', 'old')).status).toBe(409);
    expect((await post('/types/park/retire', { replacement: 'restaurant' }, null)).status).toBe(
      401,
    );
    expect((await send('restaurant')).status).toBe(303);
    expect((await get('/types/park')).headers.get('location')).toBe('/types/restaurant');
    expect(await (await get('/edit/elm-park', { visitor })).text()).toContain(
      '<option value="park" selected>Park (not in use, shown as Restaurant)</option>',
    );
    expect((await send('none!')).status).toBe(303);
    expect((await get('/types/park')).status).toBe(404);
    const form = { name: 'Park', group: 'parks-and-outdoors' };
    const { version } = await found('types/park');
    expect((await post('/types/park', { ...form, version }, visitor)).status).toBe(303);
    expect((await get('/types/park')).status).toBe(200);
  });

  it('keep the version of a retire form after a problem that is no conflict', async () => {
    const visitor = await signedIn('admin');
    const { version } = await found('types/park');
    await save('types/park', { name: 'Green' });
    const form = { replacement: 'restaurant', version };
    for (const [fields, sender, status] of [
      [form, null, 401],
      [{ ...form, csrf: 'old' }, visitor, 403],
    ] as const) {
      const response = await post('/types/park/retire', fields, sender);
      expect(response.status).toBe(status);
      expect(await response.text()).toContain(`name="version" value="${version}"`);
    }
    expect((await post('/types/park/retire', form, visitor)).status).toBe(409);
  });

  it('recover from a change that lands during the save', async () => {
    const visitor = await signedIn('admin');
    const { version } = await found('types/park');
    const apply = D1VocabularyRepository.prototype.apply;
    const spy = vi.spyOn(D1VocabularyRepository.prototype, 'apply');
    spy.mockImplementationOnce(async function (this: D1VocabularyRepository, ...args) {
      await save('types/park', { name: 'Theirs' });
      return apply.apply(this, args);
    });
    const form = { name: 'Mine', group: 'parks-and-outdoors' };
    const response = await post('/types/park', { ...form, version }, visitor);
    expect(response.status).toBe(409);
    const current = await found('types/park');
    expect(current.entry.name).toBe('Theirs');
    const out = await response.text();
    expect(out).toContain('value="Mine"');
    expect(out).toContain(`name="version" value="${current.version}"`);
    const again = await post('/types/park', { ...form, version: current.version }, visitor);
    expect(again.status).toBe(303);
  });

  it('refuse a suspended admin', async () => {
    // The last active admin cannot be suspended.
    await signedIn('admin', { id: 'u-other-admin' });
    const visitor = await signedIn('admin', { status: 'suspended' });
    expect((await get(BASE, { visitor })).status).toBe(303);
    expect((await post('/new/area', { name: 'X' }, visitor)).status).toBe(401);
    expect(await repo().load()).toEqual(testVocabulary);
  });

  it('move entries, and ignore a move that makes no sense', async () => {
    const visitor = await signedIn('admin');
    const areas = async () => (await repo().load()).areas.map((a) => a.slug);
    const moved = await post('/move', { move: 'up areas/riverside' }, visitor);
    expect(moved.headers.get('location')).toBe(`${BASE}#areas/riverside`);
    expect(await areas()).toEqual(['riverside', 'old-town']);
    for (const move of ['up areas/riverside', 'up areas/nowhere', 'left areas/old-town', ''])
      expect((await post('/move', { move }, visitor)).status).toBe(303);
    await post('/move', { move: 'up areas/old-town', csrf: 'old' }, visitor);
    await post('/move', { move: 'up areas/old-town' }, null);
    expect(await areas()).toEqual(['riverside', 'old-town']);
  });

  it('add the engine defaults that the admin picks', async () => {
    const visitor = await signedIn('admin');
    expect(await (await get(`${BASE}/defaults`, { visitor })).text()).toContain('value="library"');
    const alone = await post('/defaults', { slug: 'library' }, visitor);
    expect(alone.status).toBe(422);
    expect(await alone.text()).toContain('value="library" checked');
    expect((await post('/defaults', { slug: 'bar', csrf: 'old' }, visitor)).status).toBe(403);
    expect((await post('/defaults', { slug: 'bar' }, visitor)).status).toBe(303);
    const bar = DEFAULT_VOCABULARY.placeTypes.find((t) => t.slug === 'bar');
    expect((await repo().load()).placeTypes).toContainEqual(bar);
  });

  it('continue the renders that wait', async () => {
    await publish({ 'elm-park': place('Elm Park', 'park') });
    await save('types/park', { name: 'Green' });
    const visitor = await signedIn('admin');
    expect(await (await get(BASE, { visitor })).text()).toContain('still show the old version');
    await post('/render', { csrf: 'old' }, visitor);
    expect(await waitingPages()).toBeGreaterThan(0);
    expect((await post('/render', {}, visitor)).status).toBe(303);
    expect(await waitingPages()).toBe(0);
  });

  it('show a conflict when the database refuses a change', async () => {
    const visitor = await signedIn('admin');
    const { version } = await found('types/park');
    vi.spyOn(D1VocabularyRepository.prototype, 'apply').mockRejectedValue(
      new VocabularyConflictError(),
    );
    const fields = { name: 'Green', group: 'parks-and-outdoors', version };
    for (const [path, form] of [
      ['/new/area', { name: 'X' }],
      ['/defaults', { slug: 'bar' }],
      ['/types/park', fields],
      ['/types/park/retire', { replacement: 'restaurant', version }],
    ] as const)
      expect((await post(path, form, visitor)).status, path).toBe(409);
  });

  it('answer 404 for an unknown entry', async () => {
    const visitor = await signedIn('admin');
    for (const path of ['/types/nowhere', '/areas/park', '/tags/x', '/new/word'])
      expect((await get(`${BASE}${path}`, { visitor })).status).toBe(404);
    for (const path of ['/types/nowhere', '/types/nowhere/retire'])
      expect((await post(path, { name: 'X' }, visitor)).status).toBe(404);
  });
});

describe('a listing with no pages', () => {
  it('answers 404 with a link to write its description', async () => {
    const response = await get('/types/food-and-drink');
    expect(response.status).toBe(404);
    const out = await response.text();
    expect(out).toContain('<h1>Food and drink</h1>');
    expect(out).toContain('href="/edit/types/food-and-drink"');
    expect(await (await get('/areas/old-town')).text()).toContain('<h1>Old Town</h1>');
    expect(await (await get('/types/nowhere')).text()).toContain('Page not found');
  });
});

describe('withEntry and D1', () => {
  it('put a new entry in the same place', async () => {
    const bar = {
      kind: 'place-type',
      slug: 'bar',
      name: 'Bar',
      group: 'food-and-drink',
      terms: [],
    } as const;
    const expected: Vocabulary = withEntry(testVocabulary, bar);
    await addEntries(await deps(), [bar], change());
    expect(await repo().load()).toEqual(expected);
  });
});
