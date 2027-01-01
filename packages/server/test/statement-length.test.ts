import { env } from 'cloudflare:workers';
import { MAX_EDIT_SUMMARY_LENGTH, MAX_SOURCE_BYTES, MAX_TITLE_LENGTH } from '@local-gazetteer/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { D1PageRepository, rebuildAll, submitRevision } from '../src/index.js';
import { makeDeps, revision, source } from './helpers.js';
import { get, postForm, signedIn } from './http.js';

/** The longest SQL statement that D1 takes, in bytes. */
const D1_STATEMENT_BYTES = 100_000;

const bytes = (text: string) => new TextEncoder().encode(text).length;
/** A character that takes the most bytes for its length, so the longest text of a column. */
const wide = (length: number) => '語'.repeat(length);

/** The statement that an export writes for a row, as `dumpSql` in workerd's D1 does. */
function exported(table: string, row: Record<string, unknown>): string {
  const values = Object.values(row).map((value) => {
    if (typeof value !== 'string') return String(value ?? 'NULL');
    const text = value.replace(/'/g, "''").replace(/\n/g, '\\n').replace(/\r/g, '\\r');
    return `replace(replace('${text}','\\r',char(13)),'\\n',char(10))`;
  });
  const columns = Object.keys(row).map((name) => `"${name}"`);
  return `INSERT INTO "${table}" (${columns.join(',')}) VALUES(${values.join(',')});`;
}

const rowOf = async (table: string) => {
  const row = await env.DB.prepare(`SELECT * FROM ${table} LIMIT 1`).first();
  if (!row) throw new Error(`${table} is empty`);
  return row;
};

describe('the longest row of a page fits in one SQL statement', () => {
  const slug = 'a'.repeat(100);
  const start = source({ title: 'Long', type: 'topic' });
  // The first character of a line of quotes is a letter, so the lines stay one paragraph.
  const fill = (text: string) =>
    start + text.repeat(MAX_SOURCE_BYTES).slice(0, MAX_SOURCE_BYTES - bytes(start));

  beforeEach(async () => {
    const result = await submitRevision(makeDeps(), revision(slug, fill("'")), { render: false });
    expect(result).toMatchObject({ ok: true });
  });

  it.each([
    ['quotes', "'"],
    ['line ends', '\n'],
    ['line ends of Windows', '\r\n'],
  ])('in revisions, with a text of %s', async (_name, text) => {
    const longest = exported('revisions', {
      ...(await rowOf('revisions')),
      source: fill(text),
      summary: wide(MAX_EDIT_SUMMARY_LENGTH),
      parent_revision_id: crypto.randomUUID(),
      author_id: crypto.randomUUID(),
      // The most questions that one edit can answer.
      question_ids: JSON.stringify(Array.from({ length: 100 }, () => crypto.randomUUID())),
    });
    expect(bytes(longest)).toBeGreaterThan(2 * MAX_SOURCE_BYTES);
    expect(bytes(longest)).toBeLessThan(D1_STATEMENT_BYTES);
  });

  it('in search_documents, which has the text and the names of tags and kinds', async () => {
    const row = await rowOf('search_documents');
    expect(row.body).toMatch(/^'{39000}/);
    const longest = exported('search_documents', {
      ...row,
      title: wide(MAX_TITLE_LENGTH),
      summary: wide(300),
      tags: Array.from({ length: 30 }, () => wide(100)).join(' '),
      // A place has up to four place types, each with a singular and a plural.
      kinds: Array.from({ length: 8 }, () => wide(100)).join(' '),
      address: wide(202),
    });
    expect(bytes(longest)).toBeLessThan(D1_STATEMENT_BYTES);
  });
});

describe('a page from before the limit that is longer', () => {
  const form = { title: 'River', type: 'topic', summary: '', action: 'publish' };
  const text = (paragraphs: number) =>
    Array.from({ length: paragraphs }, (_, i) => `Paragraph ${i} of a long story.`).join('\n\n');
  const river = (body: string) => source({ title: 'River', type: 'topic' }, body);
  const LONG = text(2000);

  const count = () => env.DB.prepare('SELECT COUNT(*) AS n FROM revisions').first('n');
  const current = async () =>
    (await new D1PageRepository(env.DB).getPage('river'))?.currentRevisionId ?? '';

  beforeEach(async () => {
    expect(bytes(LONG)).toBeGreaterThan(MAX_SOURCE_BYTES);
    await submitRevision(makeDeps({ newId: () => 'short' }), revision('river', river('Short.')));
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO revisions (id, page_slug, parent_revision_id, author_id, source, status, created_at, published_at)
         SELECT 'long', page_slug, id, author_id, ?, status, created_at, published_at FROM revisions`,
      ).bind(river(LONG)),
      env.DB.prepare("UPDATE pages SET current_revision_id = 'long'"),
    ]);
    await rebuildAll(makeDeps());
  });

  it('still opens, also in the history and in the editor', async () => {
    const visitor = await signedIn();
    for (const path of ['/river', '/edit/river/revisions/long', '/edit/river']) {
      const response = await get(path, { visitor });
      expect(response.status, path).toBe(200);
      const html = await response.text();
      expect(html, path).toContain('Paragraph 0 of');
      expect(html, path).toContain('Paragraph 1999 of');
    }
    expect((await get('/edit/river/history')).status).toBe(200);
    expect(await (await get('/search?q=paragraph')).text()).toContain('href="/river"');
  });

  it('can be edited down, but not saved while it is too long', async () => {
    const visitor = await signedIn();
    const send = (body: string) =>
      postForm('/edit/river', { ...form, body, base_revision_id: 'long' }, { visitor });
    const refused = await send(`${LONG}\n\nOne more line.`);
    expect(refused.status).toBe(422);
    const html = await refused.text();
    expect(html).toMatch(/The page is too long by about [\d,]+ characters\. Shorten it, or split/);
    expect(html).toContain('One more line.');
    expect(await count()).toBe(2);
    expect((await send(text(500))).status).toBe(303);
    expect(await (await get('/river')).text()).not.toContain('Paragraph 1999');
  });

  it('keeps a long edit in the review queue, where a reviewer learns why it can’t go live', async () => {
    await env.DB.prepare(
      `INSERT INTO revisions (id, page_slug, parent_revision_id, author_id, source, status, created_at)
       SELECT 'waiting', page_slug, id, author_id, source, 'pending', created_at FROM revisions WHERE id = 'long'`,
    ).run();
    const visitor = await signedIn('moderator');
    const review = (action: string) =>
      postForm('/admin/review/waiting', { action, reason: 'Too long.' }, { visitor });
    const refused = await review('approve');
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain('The page is too long by about');
    expect(await current()).toBe('long');
    expect((await review('reject')).status).toBe(303);
  });

  it('can go back to a shorter version, and not from that one to the long one', async () => {
    const visitor = await signedIn();
    const restore = (id: string) =>
      postForm(`/edit/river/revisions/${id}/restore`, {}, { visitor });
    expect((await restore('short')).status).toBe(303);
    const restored = await current();
    const refused = await restore('long');
    expect(refused.status).toBe(422);
    const html = await refused.text();
    expect(html).toContain('This version couldn’t be restored');
    expect(html).toContain('The page is too long by about');
    expect(await current()).toBe(restored);
  });
});
