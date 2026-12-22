import { DEFAULT_VOCABULARY } from '@local-gazetteer/core';
import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { D1VocabularyRepository } from '../src/index.js';

const run = (sql: string) => env.DB.prepare(sql).run();

describe('migration 0009 on a site with content', () => {
  it('keeps the vocabulary, gives default types their Schema.org type, and fills the search index', async () => {
    await reset();
    const old = env.TEST_MIGRATIONS.filter((m) => m.name < '0009');
    await applyD1Migrations(env.DB, old);
    await run(`INSERT INTO vocabulary (kind, slug, name, plural, parent, terms, position, status, replacement, created_at, updated_at) VALUES
      ('area', 'old-town', 'Old Town', NULL, NULL, '[]', 0, 'active', NULL, 'a', 'b'),
      ('group', 'food-and-drink', 'Food', 'Food', NULL, '[]', 0, 'active', NULL, 'a', 'b'),
      ('place-type', 'cafe', 'Coffee house', NULL, 'food-and-drink', '["tea"]', 1, 'active', NULL, 'a', 'b'),
      ('tag', 'spam', 'spam', NULL, NULL, '[]', 0, 'rejected', NULL, 'a', 'b')`);
    await run(`INSERT INTO vocabulary (kind, slug, name, parent, position, status, replacement, created_at, updated_at)
      VALUES ('place-type', 'tearoom', 'Tearoom', 'food-and-drink', 0, 'retired', 'cafe', 'a', 'b')`);
    await run(`INSERT INTO page_place_types VALUES ('nook', 'tearoom', 1)`);
    await run(`INSERT INTO search_documents (slug, revision_id, title, summary, tags, body)
      VALUES ('nook', 'r', 'Nook', '', '', 'Quiet')`);
    const read = async () =>
      (
        await env.DB.prepare(
          `SELECT kind, slug, name, plural, parent, terms, position, status, replacement, created_at, path
           FROM vocabulary ORDER BY kind, slug`,
        ).all()
      ).results;
    const before = await read();
    const state = await env.DB.prepare('SELECT version FROM vocabulary_state').first<{
      version: number;
    }>();

    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

    expect(await read()).toEqual(before);
    const after = await new D1VocabularyRepository(env.DB).loadForChange();
    expect(after.version).toBeGreaterThan(state?.version ?? Infinity);
    expect(after.vocabulary.placeTypes).toMatchObject([
      { slug: 'cafe', schemaType: 'CafeOrCoffeeShop' },
    ]);
    // An admin form from before the migration has no field for the type, so it must conflict.
    const cafe = { kind: 'place-type', slug: 'cafe' } as const;
    expect(await new D1VocabularyRepository(env.DB).version(cafe)).not.toBe('b');
    for (const table of ['page_search', 'page_suggest']) {
      const row = await env.DB.prepare(
        `SELECT count(*) AS n FROM ${table} WHERE ${table} MATCH 'kinds:coffee AND body:quiet'`,
      ).first<{ n: number }>();
      expect(row?.n, table).toBe(1);
    }
  });

  it('gives an old site the same Schema.org types that a new site starts with', async () => {
    await reset();
    await applyD1Migrations(
      env.DB,
      env.TEST_MIGRATIONS.filter((m) => m.name < '0009'),
    );
    await run(`INSERT INTO vocabulary (kind, slug, name, position, created_at, updated_at)
      VALUES ('group', 'all', 'All', 0, 'a', 'a')`);
    await env.DB.batch(
      DEFAULT_VOCABULARY.placeTypes.map((t) =>
        env.DB.prepare(
          `INSERT INTO vocabulary (kind, slug, name, parent, position, created_at, updated_at)
           VALUES ('place-type', ?, ?, 'all', 0, 'a', 'a')`,
        ).bind(t.slug, t.name),
      ),
    );
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    const { placeTypes } = await new D1VocabularyRepository(env.DB).load();
    const types = (list: readonly { slug: string; schemaType?: string }[]) =>
      Object.fromEntries(list.map((t) => [t.slug, t.schemaType]));
    expect(types(placeTypes)).toEqual(types(DEFAULT_VOCABULARY.placeTypes));
  });

  it('keeps the rules of the table', async () => {
    await expect(run(`DELETE FROM vocabulary WHERE slug = 'park'`)).rejects.toThrow(
      /retired, never deleted/,
    );
    await expect(
      run(`UPDATE vocabulary SET schema_type = 'Park' WHERE kind = 'event-category'`),
    ).rejects.toThrow(/CHECK/);
    await expect(
      run(`UPDATE vocabulary SET status = 'proposed' WHERE kind = 'event-category'`),
    ).rejects.toThrow(/CHECK/);
  });
});
