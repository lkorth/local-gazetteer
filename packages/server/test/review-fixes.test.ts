import { env } from 'cloudflare:workers';
import { RevisionConflictError } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { describe, expect, it } from 'vitest';
import {
  D1AccountRepository,
  D1PageRepository,
  R2HtmlStore,
  approveRevision,
  createApp,
  submitRevision,
} from '../src/index.js';
import { sha256Hex } from '../src/accounts.js';
import { admin, makeDeps, readVersion, revision, source } from './helpers.js';
import { call, get, postForm, signedIn } from './http.js';

const park = source({ title: 'Elm Park', type: 'place', tags: '[shade]' }, 'Near [[A]].\n');
const newcomer = {
  id: 'system',
  trustLevel: 'new',
  publishedEditCount: 0,
  status: 'active',
} as const;

const review = (at: string) => ({
  id: crypto.randomUUID(),
  reviewerId: admin.id,
  region: null,
  at,
});

async function setup() {
  const deps = makeDeps();
  await submitRevision(deps, revision('elm-park', park));
  const pending = await submitRevision(
    deps,
    revision('elm-park', park.replace('[[A]]', '[[B]]'), { author: newcomer }),
  );
  if (!pending.ok) throw new Error(pending.errors.join());
  const repo = new D1PageRepository(env.DB);
  const record = await readVersion(pending.revisionId);
  return { deps, repo, id: pending.revisionId, record };
}

describe('approval races', () => {
  it('cannot publish a revision that was rejected meanwhile', async () => {
    const { repo, id, record } = await setup();
    const page = (await repo.getPage('elm-park'))!;
    await repo.rejectRevision(id, review('2026-06-01T23:00:00.000Z'));
    await expect(
      repo.publishPendingRevision(
        record,
        review('2026-06-02T00:00:00.000Z'),
        { ...page, currentRevisionId: id },
        { links: ['b'], photos: [] },
      ),
    ).rejects.toBeInstanceOf(RevisionConflictError);
    expect((await repo.getPage('elm-park'))?.currentRevisionId).toBe(page.currentRevisionId);
    expect(await repo.linksOf('elm-park')).toEqual(['a']);
    expect((await repo.getRevision(id))?.status).toBe('rejected');
  });

  it('cannot approve twice, even after a newer edit', async () => {
    const { deps, repo, id, record } = await setup();
    expect((await approveRevision(deps, id, admin)).ok).toBe(true);
    const approvedPage = (await repo.getPage('elm-park'))!;
    await submitRevision(
      deps,
      revision('elm-park', park.replace('[[A]]', '[[C]]').replace('shade', 'sun')),
    );
    await expect(
      repo.publishPendingRevision(record, review('2026-06-03T00:00:00.000Z'), approvedPage, {
        links: ['b'],
        photos: [],
      }),
    ).rejects.toBeInstanceOf(RevisionConflictError);
    expect(await repo.linksOf('elm-park')).toEqual(['c']);
    expect((await repo.getPage('elm-park'))?.tags).toEqual(['sun']);
  });

  it('records a rejection only once', async () => {
    const { id } = await setup();
    const moderator = await signedIn('moderator');
    await postForm(`/admin/review/${id}`, { action: 'reject' }, { visitor: moderator });
    await postForm(`/admin/review/${id}`, { action: 'reject' }, { visitor: moderator });
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM audit_log').first('n')).toBe(1);
  });
});

describe('suspended accounts', () => {
  it('cannot review', async () => {
    const { id } = await setup();
    const visitor = await signedIn('moderator', { status: 'suspended' });
    // A suspended account has no session, so both routes send it to sign in.
    expect((await get('/admin/review', { visitor })).status).toBe(303);
    expect((await postForm(`/admin/review/${id}`, { action: 'approve' }, { visitor })).status).toBe(
      303,
    );
    expect((await new D1PageRepository(env.DB).getRevision(id))?.status).toBe('pending');
  });

  it('are not promoted, and promotion never lowers a trust level', async () => {
    const accounts = new D1AccountRepository(env.DB);
    await env.DB.prepare(
      `INSERT INTO users (id, display_name, trust_level, status, created_at) VALUES
       ('s', 'S', 'new', 'suspended', '2026-01-01'), ('m', 'M', 'moderator', 'active', '2026-01-01')`,
    ).run();
    for (const slug of ['a', 'b', 'c'])
      await submitRevision(
        makeDeps(),
        revision(slug, source({ title: slug, type: 'topic' }), {
          author: { ...newcomer, id: 's', trustLevel: 'admin' },
        }),
      );
    await accounts.recordPublishedEdit('s', testConfig.moderation);
    await accounts.recordPublishedEdit('m', testConfig.moderation);
    expect(
      await env.DB.prepare("SELECT trust_level FROM users WHERE id = 's'").first('trust_level'),
    ).toBe('new');
    expect(
      await env.DB.prepare("SELECT trust_level FROM users WHERE id = 'm'").first('trust_level'),
    ).toBe('moderator');
    await accounts.recordPublishedEdit('nobody', testConfig.moderation);
  });
});

describe('redirects from review and restore forms', () => {
  it('sends a signed-out reviewer to sign in and back to the queue, and a stale form back to the queue', async () => {
    const { id } = await setup();
    const out = await postForm(`/admin/review/${id}`, { action: 'approve' });
    expect(out.headers.get('location')).toBe('/login?next=%2Fadmin%2Freview');
    const stale = await postForm(
      `/admin/review/${id}`,
      { action: 'approve', csrf: 'old' },
      { visitor: await signedIn('moderator') },
    );
    expect(stale.headers.get('location')).toBe('/admin/review');
  });

  it('sends a stale restore form back to the revision, and refuses a restore over a newer edit', async () => {
    const deps = makeDeps({
      newId: (() => {
        let n = 0;
        return () => `r${++n}`;
      })(),
    });
    await submitRevision(deps, revision('elm-park', park));
    await submitRevision(deps, revision('elm-park', park.replace('Near', 'By')));
    const visitor = await signedIn();
    const stale = await postForm(
      '/edit/elm-park/revisions/r1/restore',
      { csrf: 'old' },
      { visitor },
    );
    expect(stale.headers.get('location')).toBe('/edit/elm-park/revisions/r1');

    const form = await (await get('/edit/elm-park/revisions/r1', { visitor })).text();
    expect(form).toContain('name="base_revision_id" value="r2"');
    await submitRevision(deps, revision('elm-park', park.replace('Near', 'Beside')));
    const response = await postForm(
      '/edit/elm-park/revisions/r1/restore',
      { base_revision_id: 'r2' },
      { visitor },
    );
    expect(response.status).toBe(409);
  });
});

describe('rejected edits', () => {
  it('show their text to reviewers and the author only', async () => {
    const { id } = await setup();
    await new D1PageRepository(env.DB).rejectRevision(id, review('2026-06-02T00:00:00.000Z'));
    const anonymous = await (await get(`/edit/elm-park/revisions/${id}`)).text();
    expect(anonymous).toContain('Only reviewers and the author can see its text.');
    expect(anonymous).not.toContain('[[B]]');
    const reviewer = await (
      await get(`/edit/elm-park/revisions/${id}`, { visitor: await signedIn('moderator') })
    ).text();
    expect(reviewer).toContain('[[B]]');
  });
});

describe('the links of recent changes', () => {
  // From the store, because these publishes don't purge the cache that serves the page.
  const links = async () => {
    const stored = await new R2HtmlStore(env.CONTENT).get('html/recent.html');
    return [...stored!.html.matchAll(/<a class="change-link" href="([^"]+)">/g)].map((m) => m[1]!);
  };

  it('lead to what each edit changed, and never to an edit that is not published', async () => {
    const { deps, id } = await setup();
    const before = await links();
    expect(before).toHaveLength(1);
    expect(before[0]).not.toContain(id);

    const repo = new D1PageRepository(env.DB);
    await repo.rejectRevision(id, review('2026-06-02T00:00:00.000Z'));
    expect(await links()).toEqual(before);

    const event = source({ title: 'Fair', type: 'event' }, 'Pies.\n');
    const first = await submitRevision(deps, revision('fair', event));
    const second = await submitRevision(deps, revision('fair', `${event}More pies.\n`));
    if (!first.ok || !second.ok) throw new Error('not published');
    const after = await links();
    expect(after).toContain(`/edit/fair/revisions/${second.revisionId}`);
    const change = await get(`/edit/fair/revisions/${second.revisionId}`);
    expect(change.status).toBe(200);
    expect(await change.text()).toMatch(/<ins>More pies\.<\/ins>/);
  });
});

describe('editor edge cases', () => {
  const form = {
    title: 'Elm Park',
    type: 'place',
    tags: 'shade',
    body: 'Near [[A]], now longer.\n',
    action: 'publish',
  };

  it('ignores a base revision that belongs to another page', async () => {
    await submitRevision(
      makeDeps({ newId: () => 'other-1' }),
      revision('other', source({ title: 'Other', type: 'topic' }, 'Secret-ish.')),
    );
    await submitRevision(makeDeps({ newId: () => 'park-1' }), revision('elm-park', park));
    const response = await postForm(
      '/edit/elm-park',
      { ...form, base_revision_id: 'other-1' },
      { visitor: await signedIn() },
    );
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain('Secret-ish.');
  });

  it('refuses an over-long page at preview, keeping the text', async () => {
    const response = await postForm(
      '/edit/elm-park',
      { ...form, body: 'x'.repeat(50_000), action: 'preview' },
      { visitor: await signedIn() },
    );
    expect(response.status).toBe(422);
    const html = await response.text();
    expect(html).toMatch(/<a href="#f-body">The page is too long by about 10,\d{3} characters\./);
    expect(html).toContain('x'.repeat(50_000));
  });

  it('tells the editor script to drop the draft of an edit that waits for review', async () => {
    const response = await postForm('/edit/elm-park', form, { visitor: await signedIn('new') });
    expect(await response.text()).toContain('<div data-clear-draft="elm-park" hidden></div>');
  });

  it('accepts a JSON content type in any case', async () => {
    const visitor = await signedIn();
    const response = await call(
      new Request('https://anytown.example/api/pages/elm-park/revisions', {
        method: 'POST',
        headers: {
          origin: 'https://anytown.example',
          cookie: visitor.cookie,
          'content-type': 'Application/JSON; charset=utf-8',
        },
        body: JSON.stringify({ source: park, baseRevisionId: null }),
      }),
    );
    expect(response.status).toBe(200);
  });
});

describe('sign-in fixes', () => {
  async function token(email: string, value: string) {
    await new D1AccountRepository(env.DB).createSignInToken({
      tokenHash: await sha256Hex(value),
      email,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      staleBefore: '2000-01-01T00:00:00.000Z',
    });
  }

  it('shows the address on the sign-in link page', async () => {
    await token('dot@anytown.example', 't1');
    expect(await (await get('/login/verify?token=t1')).text()).toContain(
      '<strong>dot@anytown.example</strong>',
    );
  });

  it('creates one account when two links for a new address are used at once', async () => {
    await token('twice@anytown.example', 'one');
    await token('twice@anytown.example', 'two');
    const [a, b] = await Promise.all(
      ['one', 'two'].map((t) =>
        postForm('/login/verify', { token: t, next: '/', display_name: 'Twice' }),
      ),
    );
    expect([a!.status, b!.status]).toEqual([303, 303]);
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM users WHERE email = 'twice@anytown.example'",
      ).first('n'),
    ).toBe(1);
  });

  it('uses the secure cookie over plain HTTP unless the server is local and in development', async () => {
    await signedIn('trusted', { id: 'dot' });
    await token('dot@anytown.example', 'plain');
    const response = await postForm(
      '/login/verify',
      { token: 'plain', next: '/' },
      { origin: 'http://anytown.example' },
    );
    expect(response.headers.get('set-cookie')).toMatch(/^__Host-session=.*; Secure;/);
  });

  it('replaces the old session at a new sign-in', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    await token('dot@anytown.example', 'again');
    await postForm('/login/verify', { token: 'again', next: '/' }, { visitor });
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions').first('n')).toBe(1);
  });

  it('does not point to the development mailbox when the instance has its own mailer', async () => {
    const handler = createApp(testConfig, { mailer: () => ({ send: async () => {} }) });
    const response = await postForm(
      '/login',
      { email: 'dot@anytown.example' },
      { origin: 'http://localhost:8787', bindings: { ...env, LOCAL_DEV: 'true' }, handler },
    );
    expect(await response.text()).not.toContain('/login/dev-mailbox');
  });
});

describe('suspension', () => {
  const suspend = (id: string) =>
    env.DB.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").bind(id).run();
  const sessionsOf = (id: string) =>
    env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(id).first('n');

  it('deletes every session of the account and no other', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const other = await signedIn('trusted', { id: 'ron' });
    await new D1AccountRepository(env.DB).createSession({
      idHash: 'second-browser',
      accountId: 'dot',
      csrfToken: 'x',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(await sessionsOf('dot')).toBe(2);
    await suspend('dot');
    expect(await sessionsOf('dot')).toBe(0);
    expect(await sessionsOf('ron')).toBe(1);
    expect((await get('/account', { visitor })).headers.get('location')).toBe(
      '/login?next=%2Faccount',
    );
    expect((await get('/account', { visitor: other })).status).toBe(200);
  });

  it('refuses to sign in a suspended account, after the link is used', async () => {
    await signedIn('trusted', { id: 'dot', status: 'suspended' });
    await env.DB.prepare('DELETE FROM sessions').run();
    await new D1AccountRepository(env.DB).createSignInToken({
      tokenHash: await sha256Hex('susp'),
      email: 'dot@anytown.example',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      staleBefore: '2000-01-01T00:00:00.000Z',
    });
    // The sign-in form does not tell that the address belongs to a suspended account.
    const sent = await postForm(
      '/login',
      { email: 'dot@anytown.example' },
      { origin: 'http://localhost:8787', bindings: { ...env, LOCAL_DEV: 'true' } },
    );
    expect(await sent.text()).not.toContain('suspended');

    const response = await postForm('/login/verify', { token: 'susp', next: '/' });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('This account is suspended');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await sessionsOf('dot')).toBe(0);
    expect((await postForm('/login/verify', { token: 'susp', next: '/' })).status).toBe(400);
  });
});
