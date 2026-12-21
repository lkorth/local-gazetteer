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
  it('lists keys under a prefix across pages of results and deletes them', async () => {
    const store = new R2HtmlStore(env.CONTENT);
    const page = { html: 'x', etag: 'e', cacheTags: [] };
    // More keys than one R2 list call returns, to cover the cursor.
    const keys = Array.from({ length: 1005 }, (_, i) => `html/p${String(i).padStart(4, '0')}.html`);
    await Promise.all(keys.map((key) => store.put(key, page)));
    await store.put('other/x.html', page);

    const listed = await store.list('html/');
    expect(listed).toHaveLength(1005);
    await store.delete('html/p0000.html');
    expect(await store.get('html/p0000.html')).toBeNull();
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
    expect(await repo.listTags()).toEqual(['dogs']);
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
