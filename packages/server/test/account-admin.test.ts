import { env } from 'cloudflare:workers';
import type { AccountStatus, TrustLevel } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../src/accounts.js';
import {
  D1AccountAdmin,
  D1AccountRepository,
  D1UserRepository,
  submitRevision,
} from '../src/index.js';
import { makeDeps, revision, source } from './helpers.js';
import type { Visitor } from './http.js';
import { get, postForm, signedIn } from './http.js';

const BASE = '/admin/accounts';
const accounts = () => new D1AccountAdmin(env.DB);

afterEach(() => vi.restoreAllMocks());

let root: Visitor;
let sam: Visitor;
beforeEach(async () => {
  root = await signedIn('admin', { id: 'u-root', name: 'Root' });
  sam = await signedIn('trusted', { id: 'u-sam', name: 'Sam' });
});

const row = (id: string) =>
  env.DB.prepare('SELECT trust_level, status, version FROM users WHERE id = ?')
    .bind(id)
    .first<{ trust_level: TrustLevel; status: AccountStatus; version: number }>();

const sessionsOf = (id: string) =>
  env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(id).first('n');

const versionOf = async (id: string) => String((await row(id))?.version);

async function auditRows() {
  const { results } = await env.DB.prepare(
    'SELECT actor_id, action, target, detail FROM audit_log ORDER BY created_at, rowid',
  ).all<{ actor_id: string; action: string; target: string; detail: string }>();
  return results.map((r) => ({ ...r, detail: JSON.parse(r.detail) as unknown }));
}

/** Sends one of the two forms with the current version, as an admin who just opened the page. */
async function send(
  id: string,
  form: { trust_level: string } | { status: string },
  options: { visitor?: Visitor | null; reason?: string; version?: string; csrf?: string } = {},
) {
  const { visitor = root, reason = 'Because', csrf } = options;
  return postForm(
    `${BASE}/${id}/${'status' in form ? 'status' : 'role'}`,
    {
      ...form,
      reason,
      version: options.version ?? (await versionOf(id)),
      ...(csrf === undefined ? {} : { csrf }),
    },
    { visitor },
  );
}

/** Publishes a page of this author, without the promotion that follows in a request. */
async function publishAs(id: string, slug: string, trustLevel: TrustLevel) {
  const author = { id, trustLevel, status: 'active', publishedEditCount: 0 } as const;
  const result = await submitRevision(
    makeDeps({ newId: () => crypto.randomUUID() }),
    revision(slug, source({ title: slug, type: 'topic' }), { author }),
  );
  if (!result.ok) throw new Error(result.errors.join());
}

/** Another session for an account that exists. */
async function signedInAgain(id: string): Promise<Visitor> {
  await new D1AccountRepository(env.DB).createSession({
    idHash: await sha256Hex(`again-${id}`),
    accountId: id,
    csrfToken: 'again',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  return { id, cookie: `__Host-session=again-${id}`, csrf: 'again' };
}

const by = (actorId: string) => ({
  actorId,
  reason: 'Because',
  region: null,
  now: new Date(),
  newId: () => crypto.randomUUID(),
});

async function found(id: string) {
  const account = await accounts().find(id);
  if (!account) throw new Error(`no account ${id}`);
  return account;
}

describe('who may use the page', () => {
  it('refuses everyone but admins, for the pages and for the actions', async () => {
    const moderator = await signedIn('moderator');
    const newcomer = await signedIn('new');
    for (const visitor of [moderator, newcomer, sam]) {
      for (const path of [BASE, `${BASE}/u-sam`, `${BASE}/nobody`]) {
        const response = await get(path, { visitor });
        expect(response.status, path).toBe(403);
        expect(await response.text()).not.toContain('@anytown.example');
      }
      expect((await postForm(BASE, { q: 'sam' }, { visitor })).status).toBe(403);
      expect((await send('u-sam', { trust_level: 'admin' }, { visitor })).status).toBe(403);
      expect((await send('u-sam', { status: 'suspended' }, { visitor })).status).toBe(403);
    }
    expect(await row('u-sam')).toEqual({ trust_level: 'trusted', status: 'active', version: 0 });
    expect(await auditRows()).toEqual([]);
  });

  it('sends a signed-out visitor to sign in, and back', async () => {
    const page = await get(`${BASE}?page=2`);
    expect(page.headers.get('location')).toBe('/login?next=%2Fadmin%2Faccounts%3Fpage%3D2');
    const search = await postForm(BASE, { q: 'sam' });
    expect(search.headers.get('location')).toBe('/login?next=%2Fadmin%2Faccounts');
  });

  it('is linked from the overview of an admin only', async () => {
    const link = `href="${BASE}"`;
    expect(await (await get('/admin', { visitor: root })).text()).toContain(link);
    const moderator = await signedIn('moderator');
    expect(await (await get('/admin', { visitor: moderator })).text()).not.toContain(link);
  });

  it('is never cached', async () => {
    for (const path of [BASE, `${BASE}/u-sam`, `${BASE}/nobody`])
      expect((await get(path, { visitor: root })).headers.get('cache-control')).toBe('no-store');
    const search = await postForm(BASE, { q: 'sam' }, { visitor: root });
    expect(search.headers.get('cache-control')).toBe('no-store');
  });
});

describe('the list of accounts', () => {
  it('shows admins and moderators first, and never the system account', async () => {
    await signedIn('moderator', { id: 'u-mod', name: 'Mo' });
    expect((await accounts().listStaff()).map((a) => a.id)).toEqual(['u-root', 'u-mod']);
    expect((await accounts().listOthers(10, 0)).map((a) => a.id)).toEqual(['u-sam']);
    const out = await (await get(BASE, { visitor: root })).text();
    expect(out).not.toContain('/admin/accounts/system');
    // The list does not need the addresses.
    expect(out).not.toContain('@anytown.example');
    expect((await get(`${BASE}/system`, { visitor: root })).status).toBe(404);
  });

  it('shows the accounts in pages, newest first', async () => {
    await env.DB.batch(
      Array.from({ length: 60 }, (_, i) =>
        env.DB.prepare(
          `INSERT INTO users (id, display_name, created_at) VALUES (?, ?, '2026-02-01T00:00:00.000Z')`,
        ).bind(`n-${String(i).padStart(2, '0')}`, `Person ${i}`),
      ),
    );
    const first = await (await get(BASE, { visitor: root })).text();
    expect(first).toContain('>Person 59<');
    expect(first).not.toContain('>Person 9<');
    expect(first).toContain('?page=2');
    const second = await (await get(`${BASE}?page=2`, { visitor: root })).text();
    expect(second).toContain('>Person 9<');
    expect(second).toContain('>Sam<');
    expect(second).not.toContain('?page=3');
    for (const odd of ['0', '-1', 'x', '1e9'])
      expect(await (await get(`${BASE}?page=${odd}`, { visitor: root })).text()).toBe(first);
  });

  it('finds accounts by a part of the name or by the whole email address', async () => {
    await signedIn('new', { id: 'u-sam-2', name: 'sam of 100% Street' });
    const search = async (q: string) => (await accounts().search(q, 10)).map((a) => a.id);
    expect(await search('SAM')).toEqual(['u-sam', 'u-sam-2']);
    expect(await search('0%')).toEqual(['u-sam-2']);
    expect(await search('U-SAM@anytown.example')).toEqual(['u-sam']);
    // A part of an address finds nothing, so the search does not list addresses.
    expect(await search('anytown')).toEqual([]);
    expect(await search('system')).toEqual([]);

    const out = await (await postForm(BASE, { q: ' sam ' }, { visitor: root })).text();
    expect(out).toContain('/admin/accounts/u-sam-2');
    const empty = await postForm(BASE, { q: ' ' }, { visitor: root });
    expect(empty.headers.get('location')).toBe(BASE);
  });
});

describe('a change of a role', () => {
  it('works on the next request of an open session, and is in the audit log', async () => {
    expect((await get('/admin/vocabulary/tags', { visitor: sam })).status).toBe(403);
    const response = await send(
      'u-sam',
      { trust_level: 'moderator' },
      { reason: ' Knows tags\r\nwell ' },
    );
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`${BASE}/u-sam`);
    expect((await get('/admin/vocabulary/tags', { visitor: sam })).status).toBe(200);
    expect(await auditRows()).toEqual([
      {
        actor_id: 'u-root',
        action: 'account.role',
        target: 'u-sam',
        detail: { trustLevel: ['trusted', 'moderator'], reason: 'Knows tags\nwell' },
      },
    ]);

    // Removed again, and the same session loses the right.
    await send('u-sam', { trust_level: 'trusted' }, { reason: 'Moved away' });
    expect((await get('/admin/vocabulary/tags', { visitor: sam })).status).toBe(403);
    for (const path of [BASE, `${BASE}/u-sam`]) {
      const out = await (await get(path, { visitor: root })).text();
      expect(out).toContain('’s role from Trusted editor to Moderator');
      expect(out.indexOf('Moved away')).toBeLessThan(out.indexOf('Knows tags'));
    }
  });

  it('can make another admin, who can then change accounts', async () => {
    await send('u-sam', { trust_level: 'admin' });
    expect(
      (await send('u-root', { trust_level: 'trusted' }, { visitor: sam })).headers.get('location'),
    ).toBe(`${BASE}/u-root`);
    expect((await get(BASE, { visitor: root })).status).toBe(403);
  });

  it('refuses a change with no reason, no role or the same role, and keeps the form', async () => {
    const response = await send('u-sam', { trust_level: 'admin' }, { reason: '  ' });
    expect(response.status).toBe(422);
    const out = await response.text();
    expect(out).toContain('Give a reason');
    expect(out).toMatch(/value="admin"[^>]* checked>/);
    for (const level of ['', 'owner', 'trusted']) {
      const refused = await send('u-sam', { trust_level: level }, { reason: 'My reason' });
      expect(refused.status, level).toBe(422);
      expect(await refused.text()).toContain('My reason</textarea>');
    }
    expect(await auditRows()).toEqual([]);
  });

  it('answers 404 for an unknown account and for the system account', async () => {
    for (const id of ['nobody', 'system'])
      expect((await send(id, { trust_level: 'new' }, { version: '0' })).status).toBe(404);
  });
});

describe('a form that is out of date', () => {
  it('does not overwrite another change, and goes through after a second look', async () => {
    const version = await versionOf('u-sam');
    await send('u-sam', { trust_level: 'moderator' }, { reason: 'First' });
    const stale = await send('u-sam', { trust_level: 'new' }, { reason: 'Second', version });
    expect(stale.status).toBe(409);
    const out = await stale.text();
    expect(out).toContain('Someone else changed this account while you had it open');
    expect(out).toContain('Second</textarea>');
    expect((await row('u-sam'))?.trust_level).toBe('moderator');
    expect(await auditRows()).toHaveLength(1);

    const shown = /name="version" value="(\d+)"/.exec(out)?.[1] ?? '';
    expect(
      (await send('u-sam', { trust_level: 'new' }, { reason: 'Second', version: shown })).status,
    ).toBe(303);
  });

  it('is noticed even if the account is back at the values that the form showed', async () => {
    const version = await versionOf('u-sam');
    await send('u-sam', { trust_level: 'moderator' });
    await send('u-sam', { trust_level: 'trusted' });
    expect((await send('u-sam', { trust_level: 'admin' }, { version })).status).toBe(409);
  });

  it('is noticed in the transaction, if the change came after the first check', async () => {
    const account = await found('u-sam');
    await env.DB.prepare("UPDATE users SET trust_level = 'moderator' WHERE id = 'u-sam'").run();
    expect(await accounts().change(account, { trustLevel: 'new' }, by('u-root'))).toBe('conflict');
    expect((await row('u-sam'))?.trust_level).toBe('moderator');
    expect(await auditRows()).toEqual([]);
  });

  it('keeps its old version after another problem', async () => {
    const version = await versionOf('u-sam');
    await send('u-sam', { trust_level: 'moderator' });
    const response = await send('u-sam', { trust_level: 'new' }, { version, csrf: 'old' });
    expect(response.status).toBe(403);
    const out = await response.text();
    expect(out).toContain('Your session changed while this page was open');
    expect(out).toContain(`name="version" value="${version}"`);
  });

  it('does not offer the opposite with one press if two admins suspend one account', async () => {
    const version = await versionOf('u-sam');
    await send('u-sam', { status: 'suspended' });
    const second = await send('u-sam', { status: 'suspended' }, { version, reason: 'Spammer' });
    expect(second.status).toBe(409);
    const out = await second.text();
    expect(out).toContain('Someone else already suspended this account');
    expect(out).not.toContain('Spammer');
    await send('u-sam', { status: 'active' });
    const lifted = await send('u-sam', { status: 'active' }, { version });
    expect(await lifted.text()).toContain('Someone else already lifted the suspension');
    expect((await row('u-sam'))?.status).toBe('active');
  });

  it.each([
    ['suspended', 'active', 'Someone else already suspended this account'],
    ['active', 'suspended', 'Someone else already lifted the suspension'],
  ] as const)(
    'never turns a form for %s into one for %s that holds the reason, also after a new sign-in',
    async (wanted, opposite, message) => {
      if (wanted === 'active') await send('u-sam', { status: 'suspended' });
      const version = await versionOf('u-sam');
      const form = { status: wanted };
      // The session ends, and someone else makes the same change.
      const out = await send('u-sam', form, { visitor: null, reason: 'My reason', version });
      expect(out.status).toBe(401);
      expect(await out.text()).toContain('My reason</textarea>');
      await send('u-sam', form, { reason: 'Theirs' });

      const oldToken = await send('u-sam', form, { reason: 'My reason', version, csrf: 'old' });
      expect(oldToken.status).toBe(403);
      const text = await oldToken.text();
      expect(text).toContain(message);
      expect(text).not.toContain('My reason');
      // The form on this page is a new one, for the opposite.
      expect(text).toContain(`name="status" value="${opposite}"`);
      expect(text).toContain(`name="version" value="${await versionOf('u-sam')}"`);

      const oldVersion = await send('u-sam', form, { reason: 'My reason', version });
      expect(oldVersion.status).toBe(409);
      expect(await oldVersion.text()).not.toContain('My reason');
      const again = await send('u-sam', form, { reason: 'My reason' });
      expect(again.status).toBe(422);
      expect(await again.text()).not.toContain('My reason');
      expect((await row('u-sam'))?.status).toBe(wanted);
    },
  );

  it('is noticed after an automatic promotion', async () => {
    const newcomer = await signedIn('new', { id: 'u-newcomer' });
    const version = await versionOf(newcomer.id);
    for (const slug of ['a', 'b', 'c']) await publishAs(newcomer.id, slug, 'trusted');
    await new D1AccountRepository(env.DB).recordPublishedEdit(newcomer.id, testConfig.moderation);
    expect((await row(newcomer.id))?.trust_level).toBe('trusted');
    const stale = await send(newcomer.id, { trust_level: 'moderator' }, { version });
    expect(stale.status).toBe(409);
    expect((await row(newcomer.id))?.trust_level).toBe('trusted');
  });
});

describe('a form from someone who is signed out', () => {
  it('comes back with its text, and shows nothing about the account', async () => {
    for (const form of [{ trust_level: 'admin' }, { status: 'suspended' }]) {
      const response = await send('u-sam', form, { visitor: null, reason: 'My reason' });
      expect(response.status).toBe(401);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const out = await response.text();
      expect(out).toContain('You’re signed out');
      expect(out).toContain('My reason</textarea>');
      expect(out).not.toContain('Sam');
      expect(out).not.toContain('@anytown.example');
    }
    expect(await row('u-sam')).toMatchObject({ trust_level: 'trusted', status: 'active' });
  });

  it('is refused without the CSRF token, and from another site', async () => {
    expect((await send('u-sam', { trust_level: 'admin' }, { csrf: '' })).status).toBe(403);
    const crossSite = await postForm(
      `${BASE}/u-sam/role`,
      { trust_level: 'admin', reason: 'x', version: '0' },
      { visitor: root, originHeader: 'https://evil.example' },
    );
    expect(crossSite.status).toBe(403);
    expect((await row('u-sam'))?.trust_level).toBe('trusted');
  });
});

describe('suspension', () => {
  it('signs the person out, and a lifted suspension lets them sign in again', async () => {
    await send('u-sam', { status: 'suspended' }, { reason: 'Spam' });
    expect((await get('/account', { visitor: sam })).status).toBe(303);
    expect(await sessionsOf('u-sam')).toBe(0);
    await send('u-sam', { status: 'active' }, { reason: 'A mistake' });
    expect(await row('u-sam')).toMatchObject({ trust_level: 'trusted', status: 'active' });
    // The old session does not come back.
    expect((await get('/account', { visitor: sam })).status).toBe(303);
    expect(await auditRows()).toMatchObject([
      {
        action: 'account.status',
        target: 'u-sam',
        detail: { status: ['active', 'suspended'], reason: 'Spam' },
      },
      { detail: { status: ['suspended', 'active'], reason: 'A mistake' } },
    ]);
  });

  it('wins over a sign-in at the same moment', async () => {
    const accountRepo = new D1AccountRepository(env.DB);
    await accountRepo.createSignInToken({
      tokenHash: await sha256Hex('race'),
      email: 'u-sam@anytown.example',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      staleBefore: '2000-01-01T00:00:00.000Z',
    });
    // The suspension comes after the sign-in read the account and before it adds the session.
    const useToken = D1AccountRepository.prototype.useSignInToken;
    vi.spyOn(D1AccountRepository.prototype, 'useSignInToken').mockImplementation(async function (
      this: D1AccountRepository,
      ...args
    ) {
      const email = await useToken.apply(this, args);
      await send('u-sam', { status: 'suspended' });
      return email;
    });
    const response = await postForm('/login/verify', { token: 'race', next: '/' });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('This account is suspended');
    expect(response.headers.get('set-cookie')).toBeNull();
    // No session waits for the end of the suspension.
    await send('u-sam', { status: 'active' });
    expect(await sessionsOf('u-sam')).toBe(0);
  });

  it('wins over the first sign-in with a second link for the same new address', async () => {
    const accountRepo = new D1AccountRepository(env.DB);
    await accountRepo.createSignInToken({
      tokenHash: await sha256Hex('second'),
      email: 'guest@anytown.example',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      staleBefore: '2000-01-01T00:00:00.000Z',
    });
    // Another link created the account a moment before, and an admin suspended it.
    const create = D1AccountRepository.prototype.createAccount;
    vi.spyOn(D1AccountRepository.prototype, 'createAccount').mockImplementation(async function (
      this: D1AccountRepository,
      input,
    ) {
      await create.call(this, { ...input, id: 'u-guest' });
      await send('u-guest', { status: 'suspended' });
      return create.call(this, input);
    });
    const response = await postForm('/login/verify', {
      token: 'second',
      next: '/',
      display_name: 'Guest',
    });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('This account is suspended');
    expect(await sessionsOf('u-guest')).toBe(0);
  });

  it('works on the own account while another admin exists', async () => {
    await signedIn('admin', { id: 'u-two' });
    const response = await send('u-root', { status: 'suspended' }, { reason: 'I leave' });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/account');
    expect(await sessionsOf('u-root')).toBe(0);
    expect((await get('/account', { visitor: root })).headers.get('location')).toBe(
      '/login?next=%2Faccount',
    );
    await new D1AccountRepository(env.DB).createSignInToken({
      tokenHash: await sha256Hex('back'),
      email: 'u-root@anytown.example',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      staleBefore: '2000-01-01T00:00:00.000Z',
    });
    const signIn = await postForm('/login/verify', { token: 'back', next: '/' });
    expect(signIn.status).toBe(403);
    expect(await sessionsOf('u-root')).toBe(0);
  });

  it('allows a lower role but no higher one', async () => {
    await send('u-sam', { status: 'suspended' });
    const higher = await send('u-sam', { trust_level: 'moderator' });
    expect(higher.status).toBe(422);
    expect(await higher.text()).toContain('A suspended account can’t get a higher role');
    expect((await send('u-sam', { trust_level: 'new' })).status).toBe(303);
  });
});

describe('the last active admin', () => {
  it('cannot be demoted or suspended', async () => {
    // Neither of these can take over: one is suspended, and nobody can sign in to the other.
    await signedIn('admin', { id: 'u-gone', status: 'suspended' });
    await env.DB.prepare(
      `INSERT INTO users (id, display_name, trust_level, created_at) VALUES ('u-import', 'I', 'admin', '')`,
    ).run();
    for (const form of [{ trust_level: 'moderator' }, { status: 'suspended' }]) {
      const response = await send('u-root', form, { reason: 'I leave' });
      expect(response.status).toBe(409);
      const out = await response.text();
      expect(out).toContain('This is the only active admin');
      expect(out).toContain('I leave</textarea>');
    }
    expect(await row('u-root')).toEqual({ trust_level: 'admin', status: 'active', version: 0 });
    expect(await auditRows()).toEqual([]);
    // The accounts that do not count can still change.
    expect((await send('u-import', { trust_level: 'new' })).status).toBe(303);
  });

  it('stays in the database too, even when one statement changes every admin', async () => {
    await signedIn('admin', { id: 'u-two' });
    for (const change of ["trust_level = 'new'", "status = 'suspended'"])
      await expect(
        env.DB.prepare(`UPDATE users SET ${change} WHERE id IN ('u-root', 'u-two')`).run(),
      ).rejects.toThrow('the last active admin stays');
    expect(await row('u-root')).toMatchObject({ trust_level: 'admin', status: 'active' });
    expect(await row('u-two')).toMatchObject({ trust_level: 'admin', status: 'active' });
  });

  it('keeps an email address, and is not deleted', async () => {
    // An empty address is none, so this admin does not count.
    await env.DB.prepare(
      `INSERT INTO users (id, display_name, email, trust_level, created_at) VALUES ('u-empty', 'E', ' ', 'admin', '')`,
    ).run();
    expect((await found('u-root')).onlyAdmin).toBe(true);
    expect((await found('u-empty')).onlyAdmin).toBe(false);
    for (const statement of [
      "UPDATE users SET email = NULL WHERE id = 'u-root'",
      "UPDATE users SET email = '' WHERE id = 'u-root'",
    ])
      await expect(env.DB.prepare(statement).run(), statement).rejects.toThrow(
        'the last active admin stays',
      );
    await expect(
      new D1UserRepository(env.DB).upsert({
        id: 'u-root',
        displayName: 'Root',
        trustLevel: 'admin',
        createdAt: '',
      }),
    ).rejects.toThrow('the last active admin stays');
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = 'u-root'").run();
    const remove = env.DB.prepare("DELETE FROM users WHERE id = 'u-root'");
    await expect(remove.run()).rejects.toThrow('the last active admin stays');
    // Another address is fine, and so is all of this once another admin can sign in.
    await env.DB.prepare(
      "UPDATE users SET email = 'new@anytown.example' WHERE id = 'u-root'",
    ).run();
    await signedIn('admin', { id: 'u-two' });
    await env.DB.prepare("UPDATE users SET email = NULL WHERE id = 'u-root'").run();
    await remove.run();
    expect(await row('u-root')).toBeNull();
  });

  it('stays when two admins give up the role at the same moment', async () => {
    await signedIn('admin', { id: 'u-two' });
    const [one, two] = await Promise.all([found('u-root'), found('u-two')]);
    // Both read their accounts before either change, as two requests at the same moment do.
    const outcomes = await Promise.all([
      accounts().change(one, { trustLevel: 'trusted' }, by('u-root')),
      accounts().change(two, { status: 'suspended' }, by('u-two')),
    ]);
    expect(outcomes.sort()).toEqual(['changed', 'only-admin']);
    expect((await accounts().listStaff()).filter((a) => a.status === 'active')).toHaveLength(1);
    expect(await auditRows()).toHaveLength(1);
  });

  it('stays when two admins demote each other at the same moment', async () => {
    const two = await signedIn('admin', { id: 'u-two' });
    const responses = await Promise.all([
      send('u-two', { trust_level: 'trusted' }, { version: '0' }),
      send('u-root', { trust_level: 'trusted' }, { visitor: two, version: '0' }),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([303, 403]);
    expect((await accounts().listStaff()).filter((a) => a.trustLevel === 'admin')).toHaveLength(1);
  });

  it('refuses a change by someone who stopped being an admin a moment before', async () => {
    await signedIn('admin', { id: 'u-two' });
    const account = await found('u-sam');
    await send('u-two', { trust_level: 'trusted' });
    expect(await accounts().change(account, { trustLevel: 'admin' }, by('u-two'))).toBe(
      'not-admin',
    );
    expect((await row('u-sam'))?.trust_level).toBe('trusted');
  });

  it('shows them no menu, which would still be the one of an admin', async () => {
    const two = await signedIn('admin', { id: 'u-two' });
    vi.spyOn(D1AccountAdmin.prototype, 'change').mockImplementationOnce(async () => {
      await env.DB.prepare("UPDATE users SET trust_level = 'new' WHERE id = 'u-two'").run();
      return 'not-admin';
    });
    const refused = await send('u-sam', { trust_level: 'moderator' }, { visitor: two });
    expect(refused.status).toBe(403);
    const html = await refused.text();
    expect(html).toContain('Only admins can change this');
    expect(html).not.toContain('section-menu');
  });

  it('can leave after they made someone else an admin', async () => {
    await send('u-sam', { trust_level: 'admin' });
    const response = await send('u-root', { trust_level: 'trusted' });
    // They can no longer open the admin pages.
    expect(response.headers.get('location')).toBe('/account');
    expect((await row('u-root'))?.trust_level).toBe('trusted');
  });
});

describe('the system account', () => {
  it('never changes, and does not count as an admin', async () => {
    for (const statement of [
      ...[
        "trust_level = 'new'",
        "status = 'suspended'",
        "email = 'x@anytown.example'",
        "id = 'x'",
      ].map((change) => `UPDATE users SET ${change} WHERE id = 'system'`),
      "DELETE FROM users WHERE id = 'system'",
    ])
      await expect(env.DB.prepare(statement).run(), statement).rejects.toThrow(
        'the system account never changes',
      );
    expect(await accounts().find('system')).toBeNull();
    expect((await found('u-root')).onlyAdmin).toBe(true);
  });
});

describe('the recovery in docs/security.md', () => {
  const [guide = ''] = Object.values(
    import.meta.glob('../../../docs/security.md', {
      query: '?raw',
      import: 'default',
      eager: true,
    }),
  );
  const statement = /--command "(UPDATE users [^"]+)"/.exec(guide)?.[1] ?? '';

  it.each(['active', 'suspended'] as const)('makes an %s account an admin', async (status) => {
    await signedIn('trusted', { id: 'u-heir', status });
    expect(statement).toContain('name@example.com');
    await env.DB.prepare(statement.replace('name@example.com', 'u-heir@anytown.example')).run();
    expect(await row('u-heir')).toMatchObject({ trust_level: 'admin', status: 'active' });
    // The rest then works in the admin pages.
    const heir = await signedInAgain('u-heir');
    expect((await send('u-root', { status: 'suspended' }, { visitor: heir })).status).toBe(303);
  });
});

describe('an account that goes back to new', () => {
  const edit = async (slug: string) => {
    const repo = new D1AccountRepository(env.DB);
    const account = await repo.findByEmail('u-sam@anytown.example');
    if (!account) throw new Error('no account');
    const result = await submitRevision(
      makeDeps({ newId: () => crypto.randomUUID() }),
      revision(slug, source({ title: slug, type: 'topic' }), {
        author: await repo.standing(account),
      }),
    );
    if (!result.ok) throw new Error(result.errors.join());
    if (result.status === 'published')
      await repo.recordPublishedEdit(account.id, testConfig.moderation);
    return result;
  };

  it('starts over: its edits wait again, and only new published edits count', async () => {
    for (const slug of ['a', 'b', 'c', 'd']) await edit(slug);
    await send('u-sam', { trust_level: 'new' }, { reason: 'Too many copied texts' });
    expect((await found('u-sam')).publishedEdits).toBe(4);

    for (const slug of ['e', 'f', 'g']) {
      expect((await row('u-sam'))?.trust_level).toBe('new');
      const result = await edit(slug);
      expect(result).toMatchObject({ status: 'pending' });
      if (!('revisionId' in result)) throw new Error('no revision');
      const approved = await postForm(
        `/admin/review/${result.revisionId}`,
        { action: 'approve' },
        { visitor: root },
      );
      expect(approved.status).toBe(303);
    }
    expect((await row('u-sam'))?.trust_level).toBe('trusted');
  });

  it('is not promoted by a publish that started before the change', async () => {
    for (const slug of ['a', 'b', 'c', 'd']) await edit(slug);
    await send('u-sam', { trust_level: 'new' });
    // The edit of a request that began while the account was trusted.
    await new D1AccountRepository(env.DB).recordPublishedEdit('u-sam', testConfig.moderation);
    expect((await row('u-sam'))?.trust_level).toBe('new');
  });
});

describe('an account that goes back to new on a site with no threshold', () => {
  it('is promoted only by an edit after the change', async () => {
    const repo = new D1AccountRepository(env.DB);
    const moderation = { editsUntilTrusted: 0 };
    await publishAs('u-sam', 'before', 'trusted');
    await send('u-sam', { trust_level: 'new' });
    // The request of the edit from before the change comes to its end.
    await repo.recordPublishedEdit('u-sam', moderation);
    expect((await row('u-sam'))?.trust_level).toBe('new');
    await publishAs('u-sam', 'after', 'trusted');
    await repo.recordPublishedEdit('u-sam', moderation);
    expect((await row('u-sam'))?.trust_level).toBe('trusted');
  });
});

describe('the changes of all accounts', () => {
  it('say when older ones are not shown', async () => {
    const insert = (count: number, from: number) =>
      env.DB.batch(
        Array.from({ length: count }, (_, i) =>
          env.DB.prepare(
            `INSERT INTO audit_log (id, actor_id, action, target, created_at, detail)
             VALUES (?, 'u-root', 'account.status', 'u-sam', '2026-01-01', '{"status":["active","suspended"]}')`,
          ).bind(`a-${from + i}`),
        ),
      );
    const text = async (path: string) => (await get(path, { visitor: root })).text();
    await insert(20, 0);
    expect(await text(BASE)).not.toContain('Older changes');
    await insert(80, 20);
    expect(await text(BASE)).toContain('Older changes');
    expect(await text(`${BASE}/u-sam`)).not.toContain('Older changes');
    await insert(1, 100);
    const out = await text(`${BASE}/u-sam`);
    expect(out).toContain('Older changes');
    expect(out.match(/ suspended </g)).toHaveLength(100);
  });

  it('include the first admin, and leave out other actions', async () => {
    const audit = new D1AccountRepository(env.DB);
    for (const [action, target] of [
      ['account.make-admin', 'u-root'],
      ['account.signup', 'u-sam'],
      ['revision.approve', 'rev-1'],
    ] as const)
      await audit.audit({
        id: action,
        actorId: 'system',
        action,
        target,
        region: null,
        createdAt: '2026-01-01T00:00:00.000Z',
      });
    expect(await accounts().listChanges(10)).toEqual([
      {
        actorId: null,
        actorName: 'System',
        accountId: 'u-root',
        accountName: 'Root',
        at: '2026-01-01T00:00:00.000Z',
        edit: null,
        previousLevel: null,
        reason: '',
      },
    ]);
  });
});
