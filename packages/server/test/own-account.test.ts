import { env } from 'cloudflare:workers';
import type { TrustLevel } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { D1AccountRepository, D1PageRepository, submitRevision } from '../src/index.js';
import { makeDeps, revision, source } from './helpers.js';
import type { Visitor } from './http.js';
import { get, postForm, signedIn } from './http.js';

afterEach(() => vi.restoreAllMocks());

const read = async (path: string, visitor: Visitor | null) => (await get(path, { visitor })).text();

let clock = Date.parse('2026-06-01T12:00:00.000Z');
/** Stores an edit of this account, which waits for review if the account is new. */
async function edit(visitor: Visitor, trustLevel: TrustLevel, slug: string, title = slug) {
  const result = await submitRevision(
    makeDeps({ newId: () => crypto.randomUUID(), now: () => new Date((clock += 60_000)) }),
    revision(slug, source({ title, type: 'topic' }, `Text ${clock}.`), {
      author: { id: visitor.id, trustLevel, status: 'active', publishedEditCount: 0 },
    }),
    { render: false },
  );
  if (!result.ok) throw new Error(result.errors.join());
  return result.revisionId;
}
const setStatus = (id: string, status: string) =>
  env.DB.prepare('UPDATE revisions SET status = ? WHERE id = ?').bind(status, id).run();

/** The edits in a list, as "title: state". */
const listed = (html: string) =>
  [
    ...html.matchAll(
      /<div><a href="[^"]*">([^<]*)<\/a><\/div>\s*<span class="badge">([^<]*)<\/span>/g,
    ),
  ].map((m) => `${m[1]}: ${m[2]}`);

describe('the account page', () => {
  it('promises a new account what the server then does', async () => {
    const { editsUntilTrusted } = testConfig.moderation;
    const sam = await signedIn('new', { id: 'u-sam' });
    const reviewer = await signedIn('trusted');
    const accounts = new D1AccountRepository(env.DB);
    for (let left = editsUntilTrusted; left > 0; left--) {
      expect(await read('/account', sam)).toMatch(
        left === 1 ? /After one more approved edit,/ : new RegExp(`After ${left} more approved`),
      );
      const id = await edit(sam, 'new', `page-${left}`);
      await postForm(`/admin/review/${id}`, { action: 'approve' }, { visitor: reviewer });
    }
    expect(await read('/account', sam)).toContain('Trusted editor. Your edits go live right away');

    // Edits from before an admin set the account back to new no longer count.
    await env.DB.prepare("UPDATE users SET trust_level = 'new' WHERE id = 'u-sam'").run();
    expect(await read('/account', sam)).toContain(`After ${editsUntilTrusted} more approved`);
    const account = { id: 'u-sam', displayName: '', trustLevel: 'new', status: 'active' } as const;
    expect((await accounts.standing(account)).publishedEditCount).toBe(0);
  });

  it('shows the address of its owner, and only one link about moderation', async () => {
    const root = await signedIn('admin');
    const html = await read('/account', root);
    expect(html).toContain('u-admin@anytown.example');
    expect(html.match(/href="\/admin[^"]*"/g)).toEqual(['href="/admin"']);
    expect(html).toContain('<p>Nothing is waiting for review.</p>');
    expect(await read('/account', await signedIn('new'))).not.toContain('/admin');
  });

  it('lists only the latest edits of its owner, newest first', async () => {
    const sam = await signedIn('new', { id: 'u-sam' });
    const ron = await signedIn('trusted', { id: 'u-ron' });
    expect(await read('/account', sam)).toContain('You have no edits yet.');
    await edit(ron, 'trusted', 'of-ron');
    for (let i = 1; i <= 2; i++) await edit(sam, 'new', `page-${i}`, `Page ${i}`);
    await setStatus(await edit(sam, 'new', 'spam', 'Spam'), 'rejected');
    expect(await read('/account', sam)).not.toContain('All your edits');
    await edit(sam, 'trusted', 'oak', 'Oak');
    const html = await read('/account', sam);
    expect(listed(html)).toEqual([
      'Oak: Published',
      'Spam: Rejected',
      'Page 2: Waiting for review',
    ]);
    expect(html).toContain(
      '<a href="/account/edits?show=waiting">2 edits are waiting for review</a>',
    );
    expect(html).toContain('All your edits');
  });
});

describe('the list of your edits', () => {
  it('has all edits, or only the ones that wait, and never those of others', async () => {
    const sam = await signedIn('new', { id: 'u-sam' });
    const ron = await signedIn('trusted', { id: 'u-ron' });
    await edit(sam, 'trusted', 'oak', 'Oak');
    // The edit of a published page has the title that readers know.
    await edit(sam, 'new', 'oak', 'Another title');
    await edit(sam, 'new', 'elm', 'Elm');
    await edit(ron, 'trusted', 'of-ron');
    const all = ['Elm: Waiting for review', 'Oak: Waiting for review', 'Oak: Published'];
    expect(listed(await read('/account/edits', sam))).toEqual(all);
    expect(listed(await read('/account/edits?show=waiting', sam))).toEqual(all.slice(0, 2));
    expect(listed(await read('/account/edits?page=2', sam))).toEqual([]);
    expect(listed(await read('/account/edits?page=none', sam))).toEqual(all);
    const signedOut = await get('/account/edits?show=waiting');
    expect(signedOut.headers.get('location')).toBe(
      '/login?next=%2Faccount%2Fedits%3Fshow%3Dwaiting',
    );
  });

  it('comes in pages', async () => {
    const sam = await signedIn('trusted', { id: 'u-sam' });
    await env.DB.batch(
      Array.from({ length: 51 }, (_, i) =>
        env.DB.prepare(
          `INSERT INTO revisions (id, page_slug, author_id, source, summary, status, created_at)
           VALUES (?1, ?1, 'u-sam', '', '', 'pending', '2026-01-01T00:00:00.000Z')`,
        ).bind(`p-${String(i).padStart(2, '0')}`),
      ),
    );
    const first = await read('/account/edits', sam);
    expect(listed(first)).toHaveLength(50);
    expect(first).toContain('<a href="/account/edits?page=2">Older edits</a>');
    const second = await read('/account/edits?page=2', sam);
    // Without a title, the slug names the page.
    expect(listed(second)).toEqual(['p-00: Waiting for review']);
    expect(second).not.toContain('Older edits');
  });
});

describe('a new page that waits for review', () => {
  it('has the title of the edit in its history, and no link to the missing page', async () => {
    const sam = await signedIn('new', { id: 'u-sam' });
    const id = await edit(sam, 'new', 'old-mill', 'The Old Mill');
    for (const path of ['/edit/old-mill/history', `/edit/old-mill/revisions/${id}`]) {
      const html = await read(path, null);
      expect(html, path).toContain('The Old Mill');
      expect(html, path).not.toContain('href="/old-mill"');
    }
    await edit(sam, 'trusted', 'old-mill', 'Mill');
    for (const path of ['/edit/old-mill/history', `/edit/old-mill/revisions/${id}`])
      expect(await read(path, null), path).toContain('<a href="/old-mill">Mill</a>');
  });

  it('shows nothing of a rejected edit, except to its author and to reviewers', async () => {
    const sam = await signedIn('new', { id: 'u-sam' });
    const id = await edit(sam, 'new', 'mill', 'Buy pills');
    await setStatus(id, 'rejected');
    const path = `/edit/mill/revisions/${id}`;
    const other = await signedIn('new', { id: 'u-other' });
    for (const visitor of [null, other]) {
      expect(await read(path, visitor)).not.toContain('Buy pills');
      expect(await read('/edit/mill/history', visitor)).not.toContain('Buy pills');
    }
    for (const visitor of [sam, await signedIn('trusted')])
      expect(await read(path, visitor)).toContain('Buy pills');
  });
});

describe('a rejected edit of a page that is not published', () => {
  it('is hidden from its author after a suspension', async () => {
    const sam = await signedIn('new', { id: 'u-sam' });
    const id = await edit(sam, 'new', 'mill', 'Buy pills');
    await setStatus(id, 'rejected');
    const path = `/edit/mill/revisions/${id}`;
    expect(await read(path, sam)).toContain('<p class="breadcrumb">Buy pills <a');
    await env.DB.prepare("UPDATE users SET status = 'suspended' WHERE id = 'u-sam'").run();
    const html = await read(path, sam);
    expect(html).not.toContain('Buy pills');
    expect(html).toContain('Only reviewers and the author can see its text.');
  });

  it('never gives its title to the history or to the edit that waits', async () => {
    const sam = await signedIn('new', { id: 'u-sam' });
    const waiting = await edit(sam, 'new', 'mill', 'Old Mill');
    // The newer one, so that the order alone does not choose the title.
    const rejected = await edit(sam, 'new', 'mill', 'Buy pills');
    await setStatus(rejected, 'rejected');
    for (const visitor of [null, await signedIn('new', { id: 'u-other' })]) {
      const history = await read('/edit/mill/history', visitor);
      expect(history).toContain('<h1>History of “Old Mill”</h1>');
      expect(history).not.toContain('Buy pills');
      expect(await read(`/edit/mill/revisions/${waiting}`, visitor)).toContain(
        '<p class="breadcrumb">Old Mill <a',
      );
      const html = await read(`/edit/mill/revisions/${rejected}`, visitor);
      expect(html).toContain('<title>Edit to mill');
      expect(html).toContain('<p class="breadcrumb"><a href="/edit/mill/history">');
      for (const title of ['Buy pills', 'Old Mill']) expect(html).not.toContain(title);
    }
  });
});

describe('the overview of the moderation pages', () => {
  it('is only for accounts that may moderate', async () => {
    expect((await get('/admin')).headers.get('location')).toBe('/login?next=%2Fadmin');
    const suspended = await signedIn('moderator', { id: 'u-gone', status: 'suspended' });
    expect((await get('/admin', { visitor: suspended })).status).toBe(303);
    const refused = await get('/admin', { visitor: await signedIn('new') });
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain('section-menu');
  });

  it('has only the lists of a reviewer for a trusted account', async () => {
    const visitor = await signedIn('trusted');
    for (const path of ['/admin', '/admin/review']) {
      const menu = /<nav class="section-menu".*?<\/nav>/s.exec(await read(path, visitor))?.[0];
      expect([...(menu ?? '').matchAll(/href="([^"]+)"/g)].map(([, href]) => href)).toEqual([
        '/admin',
        '/admin/review',
        '/questions?show=answered',
        '/admin/links',
      ]);
    }
    // They have no number for these, and can't open them either.
    expect(await read('/admin', visitor)).not.toMatch(/tags?<|Protected pages/);
    for (const path of [
      '/admin/questions',
      '/admin/photos',
      '/admin/protected',
      '/admin/vocabulary',
      '/admin/vocabulary/tags',
      '/admin/accounts',
    ])
      expect((await get(path, { visitor })).status, path).toBe(403);
  });

  it('shows what waits, and so does the menu on every page of the area', async () => {
    const sam = await signedIn('new', { id: 'u-sam' });
    await edit(sam, 'new', 'mill');
    const root = await signedIn('admin');
    expect(await read('/admin', root)).toContain('<span class="count">1 waiting</span>');
    for (const [path, marked] of [
      ['/admin', 'aria-current="page">Overview'],
      ['/admin/review', 'aria-current="page">Review queue (1'],
      ['/admin/vocabulary', 'aria-current="page">Neighborhoods'],
      ['/admin/vocabulary/types/park', 'aria-current="true">Neighborhoods'],
      ['/admin/vocabulary/defaults', 'aria-current="true">Neighborhoods'],
      ['/admin/vocabulary/tags', 'aria-current="page">Tags'],
      ['/admin/vocabulary/new/tag', 'aria-current="true">Tags'],
      ['/admin/accounts', 'aria-current="page">Accounts'],
      ['/admin/accounts/u-sam', 'aria-current="true">Accounts'],
    ] as const) {
      const menu = /<nav class="section-menu".*?<\/nav>/s.exec(await read(path, root))?.[0] ?? '';
      expect(menu, path).toContain(marked);
      expect(menu, path).toContain('Review queue (1');
    }
    const refused = await get('/admin/accounts', { visitor: await signedIn('moderator') });
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain('>Tags</a>');
  });

  it('works without the numbers if nobody can count', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(D1PageRepository.prototype, 'countPendingRevisions').mockRejectedValue(new Error());
    const root = await signedIn('admin');
    const response = await get('/admin', { visitor: root });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('>Review queue</a>');
  });
});
