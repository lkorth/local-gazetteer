import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { D1PageRepository } from '../src/index.js';

const run = (sql: string) => env.DB.prepare(sql).run();

/** Fails if an index does not have the same words as `search_documents`. */
const checkIndexes = async () => {
  for (const table of ['page_search', 'page_suggest'])
    await run(`INSERT INTO ${table} (${table}, rank) VALUES ('integrity-check', 1)`);
};

const addresses = async () =>
  (
    await env.DB.prepare('SELECT slug, address FROM search_documents ORDER BY slug').all<{
      slug: string;
      address: string;
    }>()
  ).results;

describe('migration 0019 on a site with content', () => {
  it('finds the addresses of existing pages at once, and a rebuild writes the same', async () => {
    await reset();
    await applyD1Migrations(
      env.DB,
      env.TEST_MIGRATIONS.filter((m) => m.name < '0019'),
    );
    const page = (slug: string, street: string, locality: string, postalCode: string) => [
      env.DB.prepare(
        `INSERT INTO revisions (id, page_slug, author_id, source, summary, status, created_at)
         VALUES (?1, ?2, 'system', 'Quiet', '', 'published', 'a')`,
      ).bind(`r-${slug}`, slug),
      env.DB.prepare(
        `INSERT INTO pages (slug, title, type, current_revision_id, created_at, updated_at,
           address_street, address_locality, address_postal_code)
         VALUES (?1, ?1, 'place', ?2, 'a', 'a', NULLIF(?3, ''), NULLIF(?4, ''), NULLIF(?5, ''))`,
      ).bind(slug, `r-${slug}`, street, locality, postalCode),
      env.DB.prepare(
        `INSERT INTO search_documents (slug, revision_id, title, summary, tags, kinds, body)
         VALUES (?1, ?2, ?1, '', '', 'Cafe', 'Quiet')`,
      ).bind(slug, `r-${slug}`),
    ];
    await env.DB.batch([
      ...page('diner', '112 Hill Street', '', ''),
      ...page('farm', '5 Orchard \uE000Road\uE001', 'Otherville', '00002'),
      ...page('park', '', '', ''),
    ]);
    // A row whose page is gone stays until the next rebuild.
    await run(`INSERT INTO search_documents (slug, revision_id, title, summary, tags, body)
      VALUES ('ghost', 'r', 'Ghost', '', '', 'Haunted')`);

    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

    await checkIndexes();
    const filled = [
      { slug: 'diner', address: '112 Hill Street' },
      { slug: 'farm', address: '5 Orchard Road, Otherville' },
      { slug: 'park', address: '' },
    ];
    expect(await addresses()).toEqual([
      ...filled.slice(0, 2),
      { slug: 'ghost', address: '' },
      ...filled.slice(2),
    ]);
    const find = async (match: string, index: 'words' | 'typing') =>
      (await new D1PageRepository(env.DB).search(match, '', {}, 9, { index })).map(
        (r) => r.page.slug,
      );
    for (const index of ['words', 'typing'] as const) {
      expect(await find('"112" "hill" "st"*', index), index).toEqual(['diner']);
      expect(await find('"otherville"', index), index).toEqual(['farm']);
      expect(await find('"00002"', index), index).toEqual([]);
      // The other columns are still there.
      expect(await find('kinds : "cafe" AND body : "quiet"', index), index).toHaveLength(3);
    }

    await new D1PageRepository(env.DB).rebuildSearchIndex();
    expect(await addresses()).toEqual(filled);
    for (const index of ['words', 'typing'] as const)
      expect(await find('"hill"', index), index).toEqual(['diner']);
    await checkIndexes();
  });
});
