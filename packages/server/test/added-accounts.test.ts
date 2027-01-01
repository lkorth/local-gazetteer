import { env } from 'cloudflare:workers';
import type { AddedLevel, GeoGateConfig, TrustLevel } from '@local-gazetteer/core';
import { RATE_LIMITS, periodEnd } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../src/accounts.js';
import type { MailMessage } from '../src/index.js';
import { D1AccountRepository, D1AddedAccounts, createWorker } from '../src/index.js';
import { ORIGIN } from './helpers.js';
import type { Visitor } from './http.js';
import { call, signedIn } from './http.js';

// The accounts that an admin adds (decision 0030), on a site that takes edits and new accounts only
// from US-XX, unless a test says otherwise.

const LIST = '/admin/accounts';
const NEW = `${LIST}/new`;
const ROSA = 'rosa@anytown.example';
const INSIDE = 'US-XX';
const OUTSIDE = 'CA-ON';
const EDIT: GeoGateConfig = { edit: { regions: ['US-XX'], label: 'Anytown and nearby' } };

let sent: MailMessage[] = [];
/** What the mail provider does with the next messages. */
let provider: (message: MailMessage) => Promise<void>;
const withMail = (geoGate?: GeoGateConfig) =>
  createWorker(
    { ...testConfig, ...(geoGate && { geoGate }) },
    { mailer: () => ({ send: (message) => provider(message) }) },
  );
const LIMITED = withMail(EDIT);
const OPEN = withMail();

const added = () => new D1AddedAccounts(env.DB);
let root: Visitor;
let log: ReturnType<typeof vi.spyOn>[];
beforeEach(async () => {
  sent = [];
  provider = async (message) => void sent.push(message);
  log = (['error', 'warn', 'log'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
  root = await signedIn('admin', { id: 'u-root', name: 'Root' });
});
afterEach(() => vi.restoreAllMocks());

interface Options {
  visitor?: Visitor | null;
  form?: Record<string, string>;
  from?: string;
  handler?: typeof LIMITED;
  bindings?: typeof env;
  origin?: string;
  originHeader?: string;
}

function visit(path: string, options: Options = {}) {
  const { visitor, form, from = OUTSIDE, handler = LIMITED, origin = ORIGIN } = options;
  const headers = new Headers({ accept: 'text/html' });
  if (visitor) headers.set('cookie', visitor.cookie);
  if (form) headers.set('origin', options.originHeader ?? origin);
  const [country, regionCode] = from.split('-');
  const request = new Request(`${origin}${path}`, {
    headers,
    redirect: 'manual',
    cf: { country, regionCode },
    ...(form && {
      method: 'POST',
      body: new URLSearchParams({ ...(visitor && { csrf: visitor.csrf }), ...form }),
    }),
  } as RequestInit);
  return call(request, options.bindings, handler);
}

const add = (email = ROSA, trustLevel = 'trusted', options: Options = {}) =>
  visit(NEW, {
    visitor: root,
    ...options,
    form: { email, trust_level: trustLevel, ...options.form },
  });

async function entry(email = ROSA) {
  const found = await added().findByEmail(email);
  if (!found) throw new Error(`${email} is not added`);
  return found;
}

const press = async (
  step: 'remove' | 'email',
  options: Options & { id?: string; attempt?: number | string } = {},
) => {
  const { id = (await entry()).id, attempt = 1, ...rest } = options;
  return visit(`${LIST}/added/${id}/${step}`, {
    visitor: root,
    ...rest,
    form: { ...(step === 'email' && { attempt: String(attempt) }), ...rest.form },
  });
};

/** A sign-in link that the address got, as its token. */
async function link(email = ROSA): Promise<string> {
  const token = crypto.randomUUID();
  await new D1AccountRepository(env.DB).createSignInToken({
    tokenHash: await sha256Hex(token),
    email,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    staleBefore: new Date(0).toISOString(),
  });
  return token;
}

const open = (token: string, options: Options = {}) =>
  visit('/login/verify', { ...options, form: { token, display_name: 'Rosa', next: '/account' } });

const accountOf = (email = ROSA) =>
  env.DB.prepare('SELECT id, display_name, trust_level, status FROM users WHERE email = ?')
    .bind(email)
    .first<{ id: string; display_name: string; trust_level: TrustLevel; status: string }>();

async function auditRows() {
  const { results } = await env.DB.prepare(
    'SELECT actor_id, action, target, detail FROM audit_log ORDER BY created_at, rowid',
  ).all<{ actor_id: string; action: string; target: string; detail: string | null }>();
  return results;
}

const setLevel = (id: string, level: TrustLevel) =>
  env.DB.prepare('UPDATE users SET trust_level = ? WHERE id = ?').bind(level, id).run();

/** Emails that count against the limit of this admin today. */
const counted = (id = root.id) =>
  env.DB.prepare('SELECT SUM(count) AS n FROM rate_limits WHERE key = ?')
    .bind(`add-account:${id}`)
    .first<number | null>('n');

describe('who can add an account, send the email again and remove the address', () => {
  it('is nobody but an active admin', async () => {
    await add();
    const { id } = await entry();
    await env.DB.prepare("UPDATE added_accounts SET email_status = 'failed'").run();
    const before = await auditRows();
    for (const level of ['moderator', 'trusted', 'new'] as const) {
      const visitor = await signedIn(level);
      const options = { visitor, from: INSIDE };
      expect((await visit(NEW, options)).status, level).toBe(403);
      for (const answer of [
        await add('ann@anytown.example', 'new', options),
        await press('email', { id, ...options }),
        await press('remove', { id, ...options }),
      ]) {
        expect(answer.status, level).toBe(403);
        expect(await answer.text()).not.toContain('rosa@');
      }
    }
    expect((await added().list()).map((one) => [one.email, one.emailStatus])).toEqual([
      [ROSA, 'failed'],
    ]);
    expect(sent).toHaveLength(1);
    expect(await auditRows()).toEqual(before);
  });

  it('is nobody without the CSRF token or from another site', async () => {
    const refused = await add(ROSA, 'trusted', { form: { csrf: 'wrong' } });
    expect(refused.status).toBe(403);
    const html = await refused.text();
    expect(html).toContain(`value="${ROSA}"`);
    expect(html).toContain('Your session changed');
    const elsewhere = { originHeader: 'https://evil.example' };
    expect((await add(ROSA, 'trusted', elsewhere)).status).toBe(403);
    expect(await added().list()).toEqual([]);

    provider = () => Promise.reject(new Error('HTTP 500'));
    await add();
    for (const step of ['email', 'remove'] as const) {
      const wrong = await press(step, { form: { csrf: 'wrong' } });
      expect(wrong.status).toBe(403);
      expect(await wrong.text()).toContain('Your session changed');
      expect((await press(step, elsewhere)).status).toBe(403);
    }
    expect(await entry()).toMatchObject({ emailStatus: 'failed', attempt: 1 });
  });

  it('is nobody who is signed out, and the form comes back with its text', async () => {
    const answer = await add(ROSA, 'trusted', { visitor: null });
    expect(answer.status).toBe(401);
    const html = await answer.text();
    expect(html).toContain(`value="${ROSA}"`);
    expect(html).toMatch(/value="trusted"[^>]* checked/);
    expect(await added().list()).toEqual([]);
    await add();
    for (const step of ['email', 'remove'] as const) {
      const response = await press(step, { visitor: null, from: INSIDE });
      expect(response.headers.get('location')).toBe('/login?next=%2Fadmin%2Faccounts');
    }
    expect(await added().list()).toHaveLength(1);
  });

  it('is checked again in the transaction, for someone who loses the role meanwhile', async () => {
    await signedIn('admin', { id: 'u-other' });
    const losing = <K extends 'add' | 'remove' | 'startEmail'>(name: K) => {
      const real = D1AddedAccounts.prototype[name] as (...args: unknown[]) => Promise<unknown>;
      vi.spyOn(D1AddedAccounts.prototype, name).mockImplementationOnce(async function (
        this: D1AddedAccounts,
        ...args: unknown[]
      ) {
        await setLevel(root.id, 'moderator');
        return real.apply(this, args);
      } as never);
    };
    losing('add');
    const refused = await add();
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain('Only admins can change this');
    expect(await added().list()).toEqual([]);
    expect(sent).toEqual([]);
    expect(await counted()).toBe(0);

    await setLevel(root.id, 'admin');
    provider = () => Promise.reject(new Error('HTTP 500'));
    await add();
    provider = async (message) => void sent.push(message);
    losing('startEmail');
    expect((await press('email')).status).toBe(403);
    expect(sent).toEqual([]);
    await setLevel(root.id, 'admin');
    losing('remove');
    expect((await press('remove')).status).toBe(403);
    expect(await entry()).toMatchObject({ emailStatus: 'failed', attempt: 1 });
  });

  it('is nobody who is suspended meanwhile', async () => {
    await signedIn('admin', { id: 'u-other' });
    await env.DB.prepare("UPDATE users SET status = 'suspended' WHERE id = 'u-root'").run();
    const by = { actorId: 'u-root', region: null, now: new Date(), newId: () => 'log-1' };
    const one = { id: 'a'.repeat(32), email: ROSA, trustLevel: 'new' } as const;
    expect(await added().add(one, by)).toBe('not-admin');
    expect(await auditRows()).toEqual([]);
  });
});

describe('an address that an admin adds', () => {
  it('gets an email with the way to the sign-in page, and no link that signs in', async () => {
    const response = await add(' Rosa@Anytown.example ');
    expect(response.status).toBe(303);
    const { id } = await entry();
    expect(response.headers.get('location')).toBe(`${LIST}#added-${id}`);
    expect(sent).toHaveLength(1);
    const [message] = sent;
    expect(message?.to).toBe(ROSA);
    expect(message?.subject).toBe(`You can now join ${testConfig.site.name}`);
    expect(message?.text).toContain(`Root, who helps run ${testConfig.site.name}`);
    expect(message?.text).toContain(`\n${testConfig.site.origin}/login\n`);
    expect(message?.text).toContain('You can do this from anywhere.');
    expect(message?.text).not.toMatch(/token|verify/);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM email_tokens').first('n')).toBe(0);
    // No account yet, only the entry.
    expect(await accountOf()).toBeNull();
    const html = await (await visit(LIST, { visitor: root })).text();
    expect(html).toContain(ROSA);
    expect(html).toMatch(/Trusted editor, added by .*Root.*, email sent/);
  });

  it('learns in the email where the site says what it keeps', async () => {
    await add(ROSA);
    expect(sent[0]?.text).not.toContain('keeps about you');
    await env.DB.exec('DELETE FROM added_accounts');
    const site = { ...testConfig.site, privacyPage: { slug: 'your-data' } };
    const handler = createWorker(
      { ...testConfig, site, geoGate: EDIT },
      { mailer: () => ({ send: (message) => provider(message) }) },
    );
    await add(ROSA, 'trusted', { handler });
    expect(sent[1]?.text).toContain(
      `\nWhat ${site.name} keeps about you: ${site.origin}/your-data\n`,
    );
  });

  it.each(['moderator', 'admin', ''])('never gets the role "%s"', async (level) => {
    const response = await add(ROSA, level);
    expect(response.status).toBe(422);
    expect(await response.text()).toContain('Choose a role.');
    expect(await added().list()).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('has to be an email address', async () => {
    const response = await add('rosa', 'new');
    expect(response.status).toBe(422);
    const html = await response.text();
    expect(html).toContain('Enter a full email address');
    expect(html).toContain('value="rosa"');
    expect(sent).toEqual([]);
  });

  it('works on a site without limits too, whose email says nothing about places', async () => {
    expect((await add(ROSA, 'trusted', { handler: OPEN })).status).toBe(303);
    expect(sent[0]?.text).not.toContain('anywhere');
    expect((await open(await link(), { handler: OPEN })).status).toBe(303);
    expect((await accountOf())?.trust_level).toBe('trusted');
  });

  it('is in no log, no audit row and no web address', async () => {
    const places: (string | null)[] = [];
    const go = async (answer: Promise<Response>) => {
      const response = await answer;
      places.push(response.headers.get('location'));
      // The links and forms of the page that the answer shows.
      const html = await response.text();
      places.push(...[...html.matchAll(/(?:href|action)="([^"]*)"/g)].map(([, to]) => to ?? ''));
    };
    provider = () => Promise.reject(new Error('HTTP 500'));
    await go(add());
    await go(add());
    await go(visit(LIST, { visitor: root }));
    await go(press('remove'));
    provider = async (message) => void sent.push(message);
    await go(add());
    await go(press('email'));
    await go(open(await link()));
    await go(add());
    expect(places.join('\n')).not.toMatch(/rosa|%40/i);
    expect(JSON.stringify(await auditRows())).not.toMatch(/rosa@/i);
    const lines = log.flatMap((spy) => spy.mock.calls.flat().map(String));
    expect(lines.join('\n')).toContain('HTTP 500');
    expect(lines.join('\n')).not.toMatch(/rosa/i);
    const { results } = await env.DB.prepare('SELECT key FROM rate_limits').all();
    expect(JSON.stringify(results)).not.toMatch(/rosa/i);
  });

  it('shows its email in the development mailbox', async () => {
    const origin = 'http://localhost:8787';
    const bindings = { ...env, LOCAL_DEV: 'true' } as typeof env;
    const visitor = await signedIn('admin', { id: 'u-dev', origin });
    const local = { origin, bindings, visitor, handler: createWorker(testConfig) };
    expect((await add(ROSA, 'new', local)).status).toBe(303);
    const html = await (await visit('/login/dev-mailbox', local)).text();
    expect(html).toContain('You can now join');
    expect(html).toContain(`href="${origin}/login"`);
  });
});

describe('the first sign-in of someone who was added', () => {
  it.each(['new', 'trusted'] as const)(
    'works from outside, and makes a %s account once',
    async (level: AddedLevel) => {
      await add('Rosa@Anytown.Example', level);
      const { id } = await entry();
      sent = [];
      const asked = await visit('/login', { form: { email: 'ROSA@anytown.example', next: '/' } });
      expect(asked.status).toBe(200);
      const token = /token=([\w-]+)/.exec(sent[0]?.text ?? '')?.[1] ?? '';
      const page = await (await visit(`/login/verify?token=${token}`)).text();
      expect(page).toContain('Create your account');
      expect(page).not.toContain('New accounts are only for');
      // Their own name, and it has to be a valid one.
      const noName = await visit('/login/verify', { form: { token } });
      expect(noName.status).toBe(422);
      expect(await added().list()).toHaveLength(1);

      const response = await open(token);
      expect(response.status).toBe(303);
      expect(response.headers.get('set-cookie')).toContain('session=');
      const account = await accountOf();
      expect(account).toMatchObject({ display_name: 'Rosa', trust_level: level });
      expect(await added().list()).toEqual([]);
      const rows = await auditRows();
      expect(rows.map((r) => [r.actor_id, r.action, r.target])).toEqual([
        ['u-root', 'added-account.add', id],
        ['u-root', 'account.added', account?.id],
        [account?.id, 'account.signup', account?.id],
      ]);
      expect(JSON.parse(rows[1]?.detail ?? '')).toEqual({ addedAs: level, entry: id });
      const history = await (await visit(`${LIST}/${account?.id}`, { visitor: root })).text();
      expect(history).toMatch(/Root<\/a> added <a [^>]*>Rosa<\/a> with the role/);
    },
  );

  it('works from outside for this address only', async () => {
    await add();
    sent = [];
    for (const email of [
      'rosa2@anytown.example',
      'rosa@anytown.example.org',
      'osa@anytown.example',
    ]) {
      const asked = await visit('/login', { form: { email, next: '/' } });
      expect(asked.status, email).toBe(403);
      expect(await asked.text()).toContain('There’s no account with the address');
      expect((await open(await link(email))).status, email).toBe(403);
      expect(await accountOf(email)).toBeNull();
    }
    expect(sent).toEqual([]);
    expect(await added().list()).toHaveLength(1);
  });

  it('works from inside with the same role', async () => {
    await add();
    expect((await open(await link(), { from: INSIDE })).status).toBe(303);
    expect((await accountOf())?.trust_level).toBe('trusted');
  });

  it('gives nobody else a role', async () => {
    await add();
    await open(await link('ann@anytown.example'), { from: INSIDE });
    expect((await accountOf('ann@anytown.example'))?.trust_level).toBe('new');
    expect(await added().list()).toHaveLength(1);
  });

  it('works after the admin lost the role, and the list says so', async () => {
    await signedIn('admin', { id: 'u-other', name: 'Other' });
    await add();
    const other = await signedIn('admin', { id: 'u-third' });
    await setLevel(root.id, 'new');
    const list = await (await visit(LIST, { visitor: other })).text();
    expect(list).toContain('(no longer an active admin)');
    expect((await open(await link())).status).toBe(303);
    expect((await accountOf())?.trust_level).toBe('trusted');
  });

  it('makes one account from two links at the same moment', async () => {
    for (const from of [OUTSIDE, INSIDE]) {
      const email = `twice-${from.toLowerCase()}@anytown.example`;
      await add(email);
      const create = D1AccountRepository.prototype.createAccount;
      vi.spyOn(D1AccountRepository.prototype, 'createAccount').mockImplementationOnce(
        async function (this: D1AccountRepository, input) {
          await create.call(this, { ...input, id: `first-${from}` });
          return create.call(this, input);
        },
      );
      const response = await open(await link(email), { from });
      expect(response.status, from).toBe(303);
      expect(response.headers.get('set-cookie')).toContain('session=');
      expect(await accountOf(email)).toMatchObject({ id: `first-${from}`, trust_level: 'trusted' });
    }
    const actions = (await auditRows()).map((r) => r.action);
    expect(actions.filter((action) => action === 'account.added')).toHaveLength(2);
  });
});

describe('an address that an admin removes', () => {
  it('can make no account from outside any more, also with a link from before', async () => {
    await add();
    const token = await link();
    const { id } = await entry();
    const response = await press('remove');
    expect(response.headers.get('location')).toBe(LIST);
    expect(await added().list()).toEqual([]);
    expect((await auditRows()).at(-1)).toEqual({
      actor_id: 'u-root',
      action: 'added-account.remove',
      target: id,
      detail: null,
    });
    sent = [];
    expect((await visit('/login', { form: { email: ROSA, next: '/' } })).status).toBe(403);
    expect(sent).toEqual([]);
    expect((await open(token)).status).toBe(403);
    expect(await accountOf()).toBeNull();
    // The link isn't used up. From inside, it makes an account like any other.
    expect((await open(token, { from: INSIDE })).status).toBe(303);
    expect((await accountOf())?.trust_level).toBe('new');
  });

  it.each([
    [OUTSIDE, 'no account'],
    [INSIDE, 'a new account'],
  ])('makes %s get %s if that happens during the sign-in', async (from) => {
    await add();
    const token = await link();
    const create = D1AccountRepository.prototype.createAccount;
    vi.spyOn(D1AccountRepository.prototype, 'createAccount').mockImplementationOnce(async function (
      this: D1AccountRepository,
      input,
    ) {
      expect((await press('remove')).status).toBe(303);
      return create.call(this, input);
    });
    const response = await open(token, { from });
    if (from === INSIDE) {
      expect(response.status).toBe(303);
      expect((await accountOf())?.trust_level).toBe('new');
    } else {
      expect(response.status).toBe(403);
      expect(response.headers.has('set-cookie')).toBe(false);
      const html = await response.text();
      expect(html).toContain('Your account wasn’t created');
      expect(html).toContain('New accounts are only for people in Anytown and nearby');
      expect(await accountOf()).toBeNull();
    }
    expect((await auditRows()).map((r) => r.action)).not.toContain('account.added');
  });

  it('is too late once the person signed in, and the page leads to the account', async () => {
    await add();
    const { id } = await entry();
    await open(await link());
    const account = await accountOf();
    const before = await auditRows();
    const response = await press('remove', { id });
    expect(response.status).toBe(409);
    const html = await response.text();
    expect(html).toContain('This person has an account now');
    expect(html).toContain(`href="${LIST}/${account?.id}"`);
    expect((await accountOf())?.trust_level).toBe('trusted');
    expect(await auditRows()).toEqual(before);
  });

  it('is gone for the second admin who removes it', async () => {
    await add();
    const { id } = await entry();
    await press('remove');
    const response = await press('remove', { id });
    expect(response.status).toBe(409);
    expect(await response.text()).toContain('Another admin may have removed it already.');
    expect((await press('remove', { id: 'unknown' })).status).toBe(409);
  });
});

describe('an address that has an account or was added before', () => {
  it.each(['active', 'suspended'] as const)(
    'gets no second role and no email, and the page leads to the %s account',
    async (status) => {
      await signedIn('new', { id: 'u-sam', name: 'Sam', status });
      const response = await add('U-Sam@anytown.example');
      expect(response.status).toBe(409);
      const html = await response.text();
      expect(html).toContain(`<a href="${LIST}/u-sam">Sam</a>`);
      expect(html.includes('It’s suspended.')).toBe(status === 'suspended');
      expect(await accountOf('u-sam@anytown.example')).toMatchObject({
        trust_level: 'new',
        status,
      });
      expect(await added().list()).toEqual([]);
      expect(await auditRows()).toEqual([]);
      expect(sent).toEqual([]);
    },
  );

  it('is refused in the transaction, if the person signed up a moment before', async () => {
    const real = D1AddedAccounts.prototype.add;
    vi.spyOn(D1AddedAccounts.prototype, 'add').mockImplementationOnce(async function (
      this: D1AddedAccounts,
      ...args
    ) {
      await open(await link(), { from: INSIDE });
      return real.apply(this, args);
    });
    const response = await add();
    expect(response.status).toBe(409);
    expect(await response.text()).toContain('already has an account');
    expect((await accountOf())?.trust_level).toBe('new');
    expect(await added().list()).toEqual([]);
    expect(sent).toEqual([]);
    expect(await counted()).toBe(0);
  });

  it('is added once by two admins at the same moment', async () => {
    const other = await signedIn('admin', { id: 'u-other' });
    const answers = await Promise.all([add(), add(ROSA, 'new', { visitor: other })]);
    expect(answers.map((a) => a.status).sort()).toEqual([303, 409]);
    const late = answers.find((a) => a.status === 409);
    expect(await late?.text()).toContain('An admin already added this email address');
    expect(await added().list()).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(await auditRows()).toHaveLength(1);
  });

  it('never has both in the database, also after a change with SQL', async () => {
    await add();
    await signedIn('new', { id: 'u-sam' });
    await env.DB.prepare(
      "UPDATE users SET email = 'ROSA@anytown.example' WHERE id = 'u-sam'",
    ).run();
    expect(await added().list()).toEqual([]);
    expect((await accountOf())?.trust_level).toBe('new');
  });
});

describe('an email that can’t be sent', () => {
  it('keeps the entry, says so, and goes out once with another try', async () => {
    provider = () => Promise.reject(new Error('HTTP 500'));
    const response = await add();
    expect(response.status).toBe(502);
    expect(await response.text()).toContain('The email couldn’t be sent');
    expect(await entry()).toMatchObject({ emailStatus: 'failed', attempt: 1 });
    const list = await (await visit(LIST, { visitor: root })).text();
    expect(list).toContain('they may not know that they can sign in');
    // The person can sign in all the same.
    expect((await visit(`/login/verify?token=${await link()}`)).status).toBe(200);

    provider = async (message) => void sent.push(message);
    // Two presses of the same button.
    const { id } = await entry();
    const answers = await Promise.all([press('email', { id }), press('email', { id })]);
    expect(answers.map((a) => a.headers.get('location'))).toEqual(
      Array(2).fill(`${LIST}#added-${id}`),
    );
    expect(sent.map((m) => m.to)).toEqual([ROSA]);
    expect(await entry()).toMatchObject({ emailStatus: 'sent', attempt: 2 });
    // The email is out, so an old form sends nothing.
    for (const attempt of [1, 2]) await press('email', { id, attempt });
    expect(sent).toHaveLength(1);
    // The first add, with its failure, and the one that worked.
    expect(await counted()).toBe(2);
  });

  it('keeps its address, role and admin, also after a change with SQL', async () => {
    await add();
    await signedIn('new', { id: 'u-sam' });
    await env.DB.prepare("UPDATE users SET email = 'sam@anytown.example' WHERE id = 'u-sam'").run();
    for (const change of [
      "email = 'SAM@anytown.example'",
      "trust_level = 'new'",
      "added_by = 'u-sam'",
    ])
      await expect(env.DB.prepare(`UPDATE added_accounts SET ${change}`).run()).rejects.toThrow(
        'an added account keeps',
      );
    expect(await entry()).toMatchObject({ email: ROSA, trustLevel: 'trusted' });
  });

  it('sends nothing for a form without a real number, and counts nothing', async () => {
    provider = () => Promise.reject(new Error('HTTP 500'));
    await add();
    provider = async (message) => void sent.push(message);
    const { id } = (await entry())!;
    // The limit is used up, and a form that can do nothing doesn't say so.
    await env.DB.prepare('UPDATE rate_limits SET count = 20').run();
    for (const attempt of ['', '0', '-1', '1.5', 'abc', 'NaN', 'Infinity', '1e309']) {
      const response = await press('email', { id, attempt });
      expect([response.status, response.headers.get('location')]).toEqual([
        303,
        `${LIST}#added-${id}`,
      ]);
    }
    expect(sent).toEqual([]);
    expect(await entry()).toMatchObject({ emailStatus: 'failed', attempt: 1 });
    expect(await counted()).toBe(20);
  });

  it('goes to the entry of the form, also if an admin added the address again meanwhile', async () => {
    provider = () => Promise.reject(new Error('HTTP 500'));
    await add();
    const first = (await entry())!;
    const by = {
      actorId: root.id,
      region: null,
      now: new Date(),
      newId: () => crypto.randomUUID(),
    };
    const real = D1AddedAccounts.prototype.startEmail;
    const started = await real.call(added(), first.id, 1, root.id);
    await added().remove(first.id, by);
    await added().add({ id: 'b'.repeat(32), email: ROSA, trustLevel: 'new' }, by);
    expect(started).toEqual({ id: first.id, email: ROSA, attempt: 2 });
    await added().finishEmail(started!.id, started!.attempt, 'failed');
    expect(await entry()).toMatchObject({ id: 'b'.repeat(32), emailStatus: 'sending', attempt: 1 });
  });

  it('says that nobody knows if the server could not keep the result', async () => {
    vi.spyOn(D1AddedAccounts.prototype, 'finishEmail').mockRejectedValueOnce(new Error('D1_ERROR'));
    expect((await add()).status).toBe(303);
    expect(sent).toHaveLength(1);
    expect(await entry()).toMatchObject({ emailStatus: 'sending' });
    expect(await (await visit(LIST, { visitor: root })).text()).toContain('they may get it twice');
  });

  it('is never sent for someone who signed in or was removed meanwhile', async () => {
    provider = () => Promise.reject(new Error('HTTP 500'));
    await add();
    const { id } = await entry();
    provider = async (message) => void sent.push(message);
    await open(await link());
    const response = await press('email', { id });
    expect(response.status).toBe(409);
    expect(await response.text()).toContain('This person has an account now');
    expect(sent).toEqual([]);
  });

  it('adds nobody on a site without a mail provider, and keeps the form', async () => {
    const handler = createWorker({ ...testConfig, geoGate: EDIT });
    const response = await add(ROSA, 'trusted', { handler });
    expect(response.status).toBe(503);
    const html = await response.text();
    expect(html).toContain('This site can’t send email yet');
    expect(html).toContain(`value="${ROSA}"`);
    expect(await added().list()).toEqual([]);
    expect(await counted()).toBeNull();
    await add();
    await env.DB.prepare("UPDATE added_accounts SET email_status = 'failed'").run();
    const again = await press('email', { handler });
    expect(again.status).toBe(503);
    expect(await again.text()).toContain('No email was sent.');
    expect(await entry()).toMatchObject({ emailStatus: 'failed', attempt: 1 });
  });
});

describe('the daily limit', () => {
  const rule = RATE_LIMITS.accountAdd;
  const fill = (id: string, count: number) =>
    env.DB.prepare('INSERT INTO rate_limits (key, expires_at, count) VALUES (?, ?, ?)')
      .bind(`add-account:${id}`, periodEnd(rule, new Date()).toISOString(), count)
      .run();

  it('stops the admin, also with a removal in between, and nobody else', async () => {
    await fill(root.id, rule.requests - 1);
    expect((await add()).status).toBe(303);
    await press('remove');
    const response = await add();
    expect(response.status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    const html = await response.text();
    expect(html).toContain(`your limit of ${rule.requests} of these emails a day`);
    expect(html).toContain(`value="${ROSA}"`);
    expect(await added().list()).toEqual([]);
    const other = await signedIn('admin', { id: 'u-other' });
    expect((await add(ROSA, 'new', { visitor: other })).status).toBe(303);
  });

  it('counts another try to send the email', async () => {
    provider = () => Promise.reject(new Error('HTTP 500'));
    await add();
    await env.DB.prepare('UPDATE rate_limits SET count = ?').bind(rule.requests).run();
    provider = async (message) => void sent.push(message);
    const response = await press('email');
    expect(response.status).toBe(429);
    expect(await response.text()).toContain('No email was sent.');
    expect(sent).toEqual([]);
    expect(await entry()).toMatchObject({ emailStatus: 'failed', attempt: 1 });
  });

  it('does not count what adds nobody', async () => {
    await signedIn('new', { id: 'u-sam' });
    await add('rosa');
    await add('u-sam@anytown.example');
    expect(await counted()).toBeNull();
    await add();
    await add();
    expect(await counted()).toBe(1);
  });

  it('adds nobody while it can’t count', async () => {
    await env.DB.exec('DROP TABLE rate_limits');
    const response = await add();
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('Nothing was added.');
    expect(await added().list()).toEqual([]);
    expect(sent).toEqual([]);
  });
});
