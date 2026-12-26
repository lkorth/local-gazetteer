import { env } from 'cloudflare:workers';
import { SESSION_IDLE_MS, SESSION_MAX_MS, SESSION_RENEWAL_MS } from '@local-gazetteer/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../src/accounts.js';
import { sha256Hex } from '../src/accounts.js';
import { D1AccountRepository } from '../src/index.js';
import { Authenticator } from './authenticator.js';
import { ORIGIN } from './helpers.js';
import type { RequestOptions, Visitor } from './http.js';
import { get, postForm, signedIn } from './http.js';

// How long a session lasts (decision 0021).

const NOW = new Date('2026-06-01T12:20:00.000Z');
const DAY = SESSION_RENEWAL_MS;
const HOUR = DAY / 24;
const at = (ms: number) => vi.setSystemTime(NOW.getTime() + ms);
const iso = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
/** The time at the end of a cookie's value. */
const stamp = (ms: number) => String(Math.floor((NOW.getTime() + ms) / 1000));

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** A browser that keeps the session cookie until it ends, as a real one does. */
class Browser {
  private value = '';
  private endsAt = 0;
  constructor(
    private readonly visitor: Visitor,
    private readonly options: RequestOptions = {},
  ) {}

  /** Signs in as a real browser does, so its cookie says when it ends. */
  static async signIn(id = 'dot', options: RequestOptions = {}): Promise<Browser> {
    const visitor = await signedIn('trusted', { id, origin: options.origin });
    const browser = new Browser(visitor, options);
    // The answer to the first request adds the end to the cookie of the test helper.
    browser.value = visitor.cookie.split('=')[1] ?? '';
    browser.endsAt = Date.now() + SESSION_IDLE_MS;
    await browser.open();
    return browser;
  }

  get cookie(): string {
    const name = this.visitor.cookie.split('=')[0];
    return Date.now() < this.endsAt ? `${name}=${this.value}` : '';
  }

  get end(): string {
    return new Date(this.endsAt).toISOString();
  }

  get asVisitor(): Visitor {
    return { ...this.visitor, cookie: this.cookie };
  }

  async open(path = '/account'): Promise<Response> {
    const response = await get(path, { ...this.options, visitor: this.asVisitor });
    this.receive(response);
    return response;
  }

  receive(response: Response): void {
    for (const cookie of response.headers.getSetCookie()) {
      const [, value, age] = /session=([^;]*); Max-Age=(\d+)/.exec(cookie) ?? [];
      if (value === undefined) continue;
      this.value = value;
      this.endsAt = Date.now() + Number(age) * 1000;
    }
  }
}

const ends = async () =>
  (await env.DB.prepare('SELECT expires_at FROM sessions ORDER BY expires_at').all()).results.map(
    (row) => row.expires_at,
  );

/** Counts the writes to `sessions` that change a row. */
async function countUpdates(): Promise<() => Promise<number | null>> {
  await env.DB.exec('CREATE TABLE test_updates (n INTEGER)');
  await env.DB.exec(
    'CREATE TRIGGER test_count AFTER UPDATE ON sessions BEGIN INSERT INTO test_updates VALUES (1); END',
  );
  return () => env.DB.prepare('SELECT COUNT(*) AS n FROM test_updates').first<number>('n');
}

/** Runs `change` right before the renewal, after the request has read the session. */
function beforeRenewal(change: () => Promise<unknown>) {
  const original = D1AccountRepository.prototype.renewSession;
  return vi.spyOn(D1AccountRepository.prototype, 'renewSession').mockImplementation(async function (
    this: D1AccountRepository,
    ...args
  ) {
    await change();
    return original.apply(this, args);
  });
}

describe('a session in use', () => {
  it('gets a new end once a day, in the database and in the browser', async () => {
    const browser = await Browser.signIn();
    const updates = await countUpdates();
    at(DAY - 1000);
    expect((await browser.open()).headers.get('set-cookie')).toBeNull();
    expect(await ends()).toEqual([iso(30 * DAY)]);

    at(DAY);
    const renewed = await browser.open();
    expect(renewed.status).toBe(200);
    expect(renewed.headers.get('set-cookie')).toMatch(
      new RegExp(
        `^__Host-session=[\\w-]{43}\\.${stamp(31 * DAY)}; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax$`,
      ),
    );
    expect(await ends()).toEqual([iso(31 * DAY)]);

    at(DAY + HOUR);
    expect((await browser.open('/edit/elm-park')).headers.get('set-cookie')).toBeNull();
    expect(await updates()).toBe(1);
    expect(logged).not.toHaveBeenCalled();
  });

  it('lasts for months with a visit now and then, and ends 30 days after the last one', async () => {
    const browser = await Browser.signIn();
    for (const day of [20, 45, 74]) {
      at(day * DAY);
      expect((await browser.open()).status).toBe(200);
    }
    const { cookie } = browser;
    at(104 * DAY);
    expect(browser.cookie).toBe('');
    // Also for a browser that keeps the cookie for too long.
    const late = await get('/account', { visitor: { ...browser.asVisitor, cookie } });
    expect(late.status).toBe(303);
    expect(late.headers.get('set-cookie')).toBeNull();
    expect(await ends()).toEqual([iso(104 * DAY)]);
  });

  it('ends one year after the sign-in, whatever its use', async () => {
    const browser = await Browser.signIn();
    for (let day = 25; day < 365; day += 25) {
      at(day * DAY);
      expect((await browser.open()).status).toBe(200);
    }
    // The last renewal gets the shorter time.
    expect(await ends()).toEqual([iso(SESSION_MAX_MS)]);
    expect(browser.end).toBe(iso(SESSION_MAX_MS));
    const updates = await countUpdates();
    at(SESSION_MAX_MS - 1000);
    expect((await browser.open()).headers.get('set-cookie')).toBeNull();
    expect(await updates()).toBe(0);

    const { cookie } = browser;
    at(SESSION_MAX_MS);
    expect((await get('/account', { visitor: { ...browser.asVisitor, cookie } })).status).toBe(303);
    expect(await ends()).toEqual([iso(SESSION_MAX_MS)]);
  });

  it('is renewed by a post and by the API too', async () => {
    const browser = await Browser.signIn();
    at(DAY);
    const preview = await postForm(
      '/edit/elm-park',
      { action: 'preview', title: 'Elm Park' },
      { visitor: browser.asVisitor },
    );
    expect(preview.headers.get('set-cookie')).toContain(`.${stamp(31 * DAY)};`);
    at(3 * DAY);
    const api = await browser.open('/api/pages/no-such-page');
    expect(api.status).toBe(404);
    expect(browser.end).toBe(iso(33 * DAY));
  });

  it('keeps the name and the attributes of the cookie on a local server', async () => {
    const options = {
      origin: 'http://localhost:8787',
      bindings: { ...env, LOCAL_DEV: 'true' },
    };
    const browser = await Browser.signIn('dot', options);
    at(DAY);
    expect((await browser.open()).headers.get('set-cookie')).toMatch(
      /^session=[\w-]{43}\.\d+; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax$/,
    );
  });
});

describe('a cookie that does not end with its session', () => {
  it('is put right by the next visit, without a write', async () => {
    const browser = await Browser.signIn();
    at(29 * DAY);
    // The answer never arrives, so the browser's cookie still ends on day 30.
    await get('/account', { visitor: browser.asVisitor });
    expect(await ends()).toEqual([iso(59 * DAY)]);
    expect(browser.end).toBe(iso(30 * DAY));

    const updates = await countUpdates();
    at(29 * DAY + HOUR);
    await browser.open();
    expect(browser.end).toBe(iso(59 * DAY));
    expect(await updates()).toBe(0);
    at(50 * DAY);
    expect((await browser.open()).status).toBe(200);
  });

  it('is put right for a session from before cookies had an end', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    expect(visitor.cookie).not.toContain('.');
    at(10 * DAY);
    const response = await get('/account', { visitor });
    expect(response.status).toBe(200);
    const [token] = visitor.cookie.split(';');
    expect(response.headers.get('set-cookie')).toMatch(`${token}.${stamp(40 * DAY)}; Max-Age=`);
    expect(await ends()).toEqual([iso(40 * DAY)]);
  });

  it.each(['', 'x', '99999999999', `${stamp(30 * DAY)}.1`])(
    'never decides how long the session lasts: %s',
    async (end) => {
      const visitor = await signedIn('trusted', { id: 'dot' });
      const forged = { ...visitor, cookie: `${visitor.cookie}.${end}` };
      const response = await get('/account', { visitor: forged });
      expect(response.status).toBe(200);
      expect(await ends()).toEqual([iso(30 * DAY)]);
      at(30 * DAY);
      expect((await get('/account', { visitor: forged })).status).toBe(303);
    },
  );
});

describe('a session that ends while a request runs', () => {
  const remove = () => env.DB.prepare('DELETE FROM sessions').run();
  const suspend = () =>
    env.DB.prepare("UPDATE users SET status = 'suspended' WHERE id = 'dot'").run();
  const others = () =>
    new D1AccountRepository(env.DB).endOtherSessions(
      { account: { id: 'dot' }, idHash: 'another-browser' } as Session,
      null,
      new Date(),
    );

  it.each([
    ['a sign-out', remove, 1],
    ['a sign-out of every other browser', others, 1],
    ['a suspension', suspend, 1],
    // On the day of the sign-in the row stays as it is, and only the cookie would be sent again.
    ['a sign-out, with an old cookie', remove, 0],
    ['a sign-out of every other browser, with an old cookie', others, 0],
    ['a suspension, with an old cookie', suspend, 0],
  ])('does not come back after %s', async (_, end, days) => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    at(days * DAY);
    const renewal = beforeRenewal(end);
    const response = await get('/account', { visitor });
    expect(renewal).toHaveBeenCalledOnce();
    // The request itself still finishes, and the cookie of a dead session is not sent again.
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await ends()).toEqual([]);
    expect(logged).not.toHaveBeenCalled();
  });

  it('does not come back after it expired', async () => {
    const visitor = (await Browser.signIn()).asVisitor;
    at(30 * DAY - 1000);
    beforeRenewal(async () => {
      await env.DB.prepare('UPDATE sessions SET expires_at = ?')
        .bind(iso(29 * DAY))
        .run();
    });
    const response = await get('/account', { visitor });
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await ends()).toEqual([iso(29 * DAY)]);
  });

  it.each([
    ['a current cookie', true],
    ['an old cookie', false],
  ])('ends at its time while the route runs, with %s', async (_, isCurrent) => {
    const visitor = isCurrent
      ? (await Browser.signIn()).asVisitor
      : await signedIn('trusted', { id: 'dot' });
    at(30 * DAY - 1000);
    const original = D1AccountRepository.prototype.countOtherSessions;
    const route = vi
      .spyOn(D1AccountRepository.prototype, 'countOtherSessions')
      .mockImplementation(function (this: D1AccountRepository, ...args) {
        at(30 * DAY + 1000);
        return original.apply(this, args);
      });
    const response = await get('/account', { visitor });
    expect(route).toHaveBeenCalledOnce();
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await ends()).toEqual([iso(30 * DAY)]);
    expect(logged).not.toHaveBeenCalled();
  });

  it('is not extended by the database after its end, whoever asks', async () => {
    const { cookie } = await signedIn('trusted', { id: 'dot' });
    const accounts = new D1AccountRepository(env.DB);
    const session = await accounts.findSession(
      await sha256Hex(cookie.split('=')[1] ?? ''),
      new Date(),
    );
    if (!session) throw new Error('no session');
    const end = iso(60 * DAY);
    expect(await accounts.renewSession(session, end, new Date(iso(30 * DAY)))).toBeNull();
    expect(await ends()).toEqual([iso(30 * DAY)]);
    expect(await accounts.renewSession(session, end, new Date(iso(30 * DAY - 1)))).toBe(end);
  });

  it('sends the cookie of a new session alone', async () => {
    const browser = await Browser.signIn();
    at(5 * DAY);
    await new D1AccountRepository(env.DB).createSignInToken({
      tokenHash: await sha256Hex('link'),
      email: 'dot@anytown.example',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      staleBefore: '2000-01-01T00:00:00.000Z',
    });
    const old = browser.cookie;
    const response = await postForm(
      '/login/verify',
      { token: 'link', next: '/' },
      { visitor: browser.asVisitor },
    );
    expect(response.status).toBe(303);
    expect(response.headers.getSetCookie()).toHaveLength(1);
    browser.receive(response);
    expect(browser.cookie).not.toContain(old.split('.')[0]);
    expect(await ends()).toEqual([iso(35 * DAY)]);
    // The new cookie says when it ends, so the next answer sends none.
    expect((await browser.open()).headers.get('set-cookie')).toBeNull();
  });

  it('sends only the deletion of the cookie at a sign-out', async () => {
    const browser = await Browser.signIn();
    at(5 * DAY);
    const kept = await postForm('/logout', { csrf: 'wrong' }, { visitor: browser.asVisitor });
    expect(kept.headers.getSetCookie()).toEqual([expect.stringContaining('Max-Age=2592000')]);
    browser.receive(kept);
    at(10 * DAY);
    const response = await postForm('/logout', {}, { visitor: browser.asVisitor });
    expect(response.headers.getSetCookie()).toEqual([
      expect.stringMatching(/^__Host-session=; Max-Age=0;/),
    ]);
    expect(await ends()).toEqual([]);
  });

  it('keeps the other cookies of an answer', async () => {
    const browser = await Browser.signIn();
    at(DAY);
    const response = await postForm('/login/passkey/options', {}, { visitor: browser.asVisitor });
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([
      expect.stringMatching(/^__Host-passkey=.*; Max-Age=300;/),
      expect.stringMatching(/^__Host-session=.*; Max-Age=2592000;/),
    ]);
  });
});

describe('several requests at the same moment', () => {
  it('renew the session with one write, and all send the same cookie', async () => {
    const browser = await Browser.signIn();
    const updates = await countUpdates();
    at(2 * DAY);
    const { asVisitor: visitor } = browser;
    // All of them read the session before the first renewal.
    let waiting = 0;
    let release = () => {};
    const all = new Promise<void>((resolve) => (release = resolve));
    beforeRenewal(async () => {
      vi.setSystemTime(Date.now() + 1);
      if (++waiting === 5) release();
      await all;
    });
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => get('/account', { visitor })),
    );
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200]);
    const values = answers.map((a) => (a.headers.get('set-cookie') ?? '').split(';')[0]);
    expect(new Set(values).size).toBe(1);
    expect(values[0]).toContain('__Host-session=');
    expect(await updates()).toBe(1);
    expect(logged).not.toHaveBeenCalled();
  });
});

describe('passkeys and a session that is due for a renewal', () => {
  /** Adds a passkey, with the cookies that the browser has at each request. */
  async function addPasskey(browser: Browser, authenticator: Authenticator) {
    const asked = await postForm('/account/passkeys/options', {}, { visitor: browser.asVisitor });
    expect(asked.status).toBe(200);
    browser.receive(asked);
    const credential = await authenticator.add(await asked.json());
    const added = await postForm(
      '/account/passkeys',
      { credential, name: 'Phone' },
      { visitor: browser.asVisitor },
    );
    browser.receive(added);
    return { asked, added };
  }

  it('add a passkey, although the cookie changes between the two requests', async () => {
    const browser = await Browser.signIn();
    const before = browser.cookie;
    at(DAY);
    const { asked, added } = await addPasskey(browser, await Authenticator.create());
    expect(asked.headers.get('set-cookie')).toContain(`.${stamp(31 * DAY)};`);
    expect(browser.cookie).not.toBe(before);
    expect(added.status).toBe(303);
    expect(added.headers.get('location')).toMatch(/^\/account#passkey-/);
    expect(await env.DB.prepare('SELECT user_id, name FROM credentials').all()).toMatchObject({
      results: [{ user_id: 'dot', name: 'Phone' }],
    });
  });

  it('sign in with a passkey, which sends only the cookie of the new session', async () => {
    const browser = await Browser.signIn();
    const authenticator = await Authenticator.create();
    expect((await addPasskey(browser, authenticator)).added.status).toBe(303);
    const ids = async () =>
      (await env.DB.prepare('SELECT id_hash FROM sessions').all()).results.map((r) => r.id_hash);
    const [old] = await ids();
    const oldCookie = browser.cookie;
    at(DAY);
    const asked = await postForm('/login/passkey/options', {});
    const challengeCookie = (asked.headers.get('set-cookie') ?? '').split(';')[0];
    const credential = await authenticator.signIn(await asked.json());
    // The session is still due, because the request above came without its cookie.
    expect(await ends()).toEqual([iso(30 * DAY)]);
    const response = await postForm(
      '/login/passkey',
      { credential, next: '/' },
      { visitor: { ...browser.asVisitor, cookie: `${oldCookie}; ${challengeCookie}` } },
    );
    expect(response.status).toBe(303);
    const cookies = response.headers
      .getSetCookie()
      .filter((cookie) => cookie.startsWith('__Host-session='));
    expect(cookies).toHaveLength(1);
    browser.receive(response);
    expect(browser.cookie.split('.')[0]).not.toBe(oldCookie.split('.')[0]);
    const token = browser.cookie.split('=')[1]?.split('.')[0] ?? '';
    expect(await ids()).toEqual([await sha256Hex(token)]);
    expect(await ids()).not.toContain(old);
    expect(await ends()).toEqual([iso(31 * DAY)]);
    expect((await browser.open()).status).toBe(200);
  });
});

describe('a renewal that fails', () => {
  it('leaves the answer as it is, and the next visit tries again', async () => {
    const browser = await Browser.signIn();
    at(DAY);
    const renewal = vi
      .spyOn(D1AccountRepository.prototype, 'renewSession')
      .mockRejectedValue(new Error('D1 is down'));
    const response = await browser.open();
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Your account');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(logged).toHaveBeenCalledWith('renewing a session failed', expect.any(Error));
    renewal.mockRestore();
    await browser.open();
    expect(browser.end).toBe(iso(31 * DAY));
  });

  it('does not start after a request that failed', async () => {
    const browser = await Browser.signIn();
    at(DAY);
    vi.spyOn(D1AccountRepository.prototype, 'countOtherSessions').mockRejectedValue(
      new Error('D1 is down'),
    );
    const response = await browser.open();
    expect(response.status).toBe(500);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await ends()).toEqual([iso(30 * DAY)]);
  });
});

describe('an answer with the session cookie', () => {
  it('is never one that a cache can keep', async () => {
    const browser = await Browser.signIn();
    let days = 0;
    for (const path of [
      '/login',
      '/login/no-such-page',
      '/logout',
      '/account',
      '/account/passkeys/x',
      '/edit/elm-park',
      '/edit/elm-park/history',
      '/admin/review',
      '/admin/accounts',
      '/admin/no-such-page',
      '/api/pages/elm-park',
    ]) {
      at((days += 1) * DAY);
      const response = await browser.open(path);
      expect(response.headers.get('set-cookie'), path).toContain('__Host-session=');
      expect(response.headers.get('cache-control'), path).toBe('no-store');
    }
  });

  it('never comes from a page that everyone shares', async () => {
    const browser = await Browser.signIn();
    at(DAY);
    for (const path of [
      '/',
      '/recent',
      '/search?q=park',
      '/search/entries',
      '/no-such-page',
      '/api/health',
    ])
      expect((await browser.open(path)).headers.get('set-cookie'), path).toBeNull();
    expect(await ends()).toEqual([iso(30 * DAY)]);
    expect(await caches.default.match(`${ORIGIN}/account`)).toBeUndefined();
  });
});
