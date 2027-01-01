import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { renderQueued, submitRevision } from '../src/index.js';
import { D1VocabularyRepository } from '../src/vocabulary-repository.js';
import { makeDeps, queueRows, revision, source } from './helpers.js';

const run = (sql: string) => env.DB.prepare(sql).run();
const applied = async () =>
  (await env.DB.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>())
    .results;

describe('migration 0012', () => {
  // The branch with it was merged after 0013 and 0014, so a database can have those already.
  it('applies to a database that has the later migrations, and keeps what waits', async () => {
    await reset();
    // Migration 0030 has an index on a column from 0012, so it can only come after it.
    const others = env.TEST_MIGRATIONS.filter((m) => !/^00(12|[3-9]\d)/.test(m.name));
    expect(others.at(-1)?.name.slice(0, 4) ?? '').toMatch(/^00(1[4-9]|[2-9]\d)$/);
    await applyD1Migrations(env.DB, others);
    await run(
      `INSERT INTO vocabulary (kind, slug, name, position, created_at, updated_at)
       VALUES ('area', 'old-town', 'Old Town', 0, 'a', 'a')`,
    );
    await run(
      `INSERT INTO render_queue (key, target, change_id)
       VALUES ('html/index.html', '{"kind":"home"}', 'change-1')`,
    );
    await run(
      `INSERT INTO users (id, display_name, email, trust_level, created_at)
       VALUES ('dot', 'Dot', 'dot@anytown.example', 'trusted', '2026-01-01')`,
    );

    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

    expect((await applied()).slice(others.length)[0]?.name).toMatch(/^0012/);
    expect(await queueRows()).toEqual([{ key: 'html/index.html', attempts: 0, retry_at: 0 }]);
    const deps = makeDeps({ loadVocabulary: () => new D1VocabularyRepository(env.DB).load() });
    const before = await deps.repo.siteVersion();
    expect(await renderQueued(deps)).toBe(0);
    expect((await deps.html.get('html/index.html'))?.version).toBe(before);

    // The triggers of all three migrations work together.
    const dot = { id: 'dot', trustLevel: 'trusted', publishedEditCount: 0, status: 'active' };
    const edit = revision('inn', source({ title: 'Inn', type: 'place' }));
    const result = await submitRevision(deps, { ...edit, author: dot as never });
    expect(result).toMatchObject({ ok: true, status: 'published', waiting: [] });
    expect(await deps.repo.siteVersion()).toBeGreaterThan(before);
    await run(`UPDATE users SET trust_level = 'new' WHERE id = 'dot'`);
    const user = await env.DB.prepare(
      `SELECT version, edits_before_new FROM users WHERE id = 'dot'`,
    ).first();
    expect(user).toEqual({ version: 1, edits_before_new: 1 });
  });
});
