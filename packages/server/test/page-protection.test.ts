import { env } from 'cloudflare:workers';
import type { TrustLevel } from '@local-gazetteer/core';
import { ProtectedPageError, TRUST_LEVELS, canProtectPages } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  D1AccountRepository,
  D1PageProtection,
  D1PageRepository,
  D1VocabularyRepository,
  approveRevision,
  createPublishDeps,
  submitRevision,
  syncDescriptionTitles,
} from '../src/index.js';
import {
  ORIGIN,
  admin,
  makeDeps,
  pauseBefore,
  readVersion,
  revision,
  source,
  waitingKeys,
} from './helpers.js';
import { conflictsIn, formIn } from './editor-form.js';
import type { Visitor } from './http.js';
import { call, get, postForm, signedIn } from './http.js';

const LIST = '/admin/protected';
const FORM = `${LIST}/guide`;
/** What editors read about a protected page, and what moderators read. */
const NEEDS_APPROVAL = 'Every change to this page needs approval';
const PROTECTED = 'This page is protected';

const protection = () => new D1PageProtection(env.DB);
const repo = () => new D1PageRepository(env.DB);
const text = (body: string, title = 'Guide') => source({ title, type: 'topic' }, body);
const read = async (path: string, visitor: Visitor | null) => (await get(path, { visitor })).text();
const statusOf = async (id: string) => (await repo().getRevision(id))?.status;
const setRole = (id: string, level: TrustLevel) =>
  env.DB.prepare('UPDATE users SET trust_level = ? WHERE id = ?').bind(level, id).run();

const suspend = (id: string) =>
  env.DB.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").bind(id).run();

/** Does `change` when the next request gets to `method`, before the call goes on. */
function during(method: keyof D1PageRepository & string, change: () => Promise<unknown>) {
  const original = D1PageRepository.prototype[method] as (...args: never[]) => Promise<unknown>;
  vi.spyOn(D1PageRepository.prototype, method as 'needsApproval').mockImplementationOnce(
    async function (this: D1PageRepository, ...args: unknown[]) {
      await change();
      return original.apply(this, args as never[]) as never;
    },
  );
}

/** The page as it is live. */
async function live(slug = 'guide'): Promise<string> {
  const page = await repo().getPage(slug);
  const current = page && (await readVersion(page.currentRevisionId));
  return current?.source.split('---\n\n')[1] ?? '';
}

const request = () => makeDeps({ newId: () => crypto.randomUUID() });

/** An edit of this account, with the role that its request read. */
const edit = (
  id: string,
  trustLevel: TrustLevel,
  body: string,
  { deps = request(), slug = 'guide', publishedEditCount = 0 } = {},
) =>
  submitRevision(
    deps,
    revision(slug, text(body), {
      author: { id, trustLevel, status: 'active', publishedEditCount },
    }),
  );

async function pendingEdit(id: string, trustLevel: TrustLevel, body: string, slug?: string) {
  const result = await edit(id, trustLevel, body, slug ? { slug } : {});
  if (!result.ok || result.status !== 'pending') throw new Error('The edit does not wait');
  return result.revisionId;
}

/** Protects a page, or stops it, as a moderator who just opened the form. */
async function protect(slug = 'guide', needsApproval = true, actorId = 'u-mo') {
  const page = await protection().find(slug);
  if (!page) throw new Error(`no page ${slug}`);
  const outcome = await protection().change(page, needsApproval, {
    actorId,
    reason: 'The rules for everyone',
    region: null,
    now: new Date(),
    newId: () => crypto.randomUUID(),
  });
  expect(outcome).toBe('changed');
}

async function auditRows() {
  const { results } = await env.DB.prepare(
    'SELECT actor_id, action, target, detail FROM audit_log ORDER BY rowid',
  ).all<{ actor_id: string; action: string; target: string; detail: string | null }>();
  return results;
}

let mo: Visitor;
let sam: Visitor;
let first: string;
beforeEach(async () => {
  mo = await signedIn('moderator', { id: 'u-mo', name: 'Mo' });
  sam = await signedIn('trusted', { id: 'u-sam', name: 'Sam' });
  const result = await submitRevision(request(), revision('guide', text('One.')));
  if (!result.ok) throw new Error(result.errors.join());
  first = result.revisionId;
});
afterEach(() => vi.restoreAllMocks());

describe('an edit of a protected page', () => {
  it.each(TRUST_LEVELS)('by a %s account goes live only with the rights for it', async (level) => {
    await signedIn(level, { id: 'u-any' });
    await protect();
    const enough = { publishedEditCount: testConfig.moderation.editsUntilTrusted };
    const result = await edit('u-any', level, 'Two.', enough);
    expect(result).toMatchObject(
      canProtectPages(level)
        ? { ok: true, status: 'published' }
        : { ok: true, status: 'pending', needsModerator: true },
    );
    expect(await live()).toBe(canProtectPages(level) ? 'Two.' : 'One.');
  });

  it.each(TRUST_LEVELS)(
    'is refused by the database for a %s account in the same way',
    async (level) => {
      await signedIn(level, { id: 'u-any' });
      await protect();
      // The request believes that its author is an admin.
      const result = await edit('u-any', 'admin', 'Two.');
      expect(result).toMatchObject({ status: canProtectPages(level) ? 'published' : 'pending' });
    },
  );

  it('goes live at once again after the protection ends, and other pages never wait', async () => {
    await protect();
    expect(await edit('u-sam', 'trusted', 'Mine.', { slug: 'other' })).toMatchObject({
      status: 'published',
    });
    await protect('guide', false);
    expect(await edit('u-sam', 'trusted', 'Two.')).toMatchObject({ status: 'published' });
  });

  it('waits if someone protects the page while a trusted account publishes', async () => {
    const deps = request();
    const point = pauseBefore(deps.repo, 'publishRevision');
    const result = edit('u-sam', 'trusted', 'Two.', { deps });
    await point.reachedBy(result);
    await protect();
    point.resume();
    const stored = await result;
    expect(stored).toMatchObject({ ok: true, status: 'pending', needsModerator: true });
    if (stored.ok) expect(await statusOf(stored.revisionId)).toBe('pending');
    expect(await live()).toBe('One.');
    expect(deps.purger.calls).toEqual([]);
    expect(await waitingKeys()).toEqual([]);
  });

  it.each([
    ['stops being a moderator', () => setRole('u-mo', 'trusted')],
    ['is suspended', () => suspend('u-mo')],
  ])('waits if its author %s while it is published', async (_, change) => {
    await protect();
    const deps = request();
    const point = pauseBefore(deps.repo, 'publishRevision');
    const result = edit('u-mo', 'moderator', 'Two.', { deps });
    await point.reachedBy(result);
    await change();
    point.resume();
    expect(await result).toMatchObject({ ok: true, status: 'pending' });
    expect(await live()).toBe('One.');
  });

  /** A trusted person's edit from the editor, based on the first version. */
  const publishAsSam = (slug = 'guide', base = first, body = 'Sams text.') =>
    postForm(
      `/edit/${slug}`,
      { title: 'Guide', type: 'topic', body, action: 'publish', base_revision_id: base },
      { visitor: sam },
    );
  const countPending = () => repo().countPendingRevisions({ withoutProtected: false });

  it.each([
    ['edits and then protects', [() => edit('u-mo', 'moderator', 'Two.'), () => protect()]],
    ['protects and then edits', [() => protect(), () => edit('u-mo', 'moderator', 'Two.')]],
  ])('is a conflict if someone %s the page while it is published', async (_, steps) => {
    during('publishRevision', async () => {
      for (const step of steps) await step();
    });
    const response = await publishAsSam();
    expect(response.status).toBe(409);
    const html = await response.text();
    expect(html).toContain('Sams text.');
    expect(html).toContain(NEEDS_APPROVAL);
    expect(html).not.toContain('data-clear-draft');
    expect(await countPending()).toBe(0);
    expect(await live()).toBe('Two.');

    // Both changed the same line. With an answer, the form starts from the new version, so its edit
    // can be approved.
    const form = { title: 'Guide', type: 'topic', body: 'Sams text.', base_revision_id: first };
    const choice = { [`choice_${conflictsIn(html)[0]}`]: 'mine', action: 'combine' };
    const chosen = await postForm('/edit/guide', { ...form, ...choice }, { visitor: sam });
    const again = formIn(await chosen.text());
    const sent = await postForm('/edit/guide', { ...again, action: 'publish' }, { visitor: sam });
    expect(sent.status).toBe(200);
    expect(await countPending()).toBe(1);
    const [waiting] = await repo().pendingRevisions(1, { withoutProtected: false });
    expect(await approveRevision(request(), waiting?.id ?? '', mo)).toMatchObject({ ok: true });
    expect(await live()).toContain('Sams text.');
  });

  it('is a conflict if the page changes after the database refused to publish', async () => {
    const { publishRevision } = D1PageRepository.prototype;
    vi.spyOn(D1PageRepository.prototype, 'publishRevision').mockImplementationOnce(async function (
      this: D1PageRepository,
      ...args
    ) {
      await protect();
      try {
        return await publishRevision.apply(this, args);
      } catch (error) {
        expect(error).toBeInstanceOf(ProtectedPageError);
        expect(await edit('u-mo', 'moderator', 'Two.')).toMatchObject({ status: 'published' });
        throw error;
      }
    });
    const response = await publishAsSam();
    expect(response.status).toBe(409);
    expect(await response.text()).toContain(NEEDS_APPROVAL);
    expect(await countPending()).toBe(0);
  });

  it('is a conflict if someone creates and protects the same new page first', async () => {
    during('publishRevision', async () => {
      await edit('u-mo', 'moderator', 'First.', { slug: 'other' });
      await protect('other');
    });
    const response = await publishAsSam('other', '');
    expect(response.status).toBe(409);
    expect(await response.text()).toContain(NEEDS_APPROVAL);
    expect(await countPending()).toBe(0);
    expect(await live('other')).toBe('First.');
  });

  it('tells a moderator who lost the role about the approval, also after a conflict', async () => {
    await protect();
    during('publishRevision', async () => {
      await edit('system', 'admin', 'Two.');
      await setRole('u-mo', 'trusted');
    });
    const response = await postForm(
      '/edit/guide',
      { title: 'Guide', type: 'topic', body: 'Mine.', action: 'publish', base_revision_id: first },
      { visitor: mo },
    );
    expect(response.status).toBe(409);
    expect(await response.text()).toContain(NEEDS_APPROVAL);
  });

  it('is published by the engine itself when the entry of the page gets a new name', async () => {
    const described = (title: string) => source({ title, type: 'description' }, 'Green.');
    await submitRevision(request(), revision('types/park', described('Park')));
    await protect('types/park');
    await env.DB.prepare("UPDATE vocabulary SET name = 'Garden' WHERE slug = 'park'").run();
    const deps = await createPublishDeps(env, testConfig, { origin: ORIGIN, cache: null });
    expect(await syncDescriptionTitles(deps)).toEqual({ renamed: ['types/park'], skipped: [] });
    expect((await repo().getPage('types/park'))?.title).toBe('Garden');
    expect(await repo().needsApproval('types/park')).toBe(true);
  });

  it('says in the editor that it will wait, also after a preview, but not to a moderator', async () => {
    const newcomer = await signedIn('new');
    expect(await read('/edit/guide', sam)).not.toContain(NEEDS_APPROVAL);
    await protect();
    for (const visitor of [sam, newcomer]) {
      expect(await read('/edit/guide', visitor)).toContain(NEEDS_APPROVAL);
      const preview = await postForm(
        '/edit/guide',
        { title: 'Guide', type: 'topic', body: 'Two.', action: 'preview' },
        { visitor },
      );
      expect(await preview.text()).toContain(NEEDS_APPROVAL);
    }
    expect(await read('/edit/guide', mo)).not.toContain(NEEDS_APPROVAL);
    expect(await read('/edit/other', sam)).not.toContain(NEEDS_APPROVAL);
  });

  it('gives a trusted author a message about the page, and not about new accounts', async () => {
    await protect();
    const response = await postForm(
      '/edit/guide',
      { title: 'Guide', type: 'topic', body: 'Two.', action: 'publish', base_revision_id: first },
      { visitor: sam },
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('Your edit is waiting for review');
    expect(html).toContain(NEEDS_APPROVAL);
    expect(html).not.toContain('new account');
    expect(html).toContain('data-clear-draft="guide"');
  });

  it('waits after a restore too, and the button says so', async () => {
    await submitRevision(request(), revision('guide', text('Two.')));
    const path = `/edit/guide/revisions/${first}`;
    expect(await read(path, sam)).toContain('Restoring publishes this version again');
    await protect();
    expect(await read(path, sam)).toContain('Restoring sends this version as a new edit.');
    expect(await read(path, mo)).toContain('Restoring publishes this version again');
    const restored = await postForm(`${path}/restore`, {}, { visitor: sam });
    expect(await restored.text()).toContain(NEEDS_APPROVAL);
    expect(await live()).toBe('Two.');
    expect((await postForm(`${path}/restore`, {}, { visitor: mo })).status).toBe(303);
    expect(await live()).toBe('One.');
  });

  it('waits after the JSON API too', async () => {
    await protect();
    const post = (visitor: Visitor, body: string) =>
      call(
        new Request(`${ORIGIN}/api/pages/guide/revisions`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: visitor.cookie },
          body: JSON.stringify({ source: text(body), baseRevisionId: first }),
        }),
      );
    const waits = await post(sam, 'Two.');
    expect(waits.status).toBe(202);
    expect(await waits.json()).toMatchObject({ status: 'pending', needsModerator: true });
    expect((await post(mo, 'Three.')).status).toBe(200);
  });
});

describe('the review of a protected page', () => {
  const decide = (id: string, action: string, visitor: Visitor) =>
    postForm(`/admin/review/${id}`, { action }, { visitor });

  it('is only for moderators, also for an edit from before the protection', async () => {
    const newcomer = await signedIn('new', { id: 'u-new' });
    const id = await pendingEdit(newcomer.id, 'new', 'Two.');
    expect(await read('/admin/review', sam)).toContain(`/admin/review/${id}`);
    await protect();
    for (const action of ['approve', 'reject']) {
      const refused = await decide(id, action, sam);
      expect(refused.status).toBe(403);
      expect(await refused.text()).toContain('This edit needs a moderator');
    }
    const opened = await get(`/admin/review/${id}`, { visitor: sam });
    expect(opened.status).toBe(403);
    expect(await opened.text()).toContain('This edit needs a moderator');
    expect(await statusOf(id)).toBe('pending');

    const direct = await get(`/admin/review/${id}`, { visitor: mo });
    expect(direct.headers.get('location')).toBe('/admin/review');
    expect((await decide(id, 'approve', mo)).status).toBe(303);
    expect(await live()).toBe('Two.');
    expect((await auditRows()).map((r) => [r.actor_id, r.action, r.target])).toEqual([
      ['u-mo', 'page.protection', 'guide'],
      ['u-mo', 'revision.approve', id],
    ]);
  });

  it('answers the address of an edit like the queue does', async () => {
    const id = await pendingEdit((await signedIn('new', { id: 'u-new' })).id, 'new', 'Two.');
    const path = `/admin/review/${id}`;
    expect((await get(path)).headers.get('location')).toBe('/login?next=%2Fadmin%2Freview');
    expect((await get(path, { visitor: sam })).headers.get('location')).toBe('/admin/review');
    const other = await signedIn('new', { id: 'u-other' });
    expect((await get(path, { visitor: other })).status).toBe(403);
    expect((await get('/admin/review/nope', { visitor: sam })).status).toBe(404);
    // Nobody has to decide any more, so nobody needs a moderator.
    await decide(id, 'reject', sam);
    await protect();
    expect((await get(path, { visitor: sam })).status).toBe(303);
  });

  it('leaves the edits out of the queue and the numbers of a trusted account', async () => {
    const newcomer = await signedIn('new', { id: 'u-new' });
    await protect();
    const own = await pendingEdit(sam.id, 'trusted', 'Two.');
    const open = await pendingEdit(newcomer.id, 'new', 'Hello.', 'other');

    const queue = await read('/admin/review', sam);
    expect(queue).toContain(`/admin/review/${open}`);
    expect(queue).not.toContain(own);
    expect(await read('/account', sam)).toContain('<p>One edit is waiting for review.</p>');
    // Their own edit still shows on their own page.
    expect(await read('/account', sam)).toContain('One edit is waiting for review');

    const all = await read('/admin/review', mo);
    expect(all).toContain(`/admin/review/${own}`);
    expect(all).toContain('Review queue (2');
    expect(all.split(PROTECTED)).toHaveLength(2);
    expect(await read('/account', mo)).toContain('<p>2 edits are waiting for review.</p>');
  });

  it('counts an approved edit toward the role of a new account', async () => {
    const newcomer = await signedIn('new', { id: 'u-new' });
    await protect();
    for (let i = 0; i < testConfig.moderation.editsUntilTrusted; i++)
      await decide(await pendingEdit(newcomer.id, 'new', `Text ${i}.`), 'approve', mo);
    const found = await new D1AccountRepository(env.DB).findByEmail('u-new@anytown.example');
    expect(found?.trustLevel).toBe('trusted');
  });

  it('refuses a trusted reviewer if someone protects the page during the approval', async () => {
    const id = await pendingEdit((await signedIn('new', { id: 'u-new' })).id, 'new', 'Two.');
    const deps = request();
    const point = pauseBefore(deps.repo, 'publishPendingRevision');
    const result = approveRevision(deps, id, sam);
    await point.reachedBy(result);
    await protect();
    point.resume();
    expect(await result).toMatchObject({ ok: false, refused: true });
    expect(await statusOf(id)).toBe('pending');
    expect(await live()).toBe('One.');
    expect((await auditRows()).map((r) => r.action)).toEqual(['page.protection']);
  });

  it('leaves out an edit whose page gets protected while the queue is read', async () => {
    const newcomer = await signedIn('new', { id: 'u-new' });
    const hidden = await pendingEdit(newcomer.id, 'new', 'Two.');
    const open = await pendingEdit(newcomer.id, 'new', 'Hello.', 'other');
    during('needsApproval', () => protect());
    const queue = await read('/admin/review', sam);
    expect(queue).toContain(`/admin/review/${open}`);
    expect(queue).not.toContain(hidden);
  });

  describe.each([
    ['approve', 'publishPendingRevision'],
    ['reject', 'rejectRevision'],
  ] as const)('a refusal in the middle of a request to %s', (action, method) => {
    const LOST = 'You can no longer review edits';
    const MODERATOR = 'This edit needs a moderator';
    const BACK = 'Back to the review queue';

    /** `mo` or `sam` decides while `change` happens. Nothing may be decided. */
    async function refusal(
      isProtected: boolean,
      who: 'mo' | 'sam',
      change: () => Promise<unknown>,
    ) {
      const id = await pendingEdit((await signedIn('new', { id: 'u-new' })).id, 'new', 'Two.');
      if (isProtected) await protect();
      during(method, change);
      const response = await decide(id, action, who === 'mo' ? mo : sam);
      expect(await statusOf(id)).toBe('pending');
      expect(await live()).toBe('One.');
      expect((await auditRows()).filter((r) => r.action.startsWith('revision.'))).toEqual([]);
      return response;
    }

    it.each([
      ['sam', 'suspended', false, () => suspend('u-sam')],
      ['sam', 'demoted', false, () => setRole('u-sam', 'new')],
      ['mo', 'suspended', false, () => suspend('u-mo')],
      ['mo', 'suspended', true, () => suspend('u-mo')],
      ['mo', 'demoted to new', true, () => setRole('u-mo', 'new')],
    ] as const)('tells %s, now %s, only that it is over (protected: %s)', async (...row) => {
      const [who, , isProtected, change] = row;
      const response = await refusal(isProtected, who, change);
      expect(response.status).toBe(403);
      const html = await response.text();
      expect(html).toContain(LOST);
      expect(html).not.toContain(MODERATOR);
      expect(html).not.toContain(BACK);
      expect(html).not.toContain('section-menu');
    });

    it('explains the protection to someone who is still a trusted editor', async () => {
      const response = await refusal(false, 'sam', () => protect());
      expect(response.status).toBe(403);
      const html = await response.text();
      expect(html).toContain(MODERATOR);
      expect(html).toContain(BACK);
    });

    it('explains the protection to a moderator who is now a trusted editor', async () => {
      const response = await refusal(true, 'mo', () => setRole('u-mo', 'trusted'));
      expect(response.status).toBe(403);
      expect(await response.text()).toContain(MODERATOR);
    });

    it('leads back to the queue if the protection ended again', async () => {
      // The look at the current state after the refusal comes with `find`.
      const { find } = D1AccountRepository.prototype;
      vi.spyOn(D1AccountRepository.prototype, 'find').mockImplementationOnce(async function (
        this: D1AccountRepository,
        ...args
      ) {
        await protect('guide', false);
        return find.apply(this, args);
      });
      const response = await refusal(false, 'sam', () => protect());
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe('/admin/review');
    });
  });

  it.each([
    ['approve', 'reject'],
    ['reject', 'approve'],
    ['approve', 'approve'],
    ['reject', 'reject'],
  ] as const)('writes one audit row if a decision to %s comes before one to %s', async (a, b) => {
    const id = await pendingEdit((await signedIn('new', { id: 'u-new' })).id, 'new', 'Two.');
    const run = async (action: 'approve' | 'reject', pages: D1PageRepository, by: string) =>
      action === 'approve'
        ? (await approveRevision({ ...request(), repo: pages }, id, { id: by })).ok
        : pages.rejectRevision(id, {
            ...{ id: crypto.randomUUID(), reviewerId: by, region: null },
            at: new Date().toISOString(),
          });
    const pages = repo();
    const method = b === 'approve' ? 'publishPendingRevision' : 'rejectRevision';
    const point = pauseBefore(pages, method);
    const late = run(b, pages, 'u-mo');
    await point.reachedBy(late);
    expect(await run(a, repo(), 'u-sam')).toBe(true);
    point.resume();
    expect(await late).toBe(false);
    expect(await statusOf(id)).toBe(a === 'approve' ? 'published' : 'rejected');
    expect(await live()).toBe(a === 'approve' ? 'Two.' : 'One.');
    expect(await waitingKeys()).toEqual([]);
    expect((await auditRows()).map((r) => [r.actor_id, r.action, r.target])).toEqual([
      ['u-sam', `revision.${a}`, id],
    ]);
  });

  it('refuses a moderator who loses the role during the review', async () => {
    await protect();
    const id = await pendingEdit(sam.id, 'trusted', 'Two.');
    const deps = request();
    const point = pauseBefore(deps.repo, 'publishPendingRevision');
    const result = approveRevision(deps, id, mo);
    await point.reachedBy(result);
    await setRole('u-mo', 'trusted');
    point.resume();
    expect(await result).toMatchObject({ ok: false, refused: true });
    expect(await statusOf(id)).toBe('pending');
  });
});

describe('protecting a page', () => {
  const send = async (
    form: { needs_approval?: string; reason?: string; version?: string; csrf?: string } = {},
    { visitor = mo as Visitor | null, path = FORM } = {},
  ) =>
    postForm(
      path,
      {
        needs_approval: 'true',
        reason: 'Because',
        version: (await protection().find('guide'))?.version ?? '',
        ...form,
      },
      { visitor },
    );

  it('needs a reason, and writes both changes to the audit log', async () => {
    const response = await send({ reason: ' The rules\r\nfor everyone ' });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(FORM);
    expect(await repo().needsApproval('guide')).toBe(true);
    const list = await read(LIST, mo);
    expect(list).toContain(`<a href="${FORM}">Guide</a>`);
    expect(list).toContain('The rules\nfor everyone');

    expect((await send({ needs_approval: 'false', reason: 'Calm' })).status).toBe(303);
    expect(await repo().needsApproval('guide')).toBe(false);
    expect(await read(LIST, mo)).not.toContain(FORM);
    expect((await auditRows()).map((r) => ({ ...r, detail: JSON.parse(r.detail ?? '') }))).toEqual([
      {
        ...{ actor_id: 'u-mo', action: 'page.protection', target: 'guide' },
        detail: { needsApproval: [false, true], reason: 'The rules\nfor everyone' },
      },
      {
        ...{ actor_id: 'u-mo', action: 'page.protection', target: 'guide' },
        detail: { needsApproval: [true, false], reason: 'Calm' },
      },
    ]);
    const page = await read(FORM, mo);
    expect(page.indexOf('Mo stopped protecting')).toBeLessThan(page.indexOf('Mo protected'));
    expect(page.indexOf('Mo stopped protecting')).toBeGreaterThan(0);
  });

  it('makes no stored page stale', async () => {
    const before = await repo().siteVersion();
    await send();
    expect(await repo().siteVersion()).toBe(before);
    expect(await waitingKeys()).toEqual([]);
  });

  it('is only for moderators and admins', async () => {
    const newcomer = await signedIn('new');
    for (const visitor of [sam, newcomer]) {
      for (const path of [LIST, FORM, `${LIST}/nothing`])
        expect((await get(path, { visitor })).status, path).toBe(403);
      expect((await send({}, { visitor })).status).toBe(403);
      expect(await read('/edit/guide/history', visitor)).not.toContain(LIST);
    }
    expect(await read('/edit/guide/history', null)).not.toContain(LIST);
    expect((await get(FORM)).headers.get('location')).toBe(
      `/login?next=${encodeURIComponent(FORM)}`,
    );
    expect(await repo().needsApproval('guide')).toBe(false);
    const root = await signedIn('admin');
    expect((await send({}, { visitor: root })).status).toBe(303);
  });

  it('starts at the history of the page, for a moderator', async () => {
    expect(await read('/edit/guide/history', mo)).toContain(`href="${FORM}"`);
    expect(await read('/edit/guide/history', mo)).not.toContain(PROTECTED);
    await protect();
    expect(await read('/edit/guide/history', mo)).toContain(PROTECTED);
    expect(await read('/edit/guide/history', sam)).not.toContain(PROTECTED);
  });

  it('works only for pages that exist', async () => {
    await pendingEdit((await signedIn('new', { id: 'u-new' })).id, 'new', 'Hello.', 'other');
    for (const slug of ['other', 'nothing', 'areas/old-town']) {
      const path = `${LIST}/${slug}`;
      expect((await get(path, { visitor: mo })).status, path).toBe(404);
      expect((await send({}, { path })).status, path).toBe(404);
    }
    expect(await read('/edit/other/history', mo)).not.toContain(LIST);
    await expect(
      env.DB.prepare("INSERT INTO protected_pages (slug) VALUES ('nothing')").run(),
    ).rejects.toThrow(/FOREIGN KEY/);
  });

  it('keeps the reason after every problem', async () => {
    const long = 'x'.repeat(501);
    for (const [form, visitor, status, problem] of [
      [{ reason: long }, mo, 422, 'Your reason must be'],
      [{ needs_approval: 'maybe', reason: 'Kept' }, mo, 422, 'Choose whether'],
      [{ csrf: 'old', reason: 'Kept' }, mo, 403, 'Your session changed'],
      [
        { version: 'old', reason: 'Kept' },
        mo,
        409,
        'Someone else changed this while you had it open',
      ],
      [{ reason: 'Kept' }, null, 401, 'You’re signed out'],
    ] as const) {
      const response = await send(form, { visitor });
      expect(response.status, problem).toBe(status);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const html = await response.text();
      expect(html).toContain(problem);
      expect(html).toContain(`\n${form.reason}</textarea>`);
    }
    expect((await send({ reason: ' ' })).status).toBe(422);
    expect(await auditRows()).toEqual([]);
  });

  it('refuses a form from before another change, also if the page is as it was', async () => {
    await protect();
    await protect('guide', false);
    const stale = await send({ version: '', reason: 'Kept' });
    expect(stale.status).toBe(409);
    expect(await repo().needsApproval('guide')).toBe(false);
    // The form that came back carries the current version.
    const version = /name="version" value="([^"]*)"/.exec(await stale.text())?.[1] ?? '';
    expect((await send({ version, reason: 'Kept' })).status).toBe(303);
  });

  it('does not offer to undo what someone else did with the same goal', async () => {
    await protect();
    const response = await send({ version: '', reason: 'Not kept' });
    expect(response.status).toBe(409);
    const html = await response.text();
    expect(html).toContain(
      'Someone else already protected this page, so there’s nothing left to do.',
    );
    expect(html).not.toContain('Not kept');
    expect(html).toContain('name="needs_approval" value="false"');
    await protect('guide', false);
    const ended = await send({ version: 'old', needs_approval: 'false' });
    expect(await ended.text()).toContain('Someone else already stopped protecting this page');
  });

  it('lets only one of two changes at the same moment through', async () => {
    const page = await protection().find('guide');
    if (!page) throw new Error('no page');
    const change = (actorId: string) =>
      protection().change(page, true, {
        ...{ actorId, reason: 'a', region: null, now: new Date() },
        newId: () => crypto.randomUUID(),
      });
    const outcomes = await Promise.all([change('u-mo'), change('system')]);
    expect(outcomes.sort()).toEqual(['changed', 'conflict']);
    expect(await auditRows()).toHaveLength(1);
  });

  it.each([
    ['conflict', () => protect(), 409, 'Someone else already protected this page'],
    [
      'not-moderator',
      () => setRole('u-mo', 'trusted'),
      403,
      'Only moderators and admins can protect pages',
    ],
  ] as const)('handles a %s in the middle of the request', async (_, meanwhile, status, says) => {
    const { change } = D1PageProtection.prototype;
    vi.spyOn(D1PageProtection.prototype, 'change').mockImplementationOnce(async function (
      this: D1PageProtection,
      ...args
    ) {
      await meanwhile();
      return change.apply(this, args);
    });
    const response = await send();
    expect(response.status).toBe(status);
    const html = await response.text();
    expect(html).toContain(says);
    if (status === 403) expect(html).not.toContain('section-menu');
  });

  it.each([
    [false, "DELETE FROM protected_pages WHERE slug = 'guide'"],
    [true, "INSERT INTO protected_pages (slug) VALUES ('guide')"],
  ])('refuses a change to %s if SQL made it already, without an audit row', async (goal, sql) => {
    if (!goal) await env.DB.exec("INSERT INTO protected_pages (slug) VALUES ('guide')");
    const page = await protection().find('guide');
    expect(page).toMatchObject({ version: '', needsApproval: !goal });
    await env.DB.exec(sql);
    const by = { actorId: 'u-mo', reason: 'a', region: null, now: new Date() };
    const outcome = await protection().change(page!, goal, { ...by, newId: () => 'log-1' });
    expect(outcome).toBe('conflict');
    expect(await auditRows()).toEqual([]);
    expect(await repo().needsApproval('guide')).toBe(goal);
  });

  it('passes on any other error', async () => {
    const page = { slug: 'guide', version: '' };
    const by = { actorId: 'u-mo', reason: 'a', region: null, now: new Date() };
    await protection().change(page, true, { ...by, newId: () => 'log-1' });
    const again = { ...page, version: 'log-1' };
    await expect(
      protection().change(again, false, { ...by, newId: () => 'log-1' }),
    ).rejects.toThrow(/UNIQUE/);
  });

  it('stays with the description of an entry that is retired and used again', async () => {
    const described = source({ title: 'Old Town', type: 'description' }, 'Old.');
    await submitRevision(request(), revision('areas/old-town', described));
    await protect('areas/old-town');
    const status = (value: string) =>
      env.DB.prepare("UPDATE vocabulary SET status = ? WHERE slug = 'old-town'").bind(value).run();
    await status('retired');
    expect(await read(LIST, mo)).toContain(`${LIST}/areas/old-town`);
    expect((await get(`${LIST}/areas/old-town`, { visitor: mo })).status).toBe(200);
    // Nobody can edit it, a moderator neither.
    const vocabulary = await new D1VocabularyRepository(env.DB).load();
    const changed = revision('areas/old-town', described.replace('Old.', 'New.'));
    expect(await submitRevision({ ...request(), vocabulary }, changed)).toMatchObject({
      ok: false,
    });
    await status('active');
    const author = { ...admin, id: 'u-sam', trustLevel: 'trusted' } as const;
    expect(await submitRevision(request(), { ...changed, author })).toMatchObject({
      status: 'pending',
    });
  });

  it('shows who protected a page as long as the audit log says so', async () => {
    await protect();
    expect(await protection().list()).toEqual([
      {
        slug: 'guide',
        title: 'Guide',
        change: {
          ...{ actorName: 'Mo', needsApproval: true, reason: 'The rules for everyone' },
          at: expect.any(String) as string,
        },
      },
    ]);
    await env.DB.exec('DELETE FROM audit_log');
    expect(await protection().list()).toEqual([{ slug: 'guide', title: 'Guide', change: null }]);
    expect((await send({ needs_approval: 'false' })).status).toBe(303);
  });
});
