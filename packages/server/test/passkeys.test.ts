import { env } from 'cloudflare:workers';
import { MAX_PASSKEYS, PASSKEY_CHALLENGE_TTL_MS, RATE_LIMITS } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { SettingsService } from '@simplewebauthn/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailMessage } from '../src/index.js';
import { D1AccountRepository, createApp } from '../src/index.js';
import { sha256Hex } from '../src/accounts.js';
import { D1PasskeyRepository } from '../src/passkeys.js';
import { D1RateLimiter } from '../src/rate-limiter.js';
import type { AddAnswerOptions, AnswerOptions } from './authenticator.js';
import { Authenticator } from './authenticator.js';
import { KEY_CERTIFICATE, TEST_ROOT } from './certificates.js';
import { ORIGIN } from './helpers.js';
import type { RequestOptions, Visitor } from './http.js';
import { call, get, postForm, signedIn } from './http.js';

const NOW = new Date('2026-06-01T12:20:00.000Z');
const TOO_LATE = 'The passkey wasn’t used in time';
const NOT_ACCEPTED = 'This passkey doesn’t work here';
const NOT_ADDED = 'The passkey wasn’t added';

let logged: string[] = [];
let sent: MailMessage[] = [];
/** The site with a mailer, as in production. */
const handler = createApp(testConfig, {
  mailer: () => ({ send: async (message) => void sent.push(message) }),
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  logged = [];
  sent = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => {
      logged.push(parts.map(String).join(' '));
    });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const post = (path: string, form: Record<string, string>, options: RequestOptions = {}) =>
  postForm(path, form, { handler, ...options });

interface AddOptions {
  challenge: string;
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  excludeCredentials: { id: string; transports: string[] }[];
}

async function addOptions(visitor: Visitor, options: RequestOptions = {}): Promise<AddOptions> {
  const response = await post('/account/passkeys/options', {}, { visitor, ...options });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  return response.json();
}

/** Adds a passkey through the two requests of the browser. */
async function add(
  visitor: Visitor,
  authenticator: Authenticator,
  options: { name?: string; broken?: AddAnswerOptions } & RequestOptions = {},
): Promise<Response> {
  const { name = 'Phone', broken, ...request } = options;
  const credential = await authenticator.add(await addOptions(visitor, request), broken);
  return post('/account/passkeys', { credential, name }, { visitor, ...request });
}

/** An account with a passkey. */
async function withPasskey(id = 'dot', settings: { step?: number } = {}) {
  const visitor = await signedIn('trusted', { id });
  const authenticator = await Authenticator.create(settings);
  const response = await add(visitor, authenticator);
  expect(response.status).toBe(303);
  const passkey = response.headers.get('location')?.replace('/account#passkey-', '') ?? '';
  return { visitor, authenticator, passkey };
}

/** What a browser holds after it asked for a challenge to sign in. */
interface Asked {
  options: { challenge: string; rpId: string };
  cookie: string;
}

async function ask(request: RequestOptions = {}): Promise<Asked> {
  const response = await post('/login/passkey/options', {}, request);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return { options: await response.json(), cookie };
}

/** A visitor who has only this cookie. */
const holding = (cookie: string): Visitor => ({ id: '', csrf: '', cookie });

/** The same visitor, whose cookie for a sign-in challenge has the token of the session. */
const sharingToken = (visitor: Visitor): Visitor => ({
  ...visitor,
  cookie: `${visitor.cookie}; ${visitor.cookie.replace('session', 'passkey')}`,
});

async function signIn(
  authenticator: Authenticator,
  settings: { broken?: AnswerOptions; next?: string; asked?: Asked } = {},
): Promise<Response> {
  const asked = settings.asked ?? (await ask());
  const credential = await authenticator.signIn(asked.options, settings.broken);
  return post(
    '/login/passkey',
    { credential, next: settings.next ?? '/edit/elm-park' },
    { visitor: holding(asked.cookie) },
  );
}

const rows = async <T = Record<string, unknown>>(sql: string) =>
  (await env.DB.prepare(sql).all<T>()).results;
const count = async (table: string) =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>('n')) ?? 0;
const suspend = (id: string) =>
  env.DB.prepare("UPDATE users SET status = 'suspended' WHERE id = ?").bind(id).run();
const audits = () =>
  rows<{ action: string }>('SELECT action, actor_id, target, detail FROM audit_log ORDER BY rowid');

describe('adding a passkey', () => {
  it('asks for one that needs no email address and that proves who uses it', async () => {
    const visitor = await signedIn('trusted', { id: 'dot', name: 'Dot' });
    const options = await addOptions(visitor);
    expect(options).toMatchObject({
      rp: { id: 'anytown.example', name: 'The Anytown Gazetteer' },
      user: { name: 'dot@anytown.example', displayName: 'Dot' },
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      attestation: 'none',
      excludeCredentials: [],
      timeout: PASSKEY_CHALLENGE_TTL_MS,
    });
    // The handle is random. It names neither the person nor the account.
    expect(options.user.id).toMatch(/^[\w-]{43}$/);
    expect(atob(options.user.id.replace(/-/g, '+').replace(/_/g, '/'))).not.toContain('dot');
    const again = await addOptions(visitor);
    expect(again.user.id).toBe(options.user.id);
    expect(again.challenge).not.toBe(options.challenge);
    const other = await addOptions(await signedIn('trusted', { id: 'ron' }));
    expect(other.user.id).not.toBe(options.user.id);
  });

  it('stores the passkey, lists it, logs it and tells the owner', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const authenticator = await Authenticator.create();
    const response = await add(visitor, authenticator, { name: ' Work <laptop> ' });
    expect(response.status).toBe(303);
    const [stored] = await rows('SELECT * FROM credentials');
    expect(stored).toMatchObject({
      credential_id: authenticator.credentialId,
      user_id: 'dot',
      name: 'Work <laptop>',
      rp_id: 'anytown.example',
      sign_count: 0,
      transports: '["hybrid","internal"]',
      created_at: NOW.toISOString(),
      last_used_at: null,
    });
    expect(response.headers.get('location')).toBe(`/account#passkey-${stored?.id}`);

    const account = await (await get('/account', { visitor })).text();
    expect(account).toContain(`href="/account/passkeys/${stored?.id}">Work &lt;laptop&gt;</a>`);
    expect(account).toMatch(/Added <time[^>]*>Jun 1, 2026<\/time>, never used/);

    expect(await audits()).toEqual([
      {
        action: 'account.add-passkey',
        actor_id: 'dot',
        target: 'dot',
        detail: JSON.stringify({ passkey: stored?.id }),
      },
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: 'dot@anytown.example',
      subject: 'A passkey was added to your account at The Anytown Gazetteer',
    });
    expect(sent[0]?.text).toContain('The passkey “Work <laptop>” was added');
    expect(sent[0]?.text).toContain(`${ORIGIN}/account\n`);
    expect(logged).toEqual([]);

    // The browser does not offer the same device again.
    expect((await addOptions(visitor)).excludeCredentials).toEqual([
      { id: authenticator.credentialId, type: 'public-key', transports: ['hybrid', 'internal'] },
    ]);
  });

  it('gives a passkey without a name a default one', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    await add(visitor, await Authenticator.create(), { name: '  ' });
    expect(await rows('SELECT name FROM credentials')).toEqual([{ name: 'Passkey' }]);
  });

  it('refuses a bad name before the device makes a passkey, but not after', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const early = await post('/account/passkeys/options', { name: 'x'.repeat(41) }, { visitor });
    expect(early.status).toBe(422);
    expect(await early.json()).toEqual({
      message: 'A passkey name must be 40 characters or fewer.',
    });
    const late = await add(visitor, await Authenticator.create(), { name: 'x'.repeat(41) });
    expect(late.status).toBe(303);
    expect(await rows('SELECT name FROM credentials')).toEqual([{ name: 'Passkey' }]);
  });

  it.each<[string, AddAnswerOptions]>([
    ['another origin', { origin: 'https://evil.example' }],
    ['the same host over HTTP', { origin: 'http://anytown.example' }],
    ['a frame on another site', { crossOrigin: true, topOrigin: 'https://evil.example' }],
    ['a frame, as Safari reports it', { crossOrigin: true }],
    ['another relying party', { rpId: 'evil.example' }],
    ['the type of a sign-in', { type: 'webauthn.get' }],
    ['nobody present', { userPresent: false }],
    ['a person who proved nothing', { userVerified: false }],
    ['an unknown attestation', { attestation: { fmt: 'made-up', attStmt: new Map() } }],
    [
      'a self-attestation with a wrong signature',
      {
        attestation: {
          fmt: 'packed',
          attStmt: new Map<string, unknown>([
            ['alg', -7],
            ['sig', new Uint8Array(70)],
          ]),
        },
      },
    ],
  ])('refuses an answer with %s', async (_, broken) => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const response = await add(visitor, await Authenticator.create(), { broken });
    expect(response.status).toBe(400);
    const html = await response.text();
    expect(html).toContain(NOT_ADDED);
    // What the person typed is still there.
    expect(html).toContain('value="Phone"');
    expect(await count('credentials')).toBe(0);
    expect(await count('audit_log')).toBe(0);
    expect(sent).toEqual([]);
  });

  it('refuses a certificate, and never opens the address of its revocation list', async () => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.reject(new Error('no network')));
    const bytes = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const visitor = await signedIn('trusted', { id: 'dot' });
    for (const fmt of ['packed', 'fido-u2f'] as const) {
      // The library follows the address only if it trusts the root.
      SettingsService.setRootCertificates({ identifier: fmt, certificates: [bytes(TEST_ROOT)] });
      const attStmt = new Map<string, unknown>([
        ['alg', -7],
        ['sig', new Uint8Array(70)],
        ['x5c', [bytes(KEY_CERTIFICATE)]],
      ]);
      const broken = { attestation: { fmt, attStmt } };
      const response = await add(visitor, await Authenticator.create(), { broken });
      SettingsService.setRootCertificates({ identifier: fmt, certificates: [] });
      expect(response.status).toBe(400);
      expect(request, fmt).not.toHaveBeenCalled();
    }
  });

  it('takes a credential id of any length that the specification allows', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const longest = await Authenticator.create({ id: new Uint8Array(1023).fill(7) });
    expect((await add(visitor, longest)).status).toBe(303);
    expect((await signIn(longest)).status).toBe(303);
    const tooLong = await Authenticator.create({ id: new Uint8Array(1024).fill(7) });
    expect((await add(visitor, tooLong)).status).toBe(400);
    const empty = await Authenticator.create({ id: new Uint8Array() });
    expect((await add(visitor, empty, { broken: { outerId: 'AAAA' } })).status).toBe(400);
    expect(await count('credentials')).toBe(1);
    await expect(
      env.DB.prepare(
        "INSERT INTO credentials SELECT 'p', '', user_id, public_key, 0, '[]', rp_id, 'P', created_at, NULL FROM credentials",
      ).run(),
    ).rejects.toThrow('CHECK constraint failed');
  });

  it('refuses text that is no answer', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const good = JSON.parse(await (await Authenticator.create()).add(await addOptions(visitor)));
    const change = (response: Record<string, unknown>) =>
      JSON.stringify({ ...good, response: { ...good.response, ...response } });
    for (const credential of [
      '',
      'not JSON',
      'null',
      '[]',
      '{"id":"a"}',
      change({ clientDataJSON: '%%%' }),
      change({ clientDataJSON: btoa('null') }),
      change({ clientDataJSON: 7 }),
      change({ attestationObject: 'x'.repeat(20_000) }),
      JSON.stringify({ ...good, id: 7 }),
    ]) {
      const response = await post('/account/passkeys', { credential }, { visitor });
      expect(response.status, credential.slice(0, 80)).toBe(400);
      expect(await response.text()).toContain(NOT_ADDED);
    }
    // None of them used up the challenge, but malformed CBOR does.
    expect(await count('passkey_challenges')).toBe(1);
    for (const attestationObject of ['AAAA', 'oWNmbXQ', '____', btoa('\x81'.repeat(6000))]) {
      const { challenge } = await addOptions(visitor);
      const clientDataJSON = btoa(
        JSON.stringify({ type: 'webauthn.create', challenge, origin: ORIGIN }),
      );
      const credential = change({ clientDataJSON, attestationObject });
      expect((await post('/account/passkeys', { credential }, { visitor })).status).toBe(400);
    }
    expect(await count('passkey_challenges')).toBe(1);
    expect(await count('credentials')).toBe(0);
  });

  it('takes an answer once, in time, and only from the session that asked', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const other = await signedIn('trusted', { id: 'ron' });
    const credential = await (await Authenticator.create()).add(await addOptions(visitor));
    const send = (sender: Visitor) =>
      post('/account/passkeys', { credential }, { visitor: sender });
    expect((await send(other)).status).toBe(400);
    expect((await send(visitor)).status).toBe(303);
    expect((await send(visitor)).status).toBe(400);
    expect(await count('credentials')).toBe(1);

    const late = await (await Authenticator.create()).add(await addOptions(visitor));
    vi.setSystemTime(NOW.getTime() + PASSKEY_CHALLENGE_TTL_MS);
    expect((await post('/account/passkeys', { credential: late }, { visitor })).status).toBe(400);
    // The next challenge clears the expired one.
    await addOptions(visitor);
    expect(await count('passkey_challenges')).toBe(1);
  });

  it('never takes a challenge for a sign-in, even from the same browser', async () => {
    const visitor = sharingToken(await signedIn('trusted', { id: 'dot' }));
    const { options } = await ask({ visitor });
    const [stored] = await rows('SELECT browser_hash FROM passkey_challenges');
    expect(await rows('SELECT id_hash FROM sessions')).toEqual([{ id_hash: stored?.browser_hash }]);
    const authenticator = await Authenticator.create();
    const credential = await authenticator.add({
      challenge: options.challenge,
      rp: { id: options.rpId },
      user: { id: 'x' },
    });
    expect((await post('/account/passkeys', { credential }, { visitor })).status).toBe(400);
    expect(await count('passkey_challenges')).toBe(1);
  });

  it('never moves a credential id to another account or another key', async () => {
    const { visitor, authenticator } = await withPasskey('dot');
    const before = await rows('SELECT * FROM credentials');
    const id = Uint8Array.from(
      atob(authenticator.credentialId.replace(/-/g, '+').replace(/_/g, '/')),
      (char) => char.charCodeAt(0),
    );
    const thief = await Authenticator.create({ id });
    expect(thief.credentialId).toBe(authenticator.credentialId);
    for (const taker of [await signedIn('trusted', { id: 'ron' }), visitor]) {
      const response = await add(taker, thief);
      expect(response.status).toBe(409);
      expect(await response.text()).toContain(NOT_ADDED);
    }
    expect(await rows('SELECT * FROM credentials')).toEqual(before);
    await expect(env.DB.prepare("UPDATE credentials SET user_id = 'ron'").run()).rejects.toThrow(
      'never changes its key or its account',
    );
  });

  it('stops at the most passkeys that an account can have', async () => {
    const { visitor } = await withPasskey('dot');
    const waiting = await (await Authenticator.create()).add(await addOptions(visitor));
    // They were made for an address that the site had before.
    await env.DB.prepare(
      `INSERT INTO credentials (id, credential_id, user_id, public_key, sign_count, rp_id, name, created_at)
       SELECT 'p' || value, 'c' || value, 'dot', x'00', 0, 'old.example', 'Old', '2026-01-01T12:00:00.000Z'
       FROM json_each(?)`,
    )
      .bind(JSON.stringify(Array.from({ length: MAX_PASSKEYS - 1 }, (_, i) => i)))
      .run();
    const early = await post('/account/passkeys/options', {}, { visitor });
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ message: expect.stringContaining('Remove one') });
    const late = await post('/account/passkeys', { credential: waiting }, { visitor });
    expect(late.status).toBe(409);
    expect(await count('credentials')).toBe(MAX_PASSKEYS);
    expect(await audits()).toHaveLength(1);

    const html = await (await get('/account', { visitor })).text();
    expect(html).toContain(`reached the limit of ${MAX_PASSKEYS} passkeys`);
    expect(html).not.toContain('data-passkey="add"');
    expect(html).toMatch(/Works only at old\.example, added <time[^>]*>Jan 1, 2026</);
  });

  it('gives no passkey to an account that nobody can recover', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    for (const email of [null, '', ' ']) {
      await env.DB.prepare("UPDATE users SET email = ? WHERE id = 'dot'").bind(email).run();
      const response = await post('/account/passkeys/options', {}, { visitor });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        message: expect.stringContaining('no email address'),
      });
    }
    // Nor does it get a handle.
    expect(await rows("SELECT passkey_handle FROM users WHERE id = 'dot'")).toEqual([
      { passkey_handle: null },
    ]);
    await expect(
      env.DB.prepare(
        `INSERT INTO credentials (id, credential_id, user_id, public_key, sign_count, rp_id, name, created_at)
         VALUES ('p', 'c', 'system', x'00', 0, 'anytown.example', 'P', '2026-01-01T00:00:00.000Z')`,
      ).run(),
    ).rejects.toThrow('needs an active account with an email address');
  });

  it('refuses an account that was suspended between the challenge and the answer', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const credential = await (await Authenticator.create()).add(await addOptions(visitor));
    await suspend('dot');
    const response = await post('/account/passkeys', { credential }, { visitor });
    expect(response.status).toBe(401);
    expect(await response.text()).toContain('You’re signed out');
    expect((await post('/account/passkeys/options', {}, { visitor })).status).toBe(401);
    // Also after the suspension ends, because the session is gone.
    await env.DB.prepare("UPDATE users SET status = 'active' WHERE id = 'dot'").run();
    expect((await post('/account/passkeys', { credential }, { visitor })).status).toBe(401);
    expect(await count('credentials')).toBe(0);
  });

  it.each([
    ['the person signs out', "DELETE FROM sessions WHERE user_id = 'dot'"],
    ['the session expires', "UPDATE sessions SET expires_at = '2026-06-01T12:20:00.000Z'"],
    ['an admin suspends the account', "UPDATE users SET status = 'suspended' WHERE id = 'dot'"],
  ])('stores nothing if %s while the answer is checked', async (_, change) => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const credential = await (await Authenticator.create()).add(await addOptions(visitor));
    const original = D1PasskeyRepository.prototype.add;
    const spy = vi.spyOn(D1PasskeyRepository.prototype, 'add').mockImplementation(async function (
      this: D1PasskeyRepository,
      ...args
    ) {
      await env.DB.prepare(change).run();
      return original.apply(this, args);
    });
    const response = await post('/account/passkeys', { credential }, { visitor });
    expect(spy).toHaveBeenCalledOnce();
    expect(response.status).toBe(401);
    expect(await response.text()).toContain('You’re signed out');
    expect(await count('credentials')).toBe(0);
    expect(await count('audit_log')).toBe(0);
    expect(sent).toEqual([]);
  });

  it('says so if the account loses its email address while the answer is checked', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const credential = await (await Authenticator.create()).add(await addOptions(visitor));
    await env.DB.prepare("UPDATE users SET email = ' ' WHERE id = 'dot'").run();
    const response = await post('/account/passkeys', { credential }, { visitor });
    expect(response.status).toBe(409);
    expect(await response.text()).toContain('no email address');
    expect(await count('credentials')).toBe(0);
  });

  it('keeps the passkey when no email can be sent', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    for (const mailer of [
      () => ({ send: () => Promise.reject(new Error('provider down')) }),
      () => null,
    ]) {
      const options = { handler: createApp(testConfig, { mailer }) };
      expect((await add(visitor, await Authenticator.create(), options)).status).toBe(303);
    }
    expect(await count('credentials')).toBe(2);
    expect(logged).toHaveLength(2);
    for (const line of logged) {
      expect(line).toContain('sending an email about a passkey failed');
      expect(line).not.toContain('dot');
    }
  });

  it('limits the tries of an account, and refuses them without a working limiter', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    for (let i = 0; i < RATE_LIMITS.passkeyPerAccount.requests; i++) await addOptions(visitor);
    const response = await post('/account/passkeys/options', {}, { visitor });
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe(String(40 * 60));
    expect(await response.json()).toEqual({
      message: 'You’ve tried to add a passkey too many times. Try again in 40 minutes.',
    });
    // Another account has its own limit, and sign-in links are not affected.
    await addOptions(await signedIn('trusted', { id: 'ron' }));
    expect((await post('/login', { email: 'dot@anytown.example' })).status).toBe(200);

    vi.spyOn(D1RateLimiter.prototype, 'take').mockRejectedValue(new Error('D1 is down'));
    const failed = await post('/account/passkeys/options', {}, { visitor });
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({
      message: 'The site can’t add a passkey right now. Try again in a few minutes.',
    });
    expect(logged.join()).toContain('the passkey rate limit failed');
  });
});

describe('signing in with a passkey', () => {
  it('starts a session as the email link does, and replaces the earlier one', async () => {
    const { visitor, authenticator } = await withPasskey('dot');
    const { options, cookie } = await ask({ visitor });
    expect(cookie).toMatch(/^__Host-passkey=[\w-]{43}$/);
    expect(options).toMatchObject({ rpId: 'anytown.example', userVerification: 'required' });
    expect(options).not.toHaveProperty('allowCredentials');
    const [before] = await rows('SELECT id_hash FROM sessions');

    vi.setSystemTime(NOW.getTime() + 60_000);
    const response = await post(
      '/login/passkey',
      { credential: await authenticator.signIn(options), next: '/edit/elm-park' },
      { visitor: holding(`${visitor.cookie}; ${cookie}`) },
    );
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/edit/elm-park');
    const cookies = response.headers.getSetCookie();
    expect(cookies[0]).toMatch(
      /^__Host-session=[\w-]{43}\.\d+; Max-Age=\d+; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    );
    expect(cookies[1]).toMatch(/^__Host-passkey=; Max-Age=0; Path=\/; Secure$/);
    const sessions = await rows('SELECT id_hash, user_id FROM sessions');
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.user_id).toBe('dot');
    expect(sessions[0]?.id_hash).not.toBe(before?.id_hash);

    const session = holding(cookies[0]?.split(';')[0] ?? '');
    const account = await get('/account', { visitor: session });
    expect(await account.text()).toMatch(/last used <time[^>]*>Jun 1, 2026</);
    expect(await rows('SELECT last_used_at FROM credentials')).toEqual([
      { last_used_at: '2026-06-01T12:21:00.000Z' },
    ]);
    expect(logged).toEqual([]);
  });

  it('ties the challenge to a cookie that lasts as long and never leaves the site', async () => {
    const response = await post('/login/passkey/options', {});
    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/; Max-Age=300; Path=\/; HttpOnly; Secure; SameSite=Strict$/);
    const token = /=([\w-]{43});/.exec(cookie)?.[1] ?? '';
    expect(await rows('SELECT browser_hash FROM passkey_challenges')).toEqual([
      { browser_hash: await sha256Hex(token) },
    ]);
  });

  it('never leads to another site', async () => {
    const { authenticator } = await withPasskey();
    for (const next of ['//evil.example', 'https://evil.example', '/\\evil.example', ''])
      expect((await signIn(authenticator, { next })).headers.get('location')).toBe('/');
  });

  it.each<[string, AnswerOptions]>([
    ['another origin', { origin: 'https://evil.example' }],
    ['another port', { origin: 'https://anytown.example:8443' }],
    ['a frame on another site', { crossOrigin: true, topOrigin: 'https://evil.example' }],
    ['a frame, as Safari reports it', { crossOrigin: true }],
    ['another relying party', { rpId: 'evil.example' }],
    ['the type of a new passkey', { type: 'webauthn.create' }],
    ['nobody present', { userPresent: false }],
    ['a person who proved nothing', { userVerified: false }],
  ])('refuses an answer with %s', async (_, broken) => {
    const { authenticator } = await withPasskey();
    const response = await signIn(authenticator, { broken });
    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('set-cookie')).toBeNull();
    const html = await response.text();
    expect(html).toContain(NOT_ACCEPTED);
    expect(html).toContain('name="next" value="/edit/elm-park"');
    expect(await rows('SELECT last_used_at FROM credentials')).toEqual([{ last_used_at: null }]);
    expect(await count('sessions')).toBe(1);
  });

  it('says the same for a wrong key, a wrong handle, an unknown and a removed passkey', async () => {
    const { visitor, authenticator, passkey } = await withPasskey('dot');
    const answers: string[] = [];
    type Answer = { id: string; rawId: string; response: Record<string, unknown> };
    const send = async (by: Authenticator, alter: (answer: Answer) => void = () => {}) => {
      const asked = await ask();
      const answer = JSON.parse(await by.signIn(asked.options)) as Answer;
      alter(answer);
      const response = await post(
        '/login/passkey',
        { credential: JSON.stringify(answer), next: '/' },
        { visitor: holding(asked.cookie) },
      );
      expect(response.status).toBe(400);
      answers.push(await response.text());
    };
    const stranger = await Authenticator.create();
    stranger.handle = authenticator.handle;
    await send(stranger);
    await send(stranger, (answer) => {
      answer.id = answer.rawId = authenticator.credentialId;
    });
    await send(authenticator, ({ response }) => {
      response.userHandle = 'another-handle';
    });
    await send(authenticator, ({ response }) => {
      delete response.userHandle;
    });
    await send(authenticator, ({ response }) => {
      response.signature = 'AAAA';
    });
    expect((await post(`/account/passkeys/${passkey}/remove`, {}, { visitor })).status).toBe(303);
    await send(authenticator);
    expect(answers).toHaveLength(6);
    expect(new Set(answers).size).toBe(1);
    expect(answers[0]).toContain(NOT_ACCEPTED);
    expect(await count('sessions')).toBe(1);
  });

  it('refuses a passkey that is removed while the answer is checked', async () => {
    const { authenticator } = await withPasskey();
    const original = D1PasskeyRepository.prototype.recordUse;
    vi.spyOn(D1PasskeyRepository.prototype, 'recordUse').mockImplementation(async function (
      this: D1PasskeyRepository,
      ...args
    ) {
      await env.DB.exec('DELETE FROM credentials');
      return original.apply(this, args);
    });
    const response = await signIn(authenticator);
    expect(response.status).toBe(400);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('takes an answer once, in time, and only from the browser that asked', async () => {
    const { authenticator } = await withPasskey();
    const asked = await ask();
    const credential = await authenticator.signIn(asked.options);
    const send = (visitor?: Visitor) =>
      post('/login/passkey', { credential, next: '/' }, visitor ? { visitor } : {});
    const other = await ask();
    for (const visitor of [undefined, holding(other.cookie), holding('__Host-passkey=x')]) {
      const response = await send(visitor);
      expect(response.status).toBe(400);
      expect(await response.text()).toContain(TOO_LATE);
    }
    // Two copies at the same moment: one of them counts.
    const both = await Promise.all([send(holding(asked.cookie)), send(holding(asked.cookie))]);
    expect(both.map((r) => r.status).sort()).toEqual([303, 400]);
    expect((await send(holding(asked.cookie))).status).toBe(400);

    const late = await ask();
    vi.setSystemTime(NOW.getTime() + PASSKEY_CHALLENGE_TTL_MS);
    const response = await signIn(authenticator, { asked: late });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain(TOO_LATE);
  });

  it('works in two tabs of one browser', async () => {
    const { authenticator } = await withPasskey();
    const first = await ask();
    const second = await ask({ visitor: holding(first.cookie) });
    expect(second.cookie).toBe(first.cookie);
    expect((await signIn(authenticator, { asked: first })).status).toBe(303);
    expect((await signIn(authenticator, { asked: second })).status).toBe(303);
  });

  it('never takes a challenge to add a passkey, even from the same browser', async () => {
    const { visitor, authenticator } = await withPasskey();
    const { challenge } = await addOptions(visitor);
    const credential = await authenticator.signIn({ challenge, rpId: 'anytown.example' });
    const response = await post(
      '/login/passkey',
      { credential },
      { visitor: sharingToken(visitor) },
    );
    expect(await response.text()).toContain(TOO_LATE);
    expect(await count('passkey_challenges')).toBe(1);
  });

  it('takes no passkey that was made for another host name', async () => {
    const { authenticator } = await withPasskey();
    // As after a change of `site.origin`. A key in software can sign for any host name.
    await env.DB.batch([
      env.DB.prepare('DROP TRIGGER credentials_stay_with_their_account'),
      env.DB.prepare("UPDATE credentials SET rp_id = 'old.example'"),
    ]);
    const response = await signIn(authenticator);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain(NOT_ACCEPTED);
    expect(await rows('SELECT last_used_at FROM credentials')).toEqual([{ last_used_at: null }]);
  });

  it('refuses deeply nested data from the device', async () => {
    const { authenticator } = await withPasskey();
    const broken = { extensions: new Uint8Array(8000).fill(0x81) };
    const response = await signIn(authenticator, { broken });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain(NOT_ACCEPTED);
  });

  it('looks up only what can be a challenge', async () => {
    const { authenticator } = await withPasskey();
    const asked = await ask();
    const take = vi.spyOn(D1PasskeyRepository.prototype, 'takeChallenge');
    for (const challenge of ['', 'short', 'x'.repeat(44), `${'x'.repeat(42)}%`, 'x'.repeat(5000)]) {
      const options = { ...asked.options, challenge };
      expect((await signIn(authenticator, { asked: { ...asked, options } })).status).toBe(400);
    }
    expect(take).not.toHaveBeenCalled();
  });

  it('refuses text that is no answer', async () => {
    const { cookie } = await ask();
    const tooLong = JSON.stringify({ id: 'x'.repeat(20_000) });
    for (const credential of ['', 'not JSON', 'null', '7', '{}', '{"response":null}', tooLong]) {
      const response = await post('/login/passkey', { credential }, { visitor: holding(cookie) });
      expect(response.status).toBe(400);
      expect(await response.text()).toContain(NOT_ACCEPTED);
    }
  });

  it('gives a suspended account the answer of the email link', async () => {
    const { authenticator } = await withPasskey('dot');
    const asked = await ask();
    await suspend('dot');
    const byPasskey = await signIn(authenticator, { asked });
    expect(byPasskey.status).toBe(403);
    expect(byPasskey.headers.get('set-cookie')).toBeNull();

    await new D1AccountRepository(env.DB).createSignInToken({
      tokenHash: await sha256Hex('token'),
      email: 'dot@anytown.example',
      createdAt: NOW.toISOString(),
      expiresAt: new Date(NOW.getTime() + 60_000).toISOString(),
      staleBefore: '2000-01-01T00:00:00.000Z',
    });
    const byLink = await post('/login/verify', { token: 'token' });
    expect(byLink.status).toBe(403);
    expect(await byPasskey.text()).toBe(await byLink.text());
    // Without the key, nobody learns that the account is suspended.
    const broken = { userVerified: false };
    expect(await (await signIn(authenticator, { broken })).text()).toContain(NOT_ACCEPTED);
    expect(await count('sessions')).toBe(0);
  });

  it('refuses an account that is suspended while the answer is checked', async () => {
    const { authenticator } = await withPasskey('dot');
    const original = D1AccountRepository.prototype.createSession;
    vi.spyOn(D1AccountRepository.prototype, 'createSession').mockImplementation(async function (
      this: D1AccountRepository,
      ...args
    ) {
      await suspend('dot');
      return original.apply(this, args);
    });
    const response = await signIn(authenticator);
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('This account is suspended');
    expect(await count('sessions')).toBe(0);
  });

  it('notes a counter that does not rise, and still signs in', async () => {
    const { authenticator, passkey } = await withPasskey('dot', { step: 1 });
    expect((await signIn(authenticator)).status).toBe(303);
    expect((await signIn(authenticator, { broken: { counter: 9 } })).status).toBe(303);
    expect((await audits()).map((a) => a.action)).toEqual(['account.add-passkey']);
    expect((await signIn(authenticator, { broken: { counter: 4 } })).status).toBe(303);
    expect((await audits()).at(-1)).toEqual({
      action: 'account.passkey-counter',
      actor_id: 'dot',
      target: 'dot',
      detail: JSON.stringify({ passkey, counter: [9, 4] }),
    });
    expect(await rows('SELECT sign_count FROM credentials')).toEqual([{ sign_count: 4 }]);
  });

  it('expects nothing of the counter of a passkey that syncs', async () => {
    const { authenticator } = await withPasskey();
    for (let i = 0; i < 2; i++) expect((await signIn(authenticator)).status).toBe(303);
    expect((await audits()).map((a) => a.action)).toEqual(['account.add-passkey']);
  });

  it('limits the challenges of a client, and stores no address', async () => {
    const client = '203.0.113.7';
    for (let i = 0; i < RATE_LIMITS.passkeyPerClient.requests; i++) await ask({ client });
    const response = await post('/login/passkey/options', {}, { client });
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe(String(40 * 60));
    expect(await response.json()).toMatchObject({ message: expect.stringContaining('40 minutes') });
    await ask({ client: '198.51.100.20' });
    expect(JSON.stringify(await rows('SELECT * FROM rate_limits'))).not.toContain(client);
    expect(logged).toEqual([]);

    vi.spyOn(D1RateLimiter.prototype, 'take').mockRejectedValue(new Error('D1 is down'));
    await ask({ client });
    expect(logged.join()).toContain('the passkey rate limit failed');
  });

  it('sets no cookie when the challenge cannot be stored', async () => {
    vi.spyOn(D1PasskeyRepository.prototype, 'startChallenge').mockRejectedValue(new Error('down'));
    const response = await post('/login/passkey/options', {});
    expect(response.status).toBe(500);
    expect(response.headers.get('set-cookie')).toBeNull();
  });
});

describe('managing passkeys', () => {
  it('renames a passkey', async () => {
    const { visitor, passkey } = await withPasskey();
    const path = `/account/passkeys/${passkey}`;
    expect(await (await get(path, { visitor })).text()).toContain('<h1>Phone</h1>');
    const response = await post(`${path}/name`, { name: ' Old phone ' }, { visitor });
    expect(response.headers.get('location')).toBe(`/account#passkey-${passkey}`);
    expect(await rows('SELECT name FROM credentials')).toEqual([{ name: 'Old phone' }]);

    const bad = await post(`${path}/name`, { name: 'a\u200bb' }, { visitor });
    expect(bad.status).toBe(422);
    const form = await bad.text();
    expect(form).toContain('can’t contain invisible characters');
    expect(form).toContain('value="a\u200bb"');
    expect(form).toContain('<h1>Old phone</h1>');
  });

  it('removes a passkey, logs it and tells the owner', async () => {
    const { visitor, passkey } = await withPasskey('dot');
    sent = [];
    const path = `/account/passkeys/${passkey}`;
    const response = await post(`${path}/remove`, {}, { visitor });
    expect(response.headers.get('location')).toBe('/account#passkeys');
    expect(await count('credentials')).toBe(0);
    expect((await audits()).at(-1)).toEqual({
      action: 'account.remove-passkey',
      actor_id: 'dot',
      target: 'dot',
      detail: JSON.stringify({ passkey }),
    });
    expect(sent).toMatchObject([
      {
        to: 'dot@anytown.example',
        subject: 'A passkey was removed from your account at The Anytown Gazetteer',
      },
    ]);
    expect((await get(path, { visitor })).status).toBe(404);
    // A second press does nothing.
    expect((await post(`${path}/remove`, {}, { visitor })).status).toBe(404);
    expect(sent).toHaveLength(1);
    expect(await count('audit_log')).toBe(2);
  });

  it('removes a passkey also when the email fails', async () => {
    const { visitor, passkey } = await withPasskey();
    const failing = createApp(testConfig, {
      mailer: () => ({ send: () => Promise.reject(new Error('provider down')) }),
    });
    const path = `/account/passkeys/${passkey}/remove`;
    expect((await post(path, {}, { visitor, handler: failing })).status).toBe(303);
    expect(await count('credentials')).toBe(0);
  });

  it('shows and changes a passkey only for its owner', async () => {
    const { passkey } = await withPasskey('dot');
    const visitor = await signedIn('admin', { id: 'ron' });
    const path = `/account/passkeys/${passkey}`;
    expect((await get(path, { visitor })).status).toBe(404);
    expect((await post(`${path}/name`, { name: 'Mine' }, { visitor })).status).toBe(404);
    expect((await post(`${path}/remove`, {}, { visitor })).status).toBe(404);
    expect(await rows('SELECT name, user_id FROM credentials')).toEqual([
      { name: 'Phone', user_id: 'dot' },
    ]);
    expect(await count('audit_log')).toBe(1);
  });

  it('does nothing for someone who is signed out, and says so', async () => {
    const { passkey } = await withPasskey('dot');
    const path = `/account/passkeys/${passkey}`;
    const page = await get(path);
    expect(page.headers.get('location')).toBe(`/login?next=${encodeURIComponent(path)}`);
    for (const [route, form] of [
      [`${path}/name`, { name: 'Tab <2>' }],
      [`${path}/remove`, {}],
      ['/account/passkeys', { credential: '{}' }],
      ['/account/sign-out-others', {}],
    ] as [string, Record<string, string>][]) {
      const response = await post(route, form);
      expect(response.status).toBe(401);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const html = await response.text();
      expect(html).toContain('You’re signed out');
      if (form.name) expect(html).toContain('Tab &lt;2&gt;');
    }
    expect(await rows('SELECT name FROM credentials')).toEqual([{ name: 'Phone' }]);
  });

  it('signs out every other browser of the account, and no one else', async () => {
    const { visitor } = await withPasskey('dot');
    const other = await signedIn('trusted', { id: 'ron' });
    const session = (idHash: string, expiresAt: string) =>
      env.DB.prepare(
        "INSERT INTO sessions (id_hash, user_id, csrf_token, created_at, expires_at) VALUES (?, 'dot', 'c', ?, ?)",
      )
        .bind(idHash, NOW.toISOString(), expiresAt)
        .run();
    const html = async () => (await get('/account', { visitor })).text();
    // Nothing to sign out, so nothing to log.
    await post('/account/sign-out-others', {}, { visitor });
    expect((await audits()).map((a) => a.action)).toEqual(['account.add-passkey']);
    // Expired, so it does not count.
    await session('old', '2026-01-01T00:00:00.000Z');
    expect(await html()).toContain('No other browsers are signed in');
    await session('second', '2026-07-01T00:00:00.000Z');
    expect(await html()).toContain('One other browser is signed in');
    await session('third', '2026-07-01T00:00:00.000Z');
    expect(await html()).toContain('2 other browsers are signed in');

    const response = await post('/account/sign-out-others', {}, { visitor });
    expect(response.headers.get('location')).toBe('/account#browsers');
    expect(await html()).toContain('No other browsers are signed in');
    expect((await get('/account', { visitor: other })).status).toBe(200);
    expect((await audits()).at(-1)).toMatchObject({
      action: 'account.sign-out-others',
      actor_id: 'dot',
      target: 'dot',
    });
  });
});

describe('requests that are not from our pages', () => {
  it.each([
    '/login/passkey/options',
    '/login/passkey',
    '/account/passkeys/options',
    '/account/passkeys',
    '/account/passkeys/some-id/name',
    '/account/passkeys/some-id/remove',
    '/account/passkey-offer',
    '/account/sign-out-others',
  ])('%s refuses another origin, another type and a huge body', async (path) => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    for (const originHeader of ['https://evil.example', 'null', null])
      expect((await post(path, {}, { visitor, originHeader })).status).toBe(403);

    const send = (type: string | null, body: string) => {
      const headers = new Headers({ origin: ORIGIN, cookie: visitor.cookie });
      if (type) headers.set('content-type', type);
      const bytes = new TextEncoder().encode(body);
      return call(new Request(`${ORIGIN}${path}`, { method: 'POST', headers, body: bytes }));
    };
    for (const type of [null, 'application/json', 'text/plain', 'multipart/form-data'])
      expect((await send(type, '{}')).status).toBe(415);
    const huge = await send('application/x-www-form-urlencoded', `credential=${'x'.repeat(2e6)}`);
    expect(huge.status).toBe(413);
    expect(huge.headers.get('cache-control')).toBe('no-store');
    expect(await count('passkey_challenges')).toBe(0);
  });

  it('needs the token of the session for everything that changes the account', async () => {
    const { visitor, passkey } = await withPasskey('dot');
    const credential = await (await Authenticator.create()).add(await addOptions(visitor));
    const path = `/account/passkeys/${passkey}`;
    for (const csrf of ['', 'wrong']) {
      const options = await post('/account/passkeys/options', { csrf }, { visitor });
      expect(options.status).toBe(403);
      expect(await options.json()).toMatchObject({ message: expect.stringContaining('session') });
      for (const [route, form] of [
        ['/account/passkeys', { credential, name: 'Mine' }],
        [`${path}/name`, { name: 'Mine' }],
        [`${path}/remove`, {}],
        ['/account/sign-out-others', {}],
      ] as [string, Record<string, string>][]) {
        const response = await post(route, { ...form, csrf }, { visitor });
        expect(response.status, route).toBe(403);
        const html = await response.text();
        expect(html).toContain('Your session changed while this page was open');
        if (form.name) expect(html).toContain('value="Mine"');
      }
    }
    expect(await rows('SELECT name FROM credentials')).toEqual([{ name: 'Phone' }]);
    expect(await count('passkey_challenges')).toBe(1);
  });
});

describe('where passkeys work', () => {
  const dev = { bindings: { ...env, LOCAL_DEV: 'true' } };

  it('works on localhost of a development server, at any port', async () => {
    const origin = 'http://localhost:9000';
    const request = { origin, ...dev };
    const visitor = await signedIn('trusted', { id: 'dot', origin });
    const authenticator = await Authenticator.create();
    const added = await add(visitor, authenticator, { broken: { origin }, ...request });
    expect(added.status).toBe(303);
    expect(sent[0]?.text).toContain('http://localhost:9000/account');
    const { options, cookie } = await ask(request);
    expect(options.rpId).toBe('localhost');
    expect(cookie).toMatch(/^passkey=/);
    const response = await post(
      '/login/passkey',
      { credential: await authenticator.signIn(options, { origin }), next: '/' },
      { visitor: holding(cookie), ...request },
    );
    expect(response.status).toBe(303);
    expect(response.headers.get('set-cookie')).toMatch(/^session=/);
  });

  it.each([
    ['the network address of a development server', 'http://192.168.1.20:8850', dev],
    ['a local name without HTTPS', 'http://my-laptop.local:8850', dev],
    ['another host name in production', 'https://www.anytown.example', {}],
  ])('hides everything about passkeys at %s', async (_, origin, more) => {
    const request = { origin, ...more };
    const login = await get('/login', { handler, ...request });
    expect(login.status).toBe(200);
    expect(await login.text()).not.toMatch(/passkey/i);
    const visitor = await signedIn('trusted', { id: 'dot', origin });
    const account = await get('/account', { handler, visitor, ...request });
    expect(account.status).toBe(200);
    const html = await account.text();
    expect(html).not.toMatch(/passkey/i);
    expect(html).toContain('Other browsers');

    // Someone can still send the requests.
    for (const path of ['/account/passkeys/options', '/login/passkey/options']) {
      const options = await post(path, {}, { visitor, ...request });
      expect(options.status).toBe(404);
      expect(await options.json()).toMatchObject({ message: expect.stringContaining('by email') });
    }
    const add = await post('/account/passkeys', { credential: '{}' }, { visitor, ...request });
    expect(add.status).toBe(400);
    expect(await add.text()).toContain('Passkeys don’t work at this web address');
    const answer = await post('/login/passkey', { credential: '{}', next: '/recent' }, request);
    expect(answer.status).toBe(400);
    expect(await answer.text()).toContain('name="next" value="/recent"');
  });

  it('allows WebAuthn only on the pages that use it', async () => {
    const { visitor, passkey } = await withPasskey();
    const policy = async (path: string, options = {}) =>
      (await get(path, options)).headers.get('permissions-policy');
    const allows = (what: 'get' | 'create' | null) =>
      `camera=(), microphone=(), geolocation=(), publickey-credentials-get=${what === 'get' ? '(self)' : '()'}, publickey-credentials-create=${what === 'create' ? '(self)' : '()'}`;
    expect(await policy('/login')).toBe(allows('get'));
    expect(await policy('/account', { visitor })).toBe(allows('create'));
    for (const path of [
      '/',
      '/recent',
      '/login/verify?token=x',
      `/account/passkeys/${passkey}`,
      '/edit/elm-park',
      '/admin/review',
    ])
      expect(await policy(path, { visitor }), path).toBe(allows(null));
    // These answer with the sign-in page or the account page after a problem.
    const failed = await post('/login/passkey', {});
    expect(failed.headers.get('permissions-policy')).toBe(allows('get'));
    for (const path of ['/account/passkeys', '/account/sign-out-others']) {
      const response = await post(path, { csrf: 'wrong' }, { visitor });
      expect(response.headers.get('permissions-policy')).toBe(allows('create'));
    }
  });
});
