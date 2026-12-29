import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { DEFAULT_VOCABULARY } from '@local-gazetteer/core';
import { testConfig, testVocabulary } from '@local-gazetteer/core/testing';
import { describe, expect, it } from 'vitest';
import {
  D1VocabularyRepository,
  bootstrapInstance,
  R2HtmlStore,
  rebuildAll,
  renderTarget,
  submitRevision,
} from '../src/index.js';
import { makeDeps, revision, source } from './helpers.js';
import { get, postForm, signedIn } from './http.js';

const repo = () => new D1VocabularyRepository(env.DB);
const NOW = new Date('2026-01-01T00:00:00.000Z');

function ids(prefix: string) {
  let n = 0;
  return () => `${prefix}-${++n}`;
}

/** A freshly migrated database, as before a bootstrap. Entries cannot be deleted. */
async function emptyVocabulary() {
  await reset();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
}

async function auditActions(): Promise<string[]> {
  const { results } = await env.DB.prepare(
    'SELECT action, target FROM audit_log ORDER BY created_at, target',
  ).all<{ action: string; target: string }>();
  return results.map((r) => `${r.action} ${r.target}`);
}

describe('the vocabulary table', () => {
  it('gives back what was added, in order, with search words', async () => {
    expect(await repo().load()).toEqual(testVocabulary);
  });

  it('loads only active entries', async () => {
    await env.DB.prepare(
      `UPDATE vocabulary SET status = 'retired', replacement = 'restaurant' WHERE slug = 'park'`,
    ).run();
    expect((await repo().load()).placeTypes.map((t) => t.slug)).toEqual(['restaurant']);
  });

  it('refuses a slug that names a group and a place type, since both use /types/', async () => {
    const clash = {
      areas: [],
      eventCategories: [],
      tags: [],
      groups: [],
      placeTypes: [{ slug: 'food-and-drink', name: 'Snack', group: 'food-and-drink', terms: [] }],
    };
    await expect(
      repo().add(clash, { actorId: 'system', now: NOW, newId: ids('a') }),
    ).rejects.toThrow(/UNIQUE/);
  });

  it('adds nothing if one entry fails', async () => {
    await emptyVocabulary();
    const twice = {
      areas: [],
      eventCategories: [],
      tags: [],
      groups: [testVocabulary.groups[0]!, testVocabulary.groups[0]!],
      placeTypes: [],
    };
    await expect(
      repo().add(twice, { actorId: 'system', now: NOW, newId: ids('a') }),
    ).rejects.toThrow();
    expect(await repo().isEmpty()).toBe(true);
    expect(await auditActions()).toEqual([]);
  });

  it('needs a group on a place type and on nothing else', async () => {
    const insert = (kind: string, parent: string | null) =>
      env.DB.prepare(
        `INSERT INTO vocabulary (kind, slug, name, parent, position, created_at, updated_at)
         VALUES (?, 'x', 'X', ?, 0, '', '')`,
      )
        .bind(kind, parent)
        .run();
    await expect(insert('place-type', null)).rejects.toThrow(/CHECK/);
    await expect(insert('group', 'food-and-drink')).rejects.toThrow(/CHECK/);
  });

  it('keeps a replacement only on a retired entry', async () => {
    await expect(
      env.DB.prepare(`UPDATE vocabulary SET replacement = 'restaurant' WHERE slug = 'park'`).run(),
    ).rejects.toThrow(/CHECK/);
  });

  it('never deletes an entry or changes its slug', async () => {
    await expect(env.DB.exec(`DELETE FROM vocabulary WHERE slug = 'park'`)).rejects.toThrow(
      /retired, never deleted/,
    );
    await expect(
      env.DB.prepare(`UPDATE vocabulary SET slug = 'parks' WHERE slug = 'park'`).run(),
    ).rejects.toThrow(/never change/);
    await env.DB.prepare(`UPDATE vocabulary SET name = 'Green' WHERE slug = 'park'`).run();
  });

  it('refuses slugs and names that core would refuse', async () => {
    const insert = (slug: string, name: string) =>
      env.DB.prepare(
        `INSERT INTO vocabulary (kind, slug, name, position, created_at, updated_at)
         VALUES ('group', ?, ?, 0, '', '')`,
      )
        .bind(slug, name)
        .run();
    for (const slug of ['Bad', 'a/b', '-a', 'a-', 'a--b', ' ', 'x'.repeat(101)])
      await expect(insert(slug, 'Name'), slug).rejects.toThrow(/CHECK/);
    await expect(insert('fine', ' Name')).rejects.toThrow(/CHECK/);
    await insert('fine-2', 'Name');
  });

  it('allows proposed and rejected only for tags', async () => {
    await expect(
      env.DB.prepare(`UPDATE vocabulary SET status = 'proposed' WHERE slug = 'park'`).run(),
    ).rejects.toThrow(/CHECK/);
  });

  it('keeps every active place type in an active group', async () => {
    const add = (parent: string) =>
      env.DB.prepare(
        `INSERT INTO vocabulary (kind, slug, name, parent, position, created_at, updated_at)
         VALUES ('place-type', 'kiosk', 'Kiosk', ?, 0, '', '')`,
      )
        .bind(parent)
        .run();
    await expect(add('nowhere')).rejects.toThrow(/needs an active group/);
    await expect(add('restaurant')).rejects.toThrow(/needs an active group/);
    await expect(
      env.DB.prepare(
        `UPDATE vocabulary SET status = 'retired' WHERE slug = 'food-and-drink'`,
      ).run(),
    ).rejects.toThrow(/cannot retire/);
    await env.DB.prepare(
      `UPDATE vocabulary SET status = 'retired' WHERE slug = 'restaurant'`,
    ).run();
    await env.DB.prepare(
      `UPDATE vocabulary SET status = 'retired' WHERE slug = 'food-and-drink'`,
    ).run();
    await expect(
      env.DB.prepare(`UPDATE vocabulary SET status = 'active' WHERE slug = 'restaurant'`).run(),
    ).rejects.toThrow(/needs an active group/);
  });

  it('never promotes a suspended account, but can lower it', async () => {
    await env.DB.prepare(
      `INSERT INTO users (id, display_name, trust_level, status, created_at)
       VALUES ('u-gone', 'Gone', 'trusted', 'suspended', '')`,
    ).run();
    const set = (level: string) =>
      env.DB.prepare(`UPDATE users SET trust_level = ? WHERE id = 'u-gone'`).bind(level).run();
    await expect(set('admin')).rejects.toThrow(/never promoted/);
    await set('new');
  });

  it('puts added entries after the existing entries of their kind', async () => {
    await repo().add(
      {
        areas: [],
        eventCategories: [],
        tags: [],
        groups: [{ slug: 'shops', name: 'Shop' }],
        placeTypes: [{ slug: 'bistro', name: 'Bistro', group: 'food-and-drink', terms: [] }],
      },
      { actorId: 'system', now: NOW, newId: ids('a') },
    );
    const loaded = await repo().load();
    expect(loaded.groups.map((g) => g.slug)).toEqual([
      'food-and-drink',
      'parks-and-outdoors',
      'shops',
    ]);
    expect(loaded.placeTypes.map((t) => t.slug)).toEqual(['restaurant', 'park', 'bistro']);
  });

  it('writes an audit row for each entry', async () => {
    await emptyVocabulary();
    await repo().add(testVocabulary, { actorId: 'system', now: NOW, newId: ids('a') });
    expect(await auditActions()).toEqual([
      'vocabulary.add areas/old-town',
      'vocabulary.add areas/riverside',
      'vocabulary.add events/festival',
      'vocabulary.add events/meeting',
      'vocabulary.add tags/breakfast',
      'vocabulary.add tags/dogs',
      'vocabulary.add types/food-and-drink',
      'vocabulary.add types/park',
      'vocabulary.add types/parks-and-outdoors',
      'vocabulary.add types/restaurant',
    ]);
  });
});

describe('bootstrapInstance', () => {
  it('loads the engine defaults without a seed', async () => {
    await emptyVocabulary();
    const result = await bootstrapInstance(env.DB, testConfig, { now: NOW, newId: ids('b') });
    expect(result).toEqual({
      entries: DEFAULT_VOCABULARY.groups.length + DEFAULT_VOCABULARY.placeTypes.length,
    });
    expect(await repo().load()).toEqual(DEFAULT_VOCABULARY);
  });

  it('applies the seed', async () => {
    await emptyVocabulary();
    await bootstrapInstance(env.DB, testConfig, {
      seed: { remove: ['golf-course'], placeTypes: [{ slug: 'cafe', name: 'Coffee house' }] },
      now: NOW,
      newId: ids('b'),
    });
    const loaded = await repo().load();
    expect(loaded.placeTypes.find((t) => t.slug === 'golf-course')).toBeUndefined();
    expect(loaded.placeTypes.find((t) => t.slug === 'cafe')?.name).toBe('Coffee house');
  });

  it('loads and counts the areas of the seed', async () => {
    await emptyVocabulary();
    const areas = [{ slug: 'old-town', name: 'Old Town' }];
    const result = await bootstrapInstance(env.DB, testConfig, {
      seed: { areas },
      now: NOW,
      newId: ids('b'),
    });
    expect(result.entries).toBe(
      1 + DEFAULT_VOCABULARY.groups.length + DEFAULT_VOCABULARY.placeTypes.length,
    );
    expect((await repo().load()).areas).toEqual(areas);
    expect(await auditActions()).toContain('vocabulary.add areas/old-town');
  });

  it('refuses a database that holds a vocabulary, and changes nothing', async () => {
    await expect(
      bootstrapInstance(env.DB, testConfig, { now: NOW, newId: ids('b') }),
    ).rejects.toThrow('already holds a vocabulary');
    expect(await repo().load()).toEqual(testVocabulary);
  });

  it('refuses an invalid seed or admin before it writes anything', async () => {
    await emptyVocabulary();
    await expect(
      bootstrapInstance(env.DB, testConfig, {
        seed: { remove: ['nope'] },
        now: NOW,
        newId: ids('b'),
      }),
    ).rejects.toThrow('remove: "nope"');
    await expect(
      bootstrapInstance(env.DB, testConfig, {
        admin: { email: 'not an address', displayName: 'x' },
        now: NOW,
        newId: ids('b'),
      }),
    ).rejects.toThrow('"not an address" is not an email address. A display name must be');
    expect(await repo().isEmpty()).toBe(true);
  });

  it('creates the first admin, whose link signs them in once', async () => {
    await emptyVocabulary();
    const result = await bootstrapInstance(env.DB, testConfig, {
      admin: { email: ' Admin@Anytown.Example ', displayName: 'First Admin' },
      linkOrigin: 'http://localhost:8787',
      now: new Date(),
      newId: ids('b'),
    });
    const link = new URL(result.signInLink ?? '');
    expect(link.origin).toBe('http://localhost:8787');
    expect(link.pathname).toBe('/login/verify');
    const user = await env.DB.prepare(
      `SELECT id, display_name, trust_level FROM users WHERE email = 'admin@anytown.example'`,
    ).first();
    expect(user).toMatchObject({ display_name: 'First Admin', trust_level: 'admin' });
    expect(await auditActions()).toContain(`account.make-admin ${String(user?.id)}`);

    const token = link.searchParams.get('token') ?? '';
    const signIn = await postForm('/login/verify', { token, next: '/' });
    expect(signIn.status).toBe(303);
    const session = await env.DB.prepare('SELECT user_id FROM sessions').first();
    expect(session).toEqual({ user_id: user?.id });
    expect((await postForm('/login/verify', { token, next: '/' })).status).toBe(400);
  });

  it('runs once, even when the seed holds no entries', async () => {
    await emptyVocabulary();
    const seed = { defaults: false };
    expect(
      await bootstrapInstance(env.DB, testConfig, { seed, now: NOW, newId: ids('b') }),
    ).toEqual({
      entries: 0,
    });
    await expect(
      bootstrapInstance(env.DB, testConfig, { seed, now: NOW, newId: ids('c') }),
    ).rejects.toThrow('runs only once');
  });

  it('refuses a link origin that is not http or https, before it writes anything', async () => {
    await emptyVocabulary();
    for (const linkOrigin of ['localhost:8787', 'javascript:alert(1)', 'nope'])
      await expect(
        bootstrapInstance(env.DB, testConfig, {
          admin: { email: 'admin@anytown.example', displayName: 'Admin' },
          linkOrigin,
          now: NOW,
          newId: ids('b'),
        }),
        linkOrigin,
      ).rejects.toThrow('link origin');
    expect(await repo().isEmpty()).toBe(true);
    expect(await env.DB.prepare('SELECT 1 FROM instance_bootstrap').first()).toBeNull();
  });

  it('never makes a suspended account the admin, and then changes nothing', async () => {
    await emptyVocabulary();
    await env.DB.prepare(
      `INSERT INTO users (id, display_name, email, trust_level, status, created_at)
       VALUES ('u-gone', 'Gone', 'gone@anytown.example', 'new', 'suspended', '2026-01-01T00:00:00.000Z')`,
    ).run();
    await expect(
      bootstrapInstance(env.DB, testConfig, {
        admin: { email: 'gone@anytown.example', displayName: 'Gone' },
        now: NOW,
        newId: ids('b'),
      }),
    ).rejects.toThrow('is suspended');
    const user = await env.DB.prepare(`SELECT trust_level FROM users WHERE id = 'u-gone'`).first();
    expect(user).toEqual({ trust_level: 'new' });
    expect(await repo().isEmpty()).toBe(true);
    expect(await env.DB.prepare('SELECT 1 FROM email_tokens').first()).toBeNull();
  });

  it('makes an existing account the admin', async () => {
    await emptyVocabulary();
    await env.DB.prepare(
      `INSERT INTO users (id, display_name, email, trust_level, created_at)
       VALUES ('u-dot', 'Dot', 'dot@anytown.example', 'trusted', '2026-01-01T00:00:00.000Z')`,
    ).run();
    const result = await bootstrapInstance(env.DB, testConfig, {
      admin: { email: 'DOT@Anytown.example', displayName: 'Someone Else' },
      linkOrigin: 'http://localhost:8787/',
      now: NOW,
      newId: ids('b'),
    });
    expect(result.signInLink).toMatch(/^http:\/\/localhost:8787\/login\/verify\?token=/);
    const users = await env.DB.prepare(
      `SELECT id, display_name, trust_level FROM users WHERE email = 'dot@anytown.example'`,
    ).all();
    expect(users.results).toEqual([{ id: 'u-dot', display_name: 'Dot', trust_level: 'admin' }]);
  });
});

describe('group listings', () => {
  const pages = [
    revision(
      'luckys-diner',
      source({ title: "Lucky's Diner", type: 'place', place_type: 'restaurant' }),
    ),
    revision('elm-park', source({ title: 'Elm Park', type: 'place', place_type: 'park' })),
  ];

  it('show the places of every type in the group', async () => {
    const deps = makeDeps();
    for (const page of pages) await submitRevision(deps, page);
    const food = await renderTarget(deps, { kind: 'group', slug: 'food-and-drink' });
    expect(food).toContain('<h1>Food and drink</h1>');
    expect(food).toContain('<a href="/luckys-diner">');
    expect(food).not.toContain('<a href="/elm-park">');
    expect(await renderTarget(deps, { kind: 'group', slug: 'nowhere' })).toBeNull();
  });

  it('are rendered by rebuildAll, with the grouped index', async () => {
    const deps = makeDeps();
    for (const page of pages) await submitRevision(deps, page, { render: false });
    const keys = await rebuildAll(deps);
    expect(keys).toEqual(
      expect.arrayContaining([
        'html/types.html',
        'html/types/food-and-drink.html',
        'html/types/parks-and-outdoors.html',
        'html/types/restaurant.html',
        'html/types/park.html',
      ]),
    );
    const index = await (await env.CONTENT.get('html/types.html'))?.text();
    expect(index).toContain('<h2><a href="/types/food-and-drink">Food and drink</a>');
  });
});

describe('empty listings', () => {
  it('get no page, and a listing that becomes empty loses its page and its cache', async () => {
    const deps = makeDeps();
    const park = source({ title: 'Elm Park', type: 'place', place_type: 'park' });
    await submitRevision(deps, revision('elm-park', park));
    expect(await env.CONTENT.head('html/types/park.html')).not.toBeNull();
    expect(await env.CONTENT.head('html/types/parks-and-outdoors.html')).not.toBeNull();
    expect(await new R2HtmlStore(env.CONTENT).get('html/types/restaurant.html')).toBeNull();

    deps.purger.calls.length = 0;
    const diner = source({ title: 'Elm Park', type: 'place', place_type: 'restaurant' });
    const moved = await submitRevision(
      deps,
      revision('elm-park', diner, { baseRevisionId: 'rev-0001' }),
    );
    expect(moved).toMatchObject({ ok: true });
    expect(await new R2HtmlStore(env.CONTENT).get('html/types/park.html')).toBeNull();
    expect(await new R2HtmlStore(env.CONTENT).get('html/types/parks-and-outdoors.html')).toBeNull();
    expect(await env.CONTENT.head('html/types/restaurant.html')).not.toBeNull();
    expect(deps.purger.calls.flat()).toEqual(
      expect.arrayContaining(['path:/types/park', 'path:/types/parks-and-outdoors']),
    );
  });

  it('are not stored by rebuildAll', async () => {
    const deps = makeDeps();
    const keys = await rebuildAll(deps);
    expect(keys.filter((k) => k.startsWith('html/types/'))).toEqual([]);
  });

  it('render a group from a place-type target, as targetFromPath gives for /types/<slug>', async () => {
    const deps = makeDeps();
    await submitRevision(
      deps,
      revision('elm-park', source({ title: 'Elm Park', type: 'place', place_type: 'park' })),
    );
    const out = await renderTarget(deps, { kind: 'place-type', slug: 'parks-and-outdoors' });
    expect(out).toContain('<h1>Parks and outdoors</h1>');
  });
});

describe('the editor', () => {
  it('offers the place types in D1, under their groups', async () => {
    await env.DB.prepare(
      `INSERT INTO vocabulary (kind, slug, name, parent, position, created_at, updated_at)
       VALUES ('place-type', 'bistro', 'Bistro', 'food-and-drink', 9, '', '')`,
    ).run();
    const visitor = await signedIn();
    const html = await (await get('/edit/chez-x', { visitor })).text();
    expect(html).toContain(
      '<optgroup label="Food and drink"><option value="restaurant">Restaurant</option><option value="bistro">Bistro</option></optgroup>',
    );
  });

  it('publishes a place with a place type that only D1 knows', async () => {
    await env.DB.prepare(
      `INSERT INTO vocabulary (kind, slug, name, parent, position, created_at, updated_at)
       VALUES ('place-type', 'bistro', 'Bistro', 'food-and-drink', 9, '', '')`,
    ).run();
    const visitor = await signedIn();
    const response = await postForm(
      '/edit/chez-x',
      { title: 'Chez X', type: 'place', place_type: 'bistro', body: 'Soup.', action: 'publish' },
      { visitor },
    );
    expect(response.status).toBe(303);
    const page = await (await get('/chez-x')).text();
    expect(page).toContain('<a href="/types/bistro">Bistro</a>');
  });
});
