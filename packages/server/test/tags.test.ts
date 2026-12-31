import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { findEntry } from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import {
  D1PageRepository,
  D1VocabularyRepository,
  R2HtmlStore,
  rebuildAll,
  renderQueued,
  retireEntry,
  saveEntry,
  submitRevision,
} from '../src/index.js';
import { admin, makeDeps, revision, source } from './helpers.js';
import type { Visitor } from './http.js';
import { get, postForm, signedIn } from './http.js';

const TAGS = '/admin/vocabulary/tags';
type RevisionAuthor = Parameters<typeof submitRevision>[1]['author'];
const newcomer: RevisionAuthor = { ...admin, trustLevel: 'new' };
const repo = () => new D1VocabularyRepository(env.DB);
const html = async (path: string) =>
  (await new R2HtmlStore(env.CONTENT).get(`html${path}.html`))?.html;
const status = async (slug: string) => {
  const found = findEntry(await repo().load(), `tags/${slug}`);
  return found && (found.unapproved?.status ?? (found.retired ? 'retired' : 'active'));
};
const searchTags = async (slug: string) =>
  (
    await env.DB.prepare('SELECT tags FROM search_documents WHERE slug = ?')
      .bind(slug)
      .first<{ tags: string }>()
  )?.tags;
const indexed = async (table: string, word: string) =>
  (
    await env.DB.prepare(
      `SELECT d.slug FROM ${table} f JOIN search_documents d ON d.rowid = f.rowid WHERE ${table} MATCH ?`,
    )
      .bind(word)
      .all<{ slug: string }>()
  ).results.map((r) => r.slug);

async function deps() {
  const { vocabulary, version } = await repo().loadForChange();
  const publish = makeDeps({ vocabulary, newId: () => crypto.randomUUID() });
  return { publish, vocabulary: repo(), version };
}

async function publish(slug: string, tags: string, author: RevisionAuthor = admin) {
  const text = source({ title: slug, type: 'place', tags: `[${tags}]` }, 'Text.');
  const result = await submitRevision((await deps()).publish, revision(slug, text, { author }));
  if (!result.ok) throw new Error(result.errors.join());
}

let tick = 0;
async function decide(slug: string, decision: { name?: string } | { replacement: string | null }) {
  const found = findEntry(await repo().load(), `tags/${slug}`);
  if (!found) throw new Error(slug);
  const version = (await repo().version(found.entry)) ?? '';
  const by = {
    actorId: admin.id,
    now: new Date(Date.parse('2026-06-01T00:00:00.000Z') + ++tick * 1000),
    newId: () => crypto.randomUUID(),
  };
  if ('replacement' in decision)
    await retireEntry(await deps(), found, decision.replacement, version, by);
  else await saveEntry(await deps(), found, { ...found.entry, ...decision }, version, by);
  await renderQueued((await deps()).publish);
}

async function site(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const store = new R2HtmlStore(env.CONTENT);
  for (const { key } of await store.list('html/')) {
    const page = await store.get(key);
    if (page) out[key] = `${page.redirect ?? ''}|${page.html}`;
  }
  return out;
}

describe('a new tag', () => {
  it('waits for a moderator, and readers do not see it', async () => {
    await publish('barn', 'dogs, local-lore, owls');
    expect((await repo().load()).unapprovedTags).toEqual([
      { slug: 'local-lore', name: 'local lore', status: 'proposed' },
      { slug: 'owls', name: 'owls', status: 'proposed' },
    ]);
    expect(await html('/barn')).toContain('<a href="/tags/dogs">dogs</a>');
    expect(await html('/barn')).not.toContain('owls');
    expect(await html('/tags')).not.toContain('owls');
    expect(await html('/tags/owls')).toBeUndefined();
    expect((await get('/tags/owls')).status).toBe(404);
    expect(await searchTags('barn')).toBe('dogs');
    // The page keeps the tags as the author wrote them.
    const page = await new D1PageRepository(env.DB).getPage('barn');
    expect(page?.tags).toEqual(['dogs', 'local-lore', 'owls']);
  });

  it('is proposed only when the edit publishes, and only once', async () => {
    await publish('shed', 'owls', newcomer);
    expect(await status('owls')).toBeUndefined();
    await publish('barn', 'owls');
    await decide('owls', { replacement: null });
    await publish('mill', 'owls');
    expect(await status('owls')).toBe('rejected');
  });
});

describe('the list of proposed tags', () => {
  it("leads to the part of a tag's page that uses another tag instead", async () => {
    await publish('barn', 'owls');
    const visitor = await signedIn('moderator');
    const list = await (await get(TAGS, { visitor })).text();
    expect(list).toContain(`<a class="button" href="${TAGS}/owls#use-another-tag">`);
    const tag = await (await get(`${TAGS}/owls`, { visitor })).text();
    expect(tag).toContain('<section id="use-another-tag">');
    expect(tag).toContain('<select id="v-replacement"');
  });
});

describe('a decision', () => {
  it('to approve makes the listing, the links and the search words', async () => {
    await publish('barn', 'owls');
    await decide('owls', { name: 'Night owls' });
    expect(await status('owls')).toBe('active');
    expect(await html('/barn')).toContain('<a href="/tags/owls">Night owls</a>');
    expect(await html('/tags/owls')).toContain('<a href="/barn">');
    expect(await html('/tags')).toContain('<a href="/tags/owls">Night owls</a>');
    expect(await searchTags('barn')).toBe('Night owls');
    for (const table of ['page_search', 'page_suggest'])
      expect(await indexed(table, 'night')).toEqual(['barn']);
  });

  it('to use another tag shows that tag, once, and redirects', async () => {
    await publish('barn', 'dogs, hounds');
    await publish('kennel', 'hounds');
    await decide('hounds', { replacement: 'dogs' });
    expect(await html('/tags/dogs')).toContain('<a href="/kennel">');
    expect(await html('/barn')).not.toContain('hounds');
    expect([await searchTags('barn'), await searchTags('kennel')]).toEqual(['dogs', 'dogs']);
    const old = await get('/tags/hounds');
    expect([old.status, old.headers.get('location')]).toEqual([301, '/tags/dogs']);
    // A later edit of the page indexes the target too.
    await publish('pound', 'hounds');
    expect(await searchTags('pound')).toBe('dogs');
    // A new name of the target reaches the pages that name only the alias.
    await decide('dogs', { name: 'Good dogs' });
    expect(await searchTags('kennel')).toBe('Good dogs');
    expect(await html('/kennel')).toContain('>Good dogs</a>');
  });

  it('about the target moves its aliases along', async () => {
    await publish('kennel', 'hounds');
    await decide('hounds', { replacement: 'dogs' });
    await decide('dogs', { replacement: 'breakfast' });
    expect(await searchTags('kennel')).toBe('breakfast');
    await decide('hounds', {});
    expect(await searchTags('kennel')).toBe('hounds');
  });

  it('to stop using a tag leaves its aliases with nothing to show', async () => {
    await publish('kennel', 'hounds');
    await decide('hounds', { replacement: 'dogs' });
    await decide('dogs', { replacement: null });
    expect(await html('/kennel')).not.toContain('tag-list');
    expect(await searchTags('kennel')).toBe('');
  });

  it('to reject takes nothing away from the page source', async () => {
    await publish('barn', 'owls');
    await decide('owls', { replacement: null });
    expect(await searchTags('barn')).toBe('');
    const actions = await env.DB.prepare('SELECT action FROM audit_log').all<{ action: string }>();
    expect(actions.results.map((r) => r.action)).toEqual(['vocabulary.reject']);
    // The decision can change later.
    await decide('owls', {});
    expect(await html('/barn')).toContain('/tags/owls');
  });

  it.each<[string, Parameters<typeof decide>[1][], string]>([
    ['approve', [{}], 'owls'],
    ['alias', [{ replacement: 'dogs' }], 'owls'],
    ['reject', [{ replacement: null }], 'owls'],
    ['approve and retire', [{}, { replacement: null }], 'owls'],
    ['alias and approve', [{ replacement: 'dogs' }, {}], 'owls'],
    ['rename', [{ name: 'Hounds' }], 'dogs'],
  ])('leaves the pages of a full rebuild: %s', async (_name, decisions, slug) => {
    await publish('barn', 'dogs, owls');
    await publish('mill', 'owls');
    await publish('inn', 'dogs');
    for (const decision of decisions) await decide(slug, decision);
    const [after, words] = [await site(), await searchTags('barn')];
    await rebuildAll((await deps()).publish);
    expect(after).toEqual(await site());
    await new D1PageRepository(env.DB).rebuildSearchIndex();
    expect(await searchTags('barn')).toBe(words);
  });
});

describe('a decision while someone publishes', () => {
  const approve = async (vocabularyDeps: Awaited<ReturnType<typeof deps>>) => {
    const found = findEntry(vocabularyDeps.publish.vocabulary, 'tags/owls')!;
    const version = (await repo().version(found.entry)) ?? '';
    const by = { actorId: admin.id, now: new Date(), newId: () => crypto.randomUUID() };
    await saveEntry(vocabularyDeps, found, found.entry, version, by);
    await renderQueued((await deps()).publish);
  };
  const matchesRebuild = async () => {
    const after = await site();
    expect(after['html/barn.html']).toContain('/tags/owls');
    await rebuildAll((await deps()).publish);
    expect(after).toEqual(await site());
  };

  it('reaches a page whose publish read the vocabulary before the decision', async () => {
    await publish('mill', 'owls');
    const early = {
      ...(await deps()).publish,
      loadVocabulary: () => repo().load(),
    };
    await approve(await deps());
    const text = source({ title: 'barn', type: 'place', tags: '[owls]' }, 'Text.');
    expect((await submitRevision(early, revision('barn', text))).ok).toBe(true);
    await matchesRebuild();
  });

  it('reaches a page that publishes just before the decision commits', async () => {
    await publish('mill', 'owls');
    const started = await deps();
    const real = started.vocabulary;
    const apply = real.apply.bind(real);
    real.apply = async (...args) => {
      real.apply = apply;
      await publish('barn', 'owls');
      await apply(...args);
    };
    await approve(started);
    await matchesRebuild();
  });
});

describe('a description page of a tag', () => {
  it.each<[string, Parameters<typeof decide>[1][]]>([
    ['a new name', [{ name: 'Good dogs' }]],
    ['a retirement', [{ replacement: null }]],
    ['an alias', [{ replacement: 'breakfast' }]],
    ['a return to use', [{ replacement: null }, {}]],
  ])('leaves the pages of a full rebuild after %s', async (_name, decisions) => {
    const text = source({ title: 'dogs', type: 'description' }, 'See [[barn]].');
    await submitRevision((await deps()).publish, revision('tags/dogs', text));
    const page = source({ title: 'barn', type: 'place', tags: '[dogs]' }, 'All [[tags/dogs]].');
    await submitRevision((await deps()).publish, revision('barn', page));
    for (const decision of decisions) await decide('dogs', decision);
    const after = await site();
    await rebuildAll((await deps()).publish);
    expect(after).toEqual(await site());
  });

  it('shows above the listing and in the index', async () => {
    const text = source({ title: 'dogs', type: 'description', summary: 'Good ones.' }, 'Woof.');
    await submitRevision((await deps()).publish, revision('tags/dogs', text));
    expect(await html('/tags/dogs')).toContain('<p>Woof.</p>');
    expect(await html('/tags')).toContain('<p>Good ones.</p>');
  });

  it('is written in an editor with no tags field, and cannot have tags', async () => {
    const visitor = await signedIn('trusted');
    const form = await (await get('/edit/tags/dogs', { visitor })).text();
    expect(form).toContain('name="body"');
    expect(form).not.toContain('name="tags"');
    const text = source({ title: 'dogs', type: 'description', tags: '[owls]' }, 'Woof.');
    const result = await submitRevision((await deps()).publish, revision('tags/dogs', text));
    expect(result).toMatchObject({ ok: false, errors: [expect.stringContaining('can’t have')] });
    expect(await status('owls')).toBeUndefined();
  });
});

describe('/search/entries', () => {
  it('lists the entries in use, with the pages of each tag', async () => {
    await publish('barn', 'dogs, hounds, owls');
    await publish('kennel', 'hounds');
    await decide('hounds', { replacement: 'dogs' });
    const response = await get('/search/entries');
    expect(response.headers.get('cache-control')).toContain('public');
    expect(response.headers.get('set-cookie')).toBeNull();
    const { entries } = (await response.json()) as { entries: { path: string }[] };
    expect(entries.find((e) => e.path === 'tags/dogs')).toMatchObject({
      pages: 2,
      terms: ['hounds'],
    });
    const paths = entries.map((e) => e.path);
    expect(paths).toEqual(expect.arrayContaining(['areas/old-town', 'types/park']));
    // Readers see no proposed tags.
    expect(paths).not.toContain('tags/owls');
  });
});

describe('the admin page for tags', () => {
  const post = (path: string, form: Record<string, string>, visitor: Visitor) =>
    postForm(path, form, { visitor });

  it('is for moderators and admins only', async () => {
    await publish('barn', 'owls');
    const trusted = await signedIn('trusted');
    const suspended = await signedIn('moderator', { id: 'u-gone', status: 'suspended' });
    for (const visitor of [trusted, suspended]) {
      const refused = await post(TAGS, { decide: 'approve owls' }, visitor);
      expect(refused.status).not.toBe(200);
    }
    for (const path of [TAGS, `${TAGS}/owls`, '/admin/vocabulary/new/tag'])
      expect((await get(path, { visitor: trusted })).status, path).toBe(403);
    expect(await status('owls')).toBe('proposed');
    const visitor = await signedIn('moderator');
    expect(await (await get('/account', { visitor })).text()).toContain(
      'One tag is waiting for review.',
    );
    for (const path of [TAGS, `${TAGS}/owls`, '/admin/vocabulary/new/tag'])
      expect((await get(path, { visitor })).status, path).toBe(200);
  });

  it('gives a moderator no way to change a place type through a tag path', async () => {
    const visitor = await signedIn('moderator');
    const move = await post('/admin/vocabulary/move', { move: 'down types/park' }, visitor);
    expect(move.status).toBe(403);
    expect((await post(`${TAGS}/park/retire`, { replacement: '-' }, visitor)).status).toBe(404);
    expect((await get(`${TAGS}/../types/park`, { visitor })).status).toBe(403);
    expect((await get('/admin/vocabulary/defaults', { visitor })).status).toBe(403);
    expect((await post('/admin/vocabulary/new/area', { name: 'X' }, visitor)).status).toBe(403);
    // The button that continues to render is on the list of tags too.
    expect((await post('/admin/vocabulary/render', {}, visitor)).status).toBe(303);
    const trusted = await signedIn('trusted');
    expect((await post('/admin/vocabulary/render', {}, trusted)).status).toBe(403);
  });

  it('approves and rejects with one press, and ignores a second one', async () => {
    await publish('barn', 'owls, bats');
    const visitor = await signedIn('moderator');
    const list = await (await get(TAGS, { visitor })).text();
    expect(list).toContain('value="approve owls"');
    expect(list).toContain('On <a href="/barn">barn</a>');
    await post(TAGS, { decide: 'approve owls', csrf: 'wrong' }, visitor);
    expect(await status('owls')).toBe('proposed');
    const done = await post(TAGS, { decide: 'approve owls' }, visitor);
    expect([done.status, done.headers.get('location')]).toEqual([303, TAGS]);
    await post(TAGS, { decide: 'reject bats' }, visitor);
    expect([await status('owls'), await status('bats')]).toEqual(['active', 'rejected']);
    expect(await html('/barn')).toContain('/tags/owls');
    // The page was open in another tab.
    await post(TAGS, { decide: 'reject owls' }, visitor);
    await post(TAGS, { decide: 'approve nothing' }, visitor);
    expect(await status('owls')).toBe('active');
  });

  it('says why a tag can’t be approved as it is', async () => {
    await publish('barn', 'owls');
    await decide('dogs', { name: 'Owls' });
    const visitor = await signedIn('moderator');
    const response = await post(TAGS, { decide: 'approve owls' }, visitor);
    expect(response.status).toBe(422);
    expect(await response.text()).toContain('owls: ');
    expect(await status('owls')).toBe('proposed');
  });

  it('adds a tag, renames it and makes it an alias', async () => {
    const visitor = await signedIn('moderator');
    const added = await post('/admin/vocabulary/new/tag', { name: 'Local lore' }, visitor);
    expect(added.headers.get('location')).toBe(`${TAGS}#tags/local-lore`);
    const version = async () => (await repo().version({ kind: 'tag', slug: 'local-lore' })) ?? '';
    await post(`${TAGS}/local-lore`, { name: 'Lore', version: await version() }, visitor);
    expect((await repo().load()).tags.map((t) => t.name)).toContain('Lore');
    const alias = { replacement: 'dogs', version: await version() };
    const retired = await post(`${TAGS}/local-lore/retire`, alias, visitor);
    expect(retired.status).toBe(303);
    expect(await status('local-lore')).toBe('retired');
  });
});

describe('migration 0008', () => {
  it('keeps every tag that a page already has', async () => {
    const at = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith('0008'));
    await reset();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, at));
    const now = '2026-01-01T00:00:00.000Z';
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO revisions (id, page_slug, author_id, source, status, created_at)
         VALUES ('r', 'barn', 'system', '', 'published', ?)`,
      ).bind(now),
      env.DB.prepare(
        `INSERT INTO pages (slug, title, type, current_revision_id, created_at, updated_at)
         VALUES ('barn', 'Barn', 'place', 'r', ?1, ?1)`,
      ).bind(now),
      env.DB.prepare(
        "INSERT INTO page_tags (page_slug, tag) VALUES ('barn', 'owls'), ('barn', 'local-lore')",
      ),
    ]);
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    expect((await repo().load()).tags).toEqual([
      { slug: 'local-lore', name: 'local lore' },
      { slug: 'owls', name: 'owls' },
    ]);
  });
});
