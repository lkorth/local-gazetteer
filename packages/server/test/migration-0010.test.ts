import { DEFAULT_VOCABULARY } from '@local-gazetteer/core';
import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { D1VocabularyRepository } from '../src/index.js';

const run = (sql: string) => env.DB.prepare(sql).run();
const symbols = (list: readonly { slug: string; symbol?: string }[]) =>
  Object.fromEntries(list.map((e) => [e.slug, e.symbol]));

describe('migration 0010', () => {
  it('gives an old site the same symbols that a new site starts with', async () => {
    await reset();
    await applyD1Migrations(
      env.DB,
      env.TEST_MIGRATIONS.filter((m) => m.name < '0010'),
    );
    const { groups, placeTypes } = DEFAULT_VOCABULARY;
    const insert = env.DB.prepare(
      `INSERT INTO vocabulary (kind, slug, name, parent, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, 'a', 'a')`,
    );
    await env.DB.batch([
      ...groups.map((g) => insert.bind('group', g.slug, g.name, null)),
      ...placeTypes.map((t) => insert.bind('place-type', t.slug, t.name, t.group)),
      insert.bind('place-type', 'mill', 'Mill', 'shopping'),
      // Another kind can have the slug of a default. It gets no symbol.
      insert.bind('tag', 'park', 'park', null),
    ]);
    const repo = new D1VocabularyRepository(env.DB);
    const before = await env.DB.prepare('SELECT version FROM vocabulary_state').first<{
      version: number;
    }>();

    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

    const { vocabulary, version } = await repo.loadForChange();
    expect(symbols(vocabulary.groups)).toEqual(symbols(groups));
    expect(symbols(vocabulary.placeTypes)).toEqual({ ...symbols(placeTypes), mill: undefined });
    // A change or an admin form from before the migration must conflict.
    expect(version).toBeGreaterThan(before?.version ?? Infinity);
    expect(await repo.version({ kind: 'place-type', slug: 'cafe' })).not.toBe('a');
    expect(await repo.version({ kind: 'place-type', slug: 'mill' })).toBe('a');
  });

  it('allows a symbol only for a group or a place type', async () => {
    await run(`UPDATE vocabulary SET symbol = 'park' WHERE kind IN ('group', 'place-type')`);
    await expect(
      run(`UPDATE vocabulary SET symbol = 'park' WHERE kind = 'event-category'`),
    ).rejects.toThrow(/CHECK/);
  });
});
