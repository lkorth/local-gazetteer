import { env } from 'cloudflare:workers';
import { testConfig } from '@local-gazetteer/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { D1AccountRepository, createApp } from '../src/index.js';
import { sha256Hex } from '../src/accounts.js';
import { D1PasskeyRepository } from '../src/passkeys.js';
import { Authenticator } from './authenticator.js';
import { ORIGIN } from './helpers.js';
import type { RequestOptions, Visitor } from './http.js';
import { get, postForm, signedIn } from './http.js';

// The offer of a passkey after a sign-in with a link (decision 0019).

const OFFER = '/account/passkey-offer';
const NEXT = '/edit/elm-park';
const OFFER_THEN_NEXT = `${OFFER}?next=%2Fedit%2Felm-park`;

const handler = createApp(testConfig, { mailer: () => ({ send: async () => {} }) });

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const post = (path: string, form: Record<string, string>, options: RequestOptions = {}) =>
  postForm(path, form, { handler, ...options });

/** Makes a sign-in link and returns its token. */
async function link(email: string): Promise<string> {
  const token = crypto.randomUUID();
  await new D1AccountRepository(env.DB).createSignInToken({
    tokenHash: await sha256Hex(token),
    email,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    staleBefore: '2000-01-01T00:00:00.000Z',
  });
  return token;
}

/** Presses the button on the page of a link, in a browser that knows passkeys. */
async function verify(email: string, form: Record<string, string> = {}, options = {}) {
  const token = await link(email);
  return post('/login/verify', { token, next: NEXT, passkeys: 'yes', ...form }, options);
}

const location = (response: Response) => response.headers.get('location');

async function challenge(visitor: Visitor) {
  const response = await post('/account/passkeys/options', {}, { visitor });
  expect(response.status).toBe(200);
  return response.json<Parameters<Authenticator['add']>[0]>();
}

async function answer(visitor: Visitor): Promise<string> {
  return (await Authenticator.create()).add(await challenge(visitor));
}

const answeredAt = (id: string) =>
  env.DB.prepare('SELECT passkey_offer_answered_at FROM users WHERE id = ?')
    .bind(id)
    .first('passkey_offer_answered_at');
const passkeyCount = () => env.DB.prepare('SELECT COUNT(*) AS n FROM credentials').first('n');

describe('a sign-in with a link', () => {
  it('leads a new account and an existing one to the offer, signed in', async () => {
    await signedIn('trusted', { id: 'dot' });
    for (const [email, form] of [
      ['dot@anytown.example', {}],
      ['new@anytown.example', { display_name: 'Newbie' }],
    ] as const) {
      const response = await verify(email, form);
      expect(response.status).toBe(303);
      expect(location(response)).toBe(OFFER_THEN_NEXT);
      const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
      const offer = await get(OFFER_THEN_NEXT, { visitor: { id: '', csrf: '', cookie } });
      expect(offer.status).toBe(200);
      expect(offer.headers.get('cache-control')).toBe('no-store');
      expect(await offer.text()).toContain(`name="next" value="${NEXT}"`);
    }
  });

  it('goes straight on without the word of the script', async () => {
    await signedIn('trusted', { id: 'dot' });
    expect(location(await verify('dot@anytown.example', { passkeys: '' }))).toBe(NEXT);
  });

  it('asks the script only where passkeys can work, also after a problem', async () => {
    const token = await link('new@anytown.example');
    const field = 'name="passkeys"';
    expect(await (await get(`/login/verify?token=${token}`)).text()).toContain(field);
    const bad = await post('/login/verify', { token, display_name: 'x' });
    expect(bad.status).toBe(422);
    expect(await bad.text()).toContain(field);

    const elsewhere = { origin: 'https://other-host.example' };
    const page = await get(`/login/verify?token=${token}`, elsewhere);
    expect(await page.text()).not.toContain(field);
    const again = await post('/login/verify', { token, display_name: 'x' }, elsewhere);
    expect(await again.text()).not.toContain(field);
    // The server decides again, whatever the form says.
    await signedIn('trusted', { id: 'dot' });
    expect(location(await verify('dot@anytown.example', {}, elsewhere))).toBe(NEXT);
  });

  it('keeps the way on inside the site', async () => {
    await signedIn('trusted', { id: 'dot' });
    const response = await verify('dot@anytown.example', { next: '//evil.example' });
    expect(location(response)).toBe(`${OFFER}?next=%2F`);
  });

  it('offers it too when another link made the account at the same moment', async () => {
    const create = D1AccountRepository.prototype.createAccount;
    vi.spyOn(D1AccountRepository.prototype, 'createAccount').mockImplementation(async function (
      this: D1AccountRepository,
      input,
    ) {
      await create.call(this, { ...input, id: 'first' });
      return create.call(this, input);
    });
    const response = await verify('twice@anytown.example', { display_name: 'Twice' });
    expect(location(response)).toBe(OFFER_THEN_NEXT);
    expect(await env.DB.prepare('SELECT user_id FROM sessions').first('user_id')).toBe('first');
  });

  it('goes on when the database does not say if there is an offer', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    vi.spyOn(D1PasskeyRepository.prototype, 'isOfferOpen').mockRejectedValue(new Error('D1_ERROR'));
    const response = await verify('dot@anytown.example');
    expect(response.status).toBe(303);
    expect(location(response)).toBe(NEXT);
    expect(response.headers.get('set-cookie')).toContain('__Host-session=');
    expect(location(await get(OFFER_THEN_NEXT, { visitor }))).toBe(NEXT);
    expect(log).toHaveBeenCalledTimes(2);
  });

  it('with a passkey never leads to the offer, even if it is open', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const authenticator = await Authenticator.create();
    const credential = await authenticator.add(await challenge(visitor));
    await post('/account/passkeys', { credential, next: NEXT }, { visitor });
    await env.DB.prepare('UPDATE users SET passkey_offer_answered_at = NULL').run();

    const asked = await post('/login/passkey/options', {});
    const cookie = (asked.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const options = await asked.json<Parameters<Authenticator['signIn']>[0]>();
    const response = await post(
      '/login/passkey',
      { credential: await authenticator.signIn(options), next: NEXT, passkeys: 'yes' },
      { visitor: { id: '', csrf: '', cookie } },
    );
    expect(response.status).toBe(303);
    expect(location(response)).toBe(NEXT);
    expect(response.headers.get('set-cookie')).toContain('__Host-session=');
    expect(await answeredAt('dot')).toBeNull();
  });

  it('tells a suspended account so, and offers nothing', async () => {
    await signedIn('trusted', { id: 'dot', status: 'suspended' });
    expect((await verify('dot@anytown.example')).status).toBe(403);
  });
});

describe('the answer', () => {
  it('no is kept for the account, and the offer never comes back', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const other = await signedIn('trusted', { id: 'ron' });
    const response = await post(OFFER, { next: NEXT }, { visitor });
    expect(response.status).toBe(303);
    expect(location(response)).toBe(NEXT);
    const first = await answeredAt('dot');
    expect(first).toMatch(/^\d{4}-.*Z$/);
    expect(await answeredAt(other.id)).toBeNull();

    expect(location(await get(OFFER_THEN_NEXT, { visitor }))).toBe(NEXT);
    expect(location(await verify('dot@anytown.example'))).toBe(NEXT);
    expect(location(await verify('ron@anytown.example'))).toBe(OFFER_THEN_NEXT);
  });

  it('a second no keeps the time of the first one', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    await env.DB.prepare("UPDATE users SET passkey_offer_answered_at = 'before'").run();
    await post(OFFER, { next: NEXT }, { visitor });
    expect(await answeredAt('dot')).toBe('before');
  });

  it('opening the page is none', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    expect((await get(OFFER_THEN_NEXT, { visitor })).status).toBe(200);
    await challenge(visitor);
    expect(await answeredAt('dot')).toBeNull();
    expect(location(await verify('dot@anytown.example'))).toBe(OFFER_THEN_NEXT);
  });

  it('a passkey from the offer has the usual name and leads on, never off the site', async () => {
    for (const [id, next, to] of [
      ['dot', NEXT, NEXT],
      ['ron', '//evil.example', '/'],
    ] as const) {
      const visitor = await signedIn('trusted', { id });
      const form = { credential: await answer(visitor), next };
      const response = await post('/account/passkeys', form, { visitor });
      expect(response.status).toBe(303);
      expect(location(response)).toBe(to);
      expect(await answeredAt(id)).not.toBeNull();
    }
    const { results } = await env.DB.prepare('SELECT name FROM credentials').all();
    expect(results).toEqual([{ name: 'Passkey' }, { name: 'Passkey' }]);
  });

  it('a passkey from the account page counts too, also after its removal', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const response = await post(
      '/account/passkeys',
      { credential: await answer(visitor), name: 'Phone' },
      { visitor },
    );
    const id = location(response)?.replace('/account#passkey-', '') ?? '';
    expect(id).toMatch(/^[\da-f-]{36}$/);
    expect(location(await verify('dot@anytown.example'))).toBe(NEXT);
    const fresh = await signedInAgain('dot');
    expect((await post(`/account/passkeys/${id}/remove`, {}, { visitor: fresh })).status).toBe(303);
    expect(await passkeyCount()).toBe(0);
    expect(location(await verify('dot@anytown.example'))).toBe(NEXT);
  });

  it('a passkey that is not stored is none, and the offer shows the problem', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    for (const [form, status, message] of [
      [{ credential: 'x' }, 400, 'The passkey was not added'],
      [{ csrf: 'wrong' }, 403, 'your session changed'],
    ] as const) {
      const response = await post('/account/passkeys', { ...form, next: NEXT }, { visitor });
      expect(response.status).toBe(status);
      const html = await response.text();
      expect(html).toContain('<h1>Add a passkey?</h1>');
      expect(html).toContain(message);
      expect(html).toContain(`name="next" value="${NEXT}"`);
    }
    expect(await answeredAt('dot')).toBeNull();
  });

  it('a passkey for a session that ended meanwhile is none', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const credential = await answer(visitor);
    const add = D1PasskeyRepository.prototype.add;
    vi.spyOn(D1PasskeyRepository.prototype, 'add').mockImplementation(async function (
      this: D1PasskeyRepository,
      ...args
    ) {
      await env.DB.prepare('DELETE FROM sessions').run();
      return add.apply(this, args);
    });
    const response = await post('/account/passkeys', { credential, next: NEXT }, { visitor });
    expect(response.status).toBe(401);
    expect(await response.text()).toContain('<a href="/login?next=%2Fedit%2Felm-park">');
    expect(await passkeyCount()).toBe(0);
    expect(await answeredAt('dot')).toBeNull();
  });

  it('a passkey from someone who is signed out is none, and the way on is kept', async () => {
    for (const [next, to] of [
      [NEXT, '/login?next=%2Fedit%2Felm-park'],
      ['//evil.example', '/login?next=%2F'],
    ] as const) {
      const response = await post('/account/passkeys', { credential: '{}', next });
      expect(response.status).toBe(401);
      const html = await response.text();
      expect(html).toContain('The passkey was not added');
      expect(html).toContain(`<a href="${to}">`);
    }
  });

  it.each(['no comes first', 'the passkey comes first'])(
    'in two tabs, the passkey is stored and the first answer counts: %s',
    async (order) => {
      const visitor = await signedIn('trusted', { id: 'dot' });
      const credential = await answer(visitor);
      const requests = [
        () => post(OFFER, { next: NEXT }, { visitor }),
        () => post('/account/passkeys', { credential, next: NEXT }, { visitor }),
      ];
      if (order === 'the passkey comes first') requests.reverse();
      const now = Date.now();
      const times: unknown[] = [];
      vi.useFakeTimers({ toFake: ['Date'], now });
      for (const [i, send] of requests.entries()) {
        vi.setSystemTime(now + i * 1000);
        const response = await send();
        expect(response.status).toBe(303);
        expect(location(response)).toBe(NEXT);
        times.push(await answeredAt('dot'));
      }
      expect(times).toEqual([new Date(now).toISOString(), new Date(now).toISOString()]);
      expect(await passkeyCount()).toBe(1);
    },
  );

  it('an old form goes on if the account of the session has no offer', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    await post(OFFER, { next: NEXT }, { visitor });
    const first = await answeredAt('dot');
    const response = await post(OFFER, { csrf: 'old', next: NEXT }, { visitor });
    expect(response.status).toBe(303);
    expect(location(response)).toBe(NEXT);
    expect(await answeredAt('dot')).toBe(first);
  });

  it('goes on when it cannot be stored, and the log says so', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    vi.spyOn(D1PasskeyRepository.prototype, 'declineOffer').mockRejectedValue(new Error('D1'));
    const response = await post(OFFER, { next: NEXT }, { visitor });
    expect(location(response)).toBe(NEXT);
    expect(log).toHaveBeenCalledOnce();
  });

  it('needs the token of the session and a form from this site', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const wrong = await post(OFFER, { csrf: 'wrong', next: NEXT }, { visitor });
    expect(wrong.status).toBe(403);
    const html = await wrong.text();
    expect(html).toContain('your session changed');
    expect(html).toContain(`name="next" value="${NEXT}"`);
    const cross = await post(OFFER, {}, { visitor, originHeader: 'https://evil.example' });
    expect(cross.status).toBe(403);
    expect(await answeredAt('dot')).toBeNull();
  });
});

/** Another session of an account that exists. */
async function signedInAgain(id: string): Promise<Visitor> {
  const response = await verify(`${id}@anytown.example`);
  const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const html = await (await get('/account', { visitor: { id, csrf: '', cookie } })).text();
  return { id, cookie, csrf: /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? '' };
}

describe('the address of the offer', () => {
  it('leads someone who is signed out to sign in, and then on', async () => {
    for (const response of [await get(OFFER_THEN_NEXT), await post(OFFER, { next: NEXT })]) {
      expect(response.status).toBe(303);
      expect(location(response)).toBe('/login?next=%2Fedit%2Felm-park');
    }
    expect(location(await get(`${OFFER}?next=//evil.example`))).toBe('/login?next=%2F');
  });

  it('leads on where passkeys cannot work, and never off the site', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const elsewhere = { visitor, origin: 'https://other-host.example' };
    expect(location(await get(OFFER_THEN_NEXT, elsewhere))).toBe(NEXT);
    expect(location(await get(`${OFFER}?next=//evil.example`, elsewhere))).toBe('/');
    // No button to add one there either, whatever is wrong with the form.
    for (const form of [{ credential: 'x' }, { csrf: 'wrong' }] as Record<string, string>[]) {
      const response = await post('/account/passkeys', { ...form, next: NEXT }, elsewhere);
      expect(response.status).toBe(303);
      expect(location(response)).toBe(NEXT);
    }
    expect(await answeredAt('dot')).toBeNull();
  });

  it('is never the way on itself, so addresses do not nest', async () => {
    await signedIn('trusted', { id: 'dot' });
    for (const next of [OFFER_THEN_NEXT, '/login?next=/recent', '/logout']) {
      expect(location(await verify('dot@anytown.example', { next })), next).toBe(
        `${OFFER}?next=%2F`,
      );
      const query = `next=${encodeURIComponent(next)}`;
      expect(location(await get(`${OFFER}?${query}`)), next).toBe('/login?next=%2F');
      const expired = await (await get(`/login/verify?token=old&${query}`)).text();
      expect(expired, next).toContain('<a href="/login?next=%2F">');
    }
  });

  it('may add a passkey but not use one, also when it comes back with a problem', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    for (const response of [
      await get(OFFER, { visitor }),
      await post(OFFER, { csrf: 'wrong' }, { visitor }),
      await post('/account/passkeys', { credential: 'x', next: NEXT }, { visitor }),
    ]) {
      expect(await response.text()).toContain('<h1>Add a passkey?</h1>');
      const policy = response.headers.get('permissions-policy');
      expect(policy).toContain('publickey-credentials-create=(self)');
      expect(policy).toContain('publickey-credentials-get=()');
      expect(response.headers.get('content-security-policy')).toContain(
        `script-src ${ORIGIN}/assets/;`,
      );
    }
  });
});
