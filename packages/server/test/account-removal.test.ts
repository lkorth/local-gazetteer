import { env } from 'cloudflare:workers';
import { REMOVED_NAME } from '@local-gazetteer/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { removeAccount } from '../src/account-removal.js';
import { sha256Hex } from '../src/accounts.js';
import { changeDisplayName } from '../src/display-name.js';
import type { PublishDeps } from '../src/index.js';
import {
  D1AccountAdmin,
  D1AccountRepository,
  D1AddedAccounts,
  D1PhotoRepository,
  D1UserRepository,
  R2HtmlStore,
  changePhoto,
  submitRevision,
} from '../src/index.js';
import { D1PasskeyRepository } from '../src/passkeys.js';
import { ORIGIN, makeDeps, pauseAfter, revision, source, waitingKeys } from './helpers.js';
import type { Visitor } from './http.js';
import { call, get, postForm, signedIn } from './http.js';
import { photoDeps, picture, storedFiles, upload, uploaded } from './photo-helpers.js';

// An admin removes an account (decision 0040).

const ID = 'u-77';
const NAME = 'Rosamund';
const FORMER = 'Quillfeather';
const EMAIL = `${ID}@anytown.example`;
const PAGE = `/admin/accounts/${ID}`;
const LISTS = ['html/index.html', 'html/recent.html'];

let root: Visitor;
let rosa: Visitor;
beforeEach(async () => {
  root = await signedIn('admin', { id: 'u-root', name: 'Root' });
  rosa = await signedIn('trusted', { id: ID, name: NAME });
});
afterEach(() => vi.restoreAllMocks());

/** Dependencies of one request. Each has its own ids, as two Workers have. */
const request = (overrides: Partial<PublishDeps> = {}) =>
  makeDeps({ newId: () => crypto.randomUUID(), ...overrides });

const run = (sql: string, ...values: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...values)
    .run();
const row = (id = ID) =>
  env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<Record<string, unknown>>();
const count = (from: string) => env.DB.prepare(`SELECT COUNT(*) AS n FROM ${from}`).first('n');
const versionOf = async (id: string) => String((await row(id))?.version);

const remove = async (
  id = ID,
  {
    visitor = root,
    version,
    csrf,
  }: { visitor?: Visitor | null; version?: string; csrf?: string } = {},
) =>
  postForm(
    `/admin/accounts/${encodeURIComponent(id)}/remove`,
    { version: version ?? (await versionOf(id)), ...(csrf === undefined ? {} : { csrf }) },
    { visitor },
  );

/** The removal itself, as the request of an admin makes it. */
const removal = async (
  deps = request(),
  { id = ID, actorId = 'u-root' }: { id?: string; actorId?: string } = {},
) =>
  removeAccount(
    env.DB,
    deps,
    { id, version: Number(await versionOf(id)) },
    { actorId, region: null },
  );

const publish = (slug: string, deps = request()) =>
  submitRevision(
    deps,
    revision(slug, source({ title: slug, type: 'topic' }), {
      author: { id: ID, trustLevel: 'trusted', status: 'active', publishedEditCount: 0 },
    }),
  );

const html = async (path: string, visitor: Visitor | null = null) => {
  const response = await get(path, { visitor });
  return response.text();
};

const signInLink = (token: string, email = EMAIL) =>
  sha256Hex(token).then((tokenHash) =>
    new D1AccountRepository(env.DB).createSignInToken({
      tokenHash,
      email,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      staleBefore: '2000-01-01T00:00:00.000Z',
    }),
  );

const sessionHash = (visitor: Visitor) => sha256Hex(visitor.cookie.split('=')[1] ?? '');

const addPasskey = async (visitor: Visitor) =>
  new D1PasskeyRepository(env.DB).add(
    {
      id: 'key',
      name: 'Phone',
      relyingPartyId: 'anytown.example',
      credentialId: 'credential',
      publicKey: new Uint8Array([1]),
      signCount: 0,
      transports: [],
    },
    { accountId: visitor.id, region: null, now: new Date() },
    await sessionHash(visitor),
  );

const rename = async (name: string, deps = request()) =>
  changeDisplayName(
    env.DB,
    deps,
    {
      account: { id: ID, displayName: '', trustLevel: 'trusted', status: 'active' },
      idHash: await sessionHash(rosa),
    },
    name,
    null,
  );

/** Every row of every table, and every stored file, as text. */
async function everythingStored(): Promise<string> {
  const { results } = await env.DB.prepare(
    `SELECT name FROM sqlite_master
     WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' AND substr(name, 1, 4) <> '_cf_'`,
  ).all<{ name: string }>();
  const texts: string[] = [];
  for (const { name } of results)
    texts.push(JSON.stringify((await env.DB.prepare(`SELECT * FROM "${name}"`).all()).results));
  for (const { key } of (await env.CONTENT.list()).objects)
    if (!key.startsWith('media')) texts.push((await (await env.CONTENT.get(key))?.text()) ?? '');
  return texts.join('\n');
}

/** Expects that a request did nothing to the account. */
async function expectNoChange(work: () => Promise<unknown>) {
  const before = await row();
  const logged = await count('audit_log');
  await work();
  expect(await row()).toEqual(before);
  expect(await count('audit_log')).toBe(logged);
  expect(await count(`sessions WHERE user_id = '${ID}'`)).toBe(1);
  expect(await waitingKeys()).toEqual([]);
}

describe('a removal', () => {
  it('leaves the name and the address nowhere in the database, in R2 or at the edge', async () => {
    await run(
      'UPDATE users SET display_name = ?, signup_region = ? WHERE id = ?',
      FORMER,
      'US-XX',
      ID,
    );
    await run(
      `INSERT INTO audit_log (id, actor_id, action, target, ip_region, created_at)
       VALUES ('signup', ?1, 'account.signup', ?1, 'US-XX', '2026-01-01T00:00:00.000Z')`,
      ID,
    );
    await publish('oak');
    const photo = await uploaded(rosa);
    await submitRevision(
      request(),
      revision('mill', source({ title: 'Mill', type: 'topic' }, `![A park](/media/${photo.id})`)),
    );
    expect(
      (await postForm('/account/name', { display_name: NAME }, { visitor: rosa })).status,
    ).toBe(303);
    await signInLink('link');
    expect(await addPasskey(rosa)).toBe('added');
    const paths = ['/', '/recent', '/mill', `/media/${photo.id}`];
    for (const path of paths) expect(await html(path), path).toContain(NAME);
    const before = await everythingStored();
    for (const text of [NAME, FORMER, EMAIL, 'US-XX']) expect(before).toContain(text);

    const response = await remove();
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(PAGE);

    const after = await everythingStored();
    for (const text of [NAME, FORMER, EMAIL, 'US-XX']) expect(after).not.toContain(text);
    for (const path of paths) {
      expect(await html(path), path).toContain(REMOVED_NAME);
      expect(await html(path), path).not.toContain(NAME);
    }
    expect(await html('/edit/oak/history')).toContain(REMOVED_NAME);
    expect(await waitingKeys()).toEqual([]);
    expect(await row()).toMatchObject({
      display_name: REMOVED_NAME,
      email: null,
      trust_level: 'new',
      status: 'suspended',
      signup_region: null,
      passkey_handle: null,
      passkey_offer_answered_at: null,
    });
    for (const table of ['sessions', 'credentials'])
      expect(await count(`${table} WHERE user_id = '${ID}'`), table).toBe(0);
    expect(await count('email_tokens')).toBe(0);
  });

  it('is in the log with who, whom and when, and nothing else', async () => {
    await remove();
    const { results } = await env.DB.prepare(
      'SELECT actor_id, action, target, detail, created_at FROM audit_log',
    ).all();
    expect(results).toEqual([
      {
        actor_id: 'u-root',
        action: 'account.remove',
        target: ID,
        detail: null,
        created_at: expect.stringMatching(/^\d{4}-/) as string,
      },
    ]);
  });

  it('leaves the links and the entries of other people alone', async () => {
    await signInLink('other', 'other@anytown.example');
    await signedIn('new', { id: 'u-ron', name: 'Ron' });
    await remove();
    expect(await count('email_tokens')).toBe(1);
    expect(await count("sessions WHERE user_id = 'u-ron'")).toBe(1);
    expect(await row('u-ron')).toMatchObject({ display_name: 'Ron', removed_at: null });
  });

  it('leads to the page of an account whose id needs encoding in an address', async () => {
    await signedIn('new', { id: 'ron#1?', name: 'Ron' });
    const path = '/admin/accounts/ron%231%3F';
    expect((await remove('ron#1?')).headers.get('location')).toBe(path);
    // The second time it's removed already.
    expect((await remove('ron#1?')).headers.get('location')).toBe(path);
  });

  it('can happen to several people, who then share the name', async () => {
    await signedIn('new', { id: 'u-ron', name: 'Ron' });
    expect((await remove()).status).toBe(303);
    expect((await remove('u-ron')).status).toBe(303);
    expect(await count(`users WHERE display_name = '${REMOVED_NAME}'`)).toBe(2);
  });
});

describe('what the person wrote', () => {
  it('stays as it is, also what waits, and reviewers decide about it as usual', async () => {
    await publish('elm-park');
    await run("UPDATE users SET trust_level = 'new' WHERE id = ?", ID);
    const edit = await postForm(
      '/edit/pond',
      { title: 'Pond', type: 'topic', body: 'Deep.', action: 'publish' },
      { visitor: rosa },
    );
    expect(edit.status).toBeLessThan(400);
    const photo = await uploaded(rosa);
    const live = await uploaded(rosa, { fields: { description: 'A mill' } });
    await postForm(
      `/admin/photos/${live.id}`,
      { action: 'approve', version: String(live.version), reason: '' },
      { visitor: root },
    );
    const corrected = await postForm(
      `/account/photos/${live.id}/correct`,
      {
        version: String(live.version + 1),
        correction: '',
        description: 'The old mill',
        caption: '',
        maker: 'own',
        author: '',
        license: '',
        sourceUrl: '',
      },
      { visitor: rosa },
    );
    expect(corrected.status).toBe(303);
    const asked = await postForm(
      '/account/questions/new',
      { page: 'elm-park', text: 'Who dug the pond?', type: 'missing', section: '' },
      { visitor: rosa },
    );
    expect(asked.status).toBe(303);
    const questionId = (asked.headers.get('location') ?? '').split('/').at(-1) ?? '';
    await run(
      `INSERT INTO question_answers (id, author_id, text, question_id, status, created_at)
       VALUES (?, ?, 'Ann did.', ?, 'waiting', '2026-06-01T00:00:00.000Z')`,
      'a'.repeat(32),
      ID,
      questionId,
    );

    const kept = async () => {
      const tables = ['revisions', 'photos', 'photo_corrections', 'questions', 'question_answers'];
      const all = await env.DB.batch(tables.map((t) => env.DB.prepare(`SELECT * FROM ${t}`)));
      return all.map((r) => r.results);
    };
    const before = await kept();
    expect(before.every((rows) => rows.length > 0)).toBe(true);
    expect((await remove()).status).toBe(303);
    expect(await kept()).toEqual(before);

    const queue = await html('/admin/review', root);
    expect(queue).toContain(REMOVED_NAME);
    expect(queue).not.toContain(NAME);
    const pending = await env.DB.prepare(
      "SELECT id FROM revisions WHERE status = 'pending'",
    ).first<string>('id');
    const approved = await postForm(
      `/admin/review/${pending}`,
      { action: 'approve' },
      { visitor: root },
    );
    expect(approved.status).toBe(303);
    expect((await get('/pond')).status).toBe(200);
    expect(await html('/recent')).toContain(REMOVED_NAME);
    // An approved edit never gives the account a role.
    expect(await row()).toMatchObject({ trust_level: 'new', status: 'suspended' });
    const photoApproved = await postForm(
      `/admin/photos/${photo.id}`,
      { action: 'approve', version: String(photo.version), reason: '' },
      { visitor: root },
    );
    expect(photoApproved.status).toBe(303);
    expect(await html(`/media/${photo.id}`)).toContain(`Photo by ${REMOVED_NAME}`);
  });
});

describe('the question before a removal', () => {
  it('says what goes, what stays and that it is for good, and changes nothing', async () => {
    await expectNoChange(async () => {
      expect(await html(PAGE, root)).toContain(`href="${PAGE}/remove"`);
      const response = await get(`${PAGE}/remove`, { visitor: root });
      expect(response.headers.get('cache-control')).toBe('no-store');
      const page = await response.text();
      for (const text of [
        NAME,
        EMAIL,
        'What goes',
        'What stays',
        'Nobody can bring any of it back',
      ])
        expect(page).toContain(text);
      expect(page).not.toContain('This account is suspended');
    });
  });

  it('warns that a suspended person can come back', async () => {
    await run("UPDATE users SET status = 'suspended' WHERE id = ?", ID);
    expect(await html(`${PAGE}/remove`, root)).toContain('the new account won’t be suspended');
  });

  it('comes back with that warning if someone suspended the account meanwhile', async () => {
    const version = await versionOf(ID);
    await run("UPDATE users SET status = 'suspended' WHERE id = ?", ID);
    const response = await remove(ID, { version });
    expect(response.status).toBe(409);
    const page = await response.text();
    expect(page).toContain('so nothing was removed');
    expect(page).toContain('the new account won’t be suspended');
    expect(await row()).toMatchObject({ display_name: NAME, removed_at: null });
  });

  it('is only for admins', async () => {
    const moderator = await signedIn('moderator');
    await expectNoChange(async () => {
      for (const visitor of [moderator, rosa]) {
        expect((await get(`${PAGE}/remove`, { visitor })).status).toBe(403);
        expect((await remove(ID, { visitor })).status).toBe(403);
      }
      const back = `/login?next=${encodeURIComponent(`${PAGE}/remove`)}`;
      expect((await get(`${PAGE}/remove`)).headers.get('location')).toBe(back);
      expect((await remove(ID, { visitor: null })).headers.get('location')).toBe(back);
    });
  });

  it('refuses a wrong token, a wrong version and an account that is not there', async () => {
    await expectNoChange(async () => {
      expect((await remove(ID, { csrf: 'old' })).status).toBe(403);
      for (const version of ['', 'x', '99'])
        expect((await remove(ID, { version })).status).toBe(409);
      for (const id of ['nobody', 'system']) {
        expect((await get(`/admin/accounts/${id}/remove`, { visitor: root })).status).toBe(404);
        expect((await remove(id, { version: '0' })).status).toBe(404);
      }
    });
    expect(await row('system')).toMatchObject({ trust_level: 'admin', status: 'active' });
  });
});

describe('a removed account', () => {
  beforeEach(async () => {
    await rename('Rosie');
    await rename(NAME);
    await remove();
  });

  it('is in no list and no search', async () => {
    const accounts = new D1AccountAdmin(env.DB);
    expect((await accounts.listStaff()).map((a) => a.id)).toEqual(['u-root']);
    expect(await accounts.listOthers(10, 0)).toEqual([]);
    for (const query of [REMOVED_NAME, NAME, EMAIL])
      expect(await accounts.search(query, 10)).toEqual([]);
  });

  it('has a page that says so, with no form and no earlier names', async () => {
    const page = await html(PAGE, root);
    expect(page).toContain('This account was removed on');
    expect(page).toContain(`removed <a href="${PAGE}">${REMOVED_NAME}</a>’s account.`);
    expect(page).not.toMatch(/<form[^>]+accounts/);
    expect(page).not.toContain('display name');
    expect(await html('/admin/accounts', root)).toContain(`${REMOVED_NAME}</a>’s account.`);
  });

  it('gets no role, no address and no end of its suspension, not even with SQL', async () => {
    const before = await row();
    for (const [path, form] of [
      ['role', { trust_level: 'trusted' }],
      ['status', { status: 'active' }],
    ] as const) {
      const sent = { ...form, reason: 'x', version: await versionOf(ID) };
      const response = await postForm(`${PAGE}/${path}`, sent, { visitor: root });
      expect(response.status).toBe(409);
      expect(await response.text()).toContain('This account was removed on');
    }
    for (const change of [
      "email = 'x@anytown.example'",
      "status = 'active'",
      "trust_level = 'admin'",
      `display_name = '${NAME}'`,
      "signup_region = 'US-XX'",
      "passkey_handle = 'handle'",
      "passkey_offer_answered_at = '2026-01-01T00:00:00.000Z'",
      'removed_at = NULL',
      "removed_at = NULL, status = 'active', trust_level = 'admin', email = 'x@anytown.example'",
    ])
      await expect(run(`UPDATE users SET ${change} WHERE id = ?`, ID), change).rejects.toThrow(
        'a removed account never changes',
      );
    expect(await row()).toEqual(before);
  });

  it('is refused when something changes accounts without the page', async () => {
    const accounts = new D1AccountAdmin(env.DB);
    const removed = await accounts.find(ID);
    if (!removed) throw new Error('no account');
    const by = { actorId: 'u-root', reason: 'x', region: null, now: new Date(), newId: () => 'x' };
    expect(await accounts.change(removed, { status: 'suspended' }, by)).toBe('conflict');
    expect(await accounts.change(removed, { trustLevel: 'new' }, by)).toBe('conflict');
    expect(await accounts.listNames(10, ID)).toEqual([]);
    expect(await count("audit_log WHERE action = 'account.name'")).toBe(2);
  });

  it('is skipped by a second run of an import, also after the person signed up again', async () => {
    const before = await row();
    const again = () =>
      new D1UserRepository(env.DB).upsert({
        id: ID,
        displayName: NAME,
        trustLevel: 'trusted',
        createdAt: '2026-01-01T00:00:00.000Z',
        email: EMAIL,
      });
    await again();
    expect(await row()).toEqual(before);
    await run("UPDATE users SET email = ? WHERE id = 'u-root'", EMAIL);
    await again();
    expect(await row()).toEqual(before);
    expect(await row('u-root')).toMatchObject({ display_name: 'Root', email: EMAIL });
  });

  it('is not removed twice', async () => {
    for (const version of ['0', await versionOf(ID)]) {
      const response = await remove(ID, { version });
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe(PAGE);
    }
    expect((await get(`${PAGE}/remove`, { visitor: root })).headers.get('location')).toBe(PAGE);
    expect(await count("audit_log WHERE action = 'account.remove'")).toBe(1);
  });

  it('leaves its address free: it gets a new account, and an admin can add it', async () => {
    const by = {
      actorId: 'u-root',
      region: null,
      now: new Date(),
      newId: () => crypto.randomUUID(),
    };
    const entry = { id: 'b'.repeat(32), email: EMAIL, trustLevel: 'new' } as const;
    expect(await new D1AddedAccounts(env.DB).add(entry, by)).toBe('done');
    await signInLink('again');
    const form = { token: 'again', next: '/', display_name: 'Someone' };
    expect((await postForm('/login/verify', form)).status).toBe(303);
    const account = await new D1AccountRepository(env.DB).findByEmail(EMAIL);
    expect(account).toMatchObject({ displayName: 'Someone', trustLevel: 'new', status: 'active' });
    expect(account?.id).not.toBe(ID);
    expect(await row()).toMatchObject({ display_name: REMOVED_NAME, email: null });
  });
});

describe('the last active admin', () => {
  it('is not removed, and reads why', async () => {
    expect(await html('/admin/accounts/u-root/remove', root)).toContain(
      'This is the only active admin',
    );
    const response = await remove('u-root');
    expect(response.status).toBe(409);
    expect(await response.text()).toContain('This is the only active admin');
    expect(await row('u-root')).toMatchObject({ trust_level: 'admin', removed_at: null });
    expect(await count('audit_log')).toBe(0);
  });

  it('can remove their own account once there is another one, and is signed out', async () => {
    await signedIn('admin', { id: 'u-two', name: 'Two' });
    expect(await html('/admin/accounts/u-root/remove', root)).toContain('This is your own account');
    const response = await remove('u-root');
    expect(response.headers.get('location')).toBe('/');
    expect(response.headers.get('set-cookie')).toMatch(/^__Host-session=;/);
    expect((await get('/account', { visitor: root })).status).toBe(303);
    expect(await row('u-root')).toMatchObject({ display_name: REMOVED_NAME });
  });

  it('stays when two admins remove each other at the same moment', async () => {
    await signedIn('admin', { id: 'u-two', name: 'Two' });
    const slow = request();
    const read = pauseAfter(slow.repo, 'siteVersion');
    const late = removal(slow, { id: 'u-two', actorId: 'u-root' });
    await read.reachedBy(late);
    expect(await removal(request(), { id: 'u-root', actorId: 'u-two' })).toMatchObject({
      status: 'changed',
    });
    read.resume();
    expect(await late).toEqual({ status: 'not-admin' });
    expect(await row('u-two')).toMatchObject({ trust_level: 'admin', removed_at: null });
  });

  it('stays when two admins remove themselves at the same moment', async () => {
    await signedIn('admin', { id: 'u-two', name: 'Two' });
    const slow = request();
    const read = pauseAfter(slow.repo, 'siteVersion');
    const late = removal(slow, { id: 'u-two', actorId: 'u-two' });
    await read.reachedBy(late);
    await removal(request(), { id: 'u-root', actorId: 'u-root' });
    read.resume();
    expect(await late).toEqual({ status: 'only-admin' });
    expect(await row('u-two')).toMatchObject({ trust_level: 'admin', removed_at: null });
  });
});

describe('a request that runs while the account is removed', () => {
  it('brings no session back with a sign-in link', async () => {
    await signInLink('before');
    await remove();
    const late = await postForm('/login/verify', {
      token: 'before',
      next: '/',
      display_name: NAME,
    });
    expect(late.status).toBe(400);
    expect(await late.text()).toContain('This sign-in link doesn’t work');
    expect(await count(`users WHERE email = '${EMAIL}'`)).toBe(0);
  });

  it('brings no session back if it has used the link already', async () => {
    await signInLink('race');
    const use = D1AccountRepository.prototype.useSignInToken;
    vi.spyOn(D1AccountRepository.prototype, 'useSignInToken').mockImplementation(async function (
      this: D1AccountRepository,
      ...args
    ) {
      const email = await use.apply(this, args);
      await remove();
      return email;
    });
    const response = await postForm('/login/verify', { token: 'race', next: '/' });
    expect(response.status).toBe(403);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await count(`sessions WHERE user_id = '${ID}'`)).toBe(0);
  });

  it('leaves no region of a sign-up that has just made the account', async () => {
    await signInLink('first', 'guest@anytown.example');
    const create = D1AccountRepository.prototype.createAccount;
    vi.spyOn(D1AccountRepository.prototype, 'createAccount').mockImplementation(async function (
      this: D1AccountRepository,
      input,
    ) {
      const account = await create.call(this, input);
      expect((await remove(input.id)).status).toBe(303);
      return account;
    });
    const response = await call(
      new Request(`${ORIGIN}/login/verify`, {
        method: 'POST',
        headers: { origin: ORIGIN },
        body: new URLSearchParams({ token: 'first', next: '/', display_name: 'Guest' }),
        cf: { country: 'US', regionCode: 'XX' },
      } as RequestInit),
    );
    expect(response.status).toBe(403);
    expect(await count("audit_log WHERE action = 'account.signup'")).toBe(1);
    expect(await everythingStored()).not.toContain('US-XX');
  });

  it('renews no session, adds no passkey and makes no passkey number', async () => {
    const accounts = new D1AccountRepository(env.DB);
    const passkeys = new D1PasskeyRepository(env.DB);
    const session = await accounts.findSession(await sessionHash(rosa), new Date());
    if (!session) throw new Error('no session');
    await remove();
    const before = await row();
    const end = new Date(Date.now() + 1e9).toISOString();
    expect(await accounts.renewSession(session, end, new Date())).toBeNull();
    expect(await addPasskey(rosa)).toBe('signed-out');
    expect(await passkeys.owner(session.account, 'anytown.example', 'handle')).toBeNull();
    await passkeys.declineOffer(ID, new Date());
    expect(await row()).toEqual(before);
    expect(await count('credentials')).toBe(0);
  });

  it('stores no new name, whichever comes first', async () => {
    const slow = request();
    const read = pauseAfter(slow.repo, 'siteVersion');
    const renaming = rename('Rosie', slow);
    await read.reachedBy(renaming);
    await removal();
    read.resume();
    expect(await renaming).toEqual({ status: 'signed-out' });
    expect(await row()).toMatchObject({ display_name: REMOVED_NAME });
    expect(await count("audit_log WHERE action = 'account.name'")).toBe(0);
  });

  it('a new name that comes first goes with the rest', async () => {
    const slow = request();
    const read = pauseAfter(slow.repo, 'siteVersion');
    const removing = removal(slow);
    await read.reachedBy(removing);
    expect(await rename('Rosie')).toMatchObject({ status: 'changed' });
    read.resume();
    expect(await removing).toEqual({ status: 'changed', waiting: [] });
    expect(await everythingStored()).not.toMatch(/Rosie|Rosamund/);
  });

  it('a publish that read the old name: no list keeps it', async () => {
    const slow = request();
    const point = pauseAfter(slow.repo, 'recentChanges');
    const publishing = publish('oak', slow);
    await point.reachedBy(publishing);
    expect(await removal()).toEqual({ status: 'changed', waiting: [] });
    point.resume();
    expect((await publishing).ok).toBe(true);
    for (const key of LISTS) {
      const stored = (await new R2HtmlStore(env.CONTENT).get(key))?.html;
      expect(stored).toContain(REMOVED_NAME);
      expect(stored).not.toContain(NAME);
    }
  });

  it('an upload: it is refused, or its page has no name', async () => {
    const insert = D1PhotoRepository.prototype.insert;
    const spy = vi.spyOn(D1PhotoRepository.prototype, 'insert');
    spy.mockImplementationOnce(async function (this: D1PhotoRepository, ...args) {
      const outcome = await insert.apply(this, args);
      await removal();
      return outcome;
    });
    const photo = await uploaded(rosa);
    const page = (await new R2HtmlStore(env.CONTENT).get(`html/media/${photo.id}.html`))?.html;
    expect(page).toContain(`Photo by ${REMOVED_NAME}`);
    expect(page).not.toContain(NAME);

    const files = await storedFiles();
    const ron = await signedIn('trusted', { id: 'u-ron', name: 'Ron' });
    spy.mockImplementationOnce(async function (this: D1PhotoRepository, ...args) {
      await removal(request(), { id: 'u-ron' });
      return insert.apply(this, args);
    });
    expect((await upload(ron, await picture())).status).toBe(403);
    expect(await storedFiles()).toEqual(files);
    expect(await count('photos')).toBe(1);
  });

  it('an approval of a photo: the page of the photo never keeps the name', async () => {
    await run("UPDATE users SET trust_level = 'new' WHERE id = ?", ID);
    const photo = await uploaded(rosa);
    const deps = photoDeps();
    const point = pauseAfter(deps.photos, 'change');
    const approving = changePhoto(deps, photo, 'approve', {
      actorId: 'u-root',
      reason: '',
      region: null,
    });
    await point.reachedBy(approving);
    expect(await removal()).toMatchObject({ status: 'changed' });
    point.resume();
    expect(await approving).toMatchObject({ status: 'changed' });
    const page = (await new R2HtmlStore(env.CONTENT).get(`html/media/${photo.id}.html`))?.html;
    expect(page).toContain(`Photo by ${REMOVED_NAME}`);
    expect(page).not.toContain(NAME);
  });

  it('a change by another admin: the later one of the two is refused', async () => {
    const accounts = new D1AccountAdmin(env.DB);
    const seen = await accounts.find(ID);
    if (!seen) throw new Error('no account');
    await remove();
    const by = {
      actorId: 'u-root',
      reason: 'x',
      region: null,
      now: new Date(),
      newId: () => 'late',
    };
    expect(await accounts.change(seen, { trustLevel: 'moderator' }, by)).toBe('conflict');
    expect(await accounts.change(seen, { status: 'suspended' }, by)).toBe('conflict');
  });

  it('an older form: the version rises, also for an account that had the role and status of a removed one', async () => {
    await run("UPDATE users SET trust_level = 'new', status = 'suspended' WHERE id = ?", ID);
    const version = await versionOf(ID);
    expect((await remove(ID, { version })).status).toBe(303);
    expect(Number(await versionOf(ID))).toBeGreaterThan(Number(version));
  });

  it('the end of the role of the admin: nothing is removed', async () => {
    await signedIn('admin', { id: 'u-two', name: 'Two' });
    const slow = request();
    const read = pauseAfter(slow.repo, 'siteVersion');
    const removing = removal(slow);
    await read.reachedBy(removing);
    await run("UPDATE users SET trust_level = 'trusted' WHERE id = 'u-root'");
    await expectNoChange(async () => {
      read.resume();
      expect(await removing).toEqual({ status: 'not-admin' });
    });
  });

  it('changes that never end: it gives up, and removes nothing', async () => {
    const deps = request();
    const read = deps.repo.siteVersion.bind(deps.repo);
    deps.repo.siteVersion = async () => (await read()) - 1;
    await expectNoChange(async () => expect(await removal(deps)).toEqual({ status: 'busy' }));
  });
});

describe('a failure', () => {
  beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));

  it('in the last statement removes nothing', async () => {
    await signInLink('kept');
    await run(
      `CREATE TRIGGER broken BEFORE UPDATE OF removed_at ON users BEGIN SELECT RAISE(ABORT, 'no'); END`,
    );
    await expectNoChange(async () => expect((await remove()).status).toBe(500));
    expect(await count('email_tokens')).toBe(1);
  });

  it('while the pages render keeps them in the queue, and the admin reads that', async () => {
    await publish('oak');
    const put = vi.spyOn(R2HtmlStore.prototype, 'put').mockRejectedValue(new Error('R2 is down'));
    const response = await remove();
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Some pages still show the old name');
    expect(await row()).toMatchObject({ display_name: REMOVED_NAME, email: null });
    expect(await waitingKeys()).toEqual(LISTS);
    put.mockRestore();
    await submitRevision(request(), revision('elm', source({ title: 'Elm', type: 'topic' })));
    for (const key of LISTS)
      expect((await new R2HtmlStore(env.CONTENT).get(key))?.html).not.toContain(NAME);
  });
});
