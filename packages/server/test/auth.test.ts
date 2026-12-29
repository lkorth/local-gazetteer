import { env } from 'cloudflare:workers';
import { testConfig } from '@local-gazetteer/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { MailMessage } from '../src/index.js';
import { D1AccountRepository, DevMailbox, createApp, isLocalHostname } from '../src/index.js';
import { sha256Hex } from '../src/accounts.js';
import { contentSecurityPolicy } from '../src/security-headers.js';
import { ORIGIN } from './helpers.js';
import { get, postForm, signedIn } from './http.js';

const LOCAL = 'http://localhost:8787';
const devBindings = { ...env, LOCAL_DEV: 'true' };
const local = { origin: LOCAL, bindings: devBindings };

/** The sign-in link in the newest development mail. */
async function latestLink(): Promise<string> {
  const [message] = await new DevMailbox(env.CONTENT).list();
  const link = /https?:\/\/\S+/.exec(message?.text ?? '')?.[0];
  if (!link) throw new Error('no sign-in link in the dev mailbox');
  return link;
}

function cookieFrom(response: Response): string {
  return (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

describe('sign-in page', () => {
  it('shows the form with the app security policy and no caching', async () => {
    const response = await get('/login?next=/edit/elm-park');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toBe(contentSecurityPolicy(ORIGIN));
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('same-origin');
    const html = await response.text();
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain('name="next" value="/edit/elm-park"');
  });

  it('never keeps a next path that leaves the site', async () => {
    const html = await (await get('/login?next=//evil.example')).text();
    expect(html).toContain('name="next" value="/"');
  });

  it('shows the account and a sign-out form when signed in', async () => {
    const visitor = await signedIn('trusted', { name: 'Dot' });
    const response = await get('/account', { visitor });
    expect(response.headers.get('content-security-policy')).toContain(
      'script-src https://anytown.example/assets/;',
    );
    const html = await response.text();
    expect(html).toContain('<dd class="editor-links">Dot <a href="/account/name">');
    expect(html).toContain(`name="csrf" value="${visitor.csrf}"`);
  });

  it('sends a signed-out visitor from the account page to sign in, and back', async () => {
    const response = await get('/account');
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/login?next=%2Faccount');
  });

  it('sends a signed-in visitor from the sign-in page onward', async () => {
    const visitor = await signedIn();
    expect((await get('/login', { visitor })).headers.get('location')).toBe('/account');
    const next = await get('/login?next=%2Fedit%2Felm-park', { visitor });
    expect(next.headers.get('location')).toBe('/edit/elm-park');
    const unsafe = await get('/login?next=//evil.example', { visitor });
    expect(unsafe.headers.get('location')).toBe('/');
  });
});

describe('sign-in by email link', () => {
  it('signs up a new account through the development mailbox', async () => {
    const sent = await postForm(
      '/login',
      { email: ' New@Anytown.Example ', next: '/edit/elm-park' },
      local,
    );
    expect(sent.status).toBe(200);
    expect(await sent.text()).toContain('development mailbox');

    const mailbox = await (await get('/login/dev-mailbox', local)).text();
    expect(mailbox).toContain('Sign in to The Anytown Gazetteer');
    expect(mailbox).toContain('new@anytown.example');

    const link = new URL(await latestLink());
    expect(link.origin).toBe(LOCAL);
    expect(link.searchParams.get('next')).toBe('/edit/elm-park');
    const token = link.searchParams.get('token') ?? '';

    const verify = await get(`${link.pathname}${link.search}`, local);
    expect(await verify.text()).toContain('Create your account');

    // A bad display name shows the form again and does not use up the link.
    const bad = await postForm(
      '/login/verify',
      { token, next: '/edit/elm-park', display_name: 'x' },
      local,
    );
    expect(bad.status).toBe(422);
    expect(await bad.text()).toContain('A display name must be 2 to 40 characters');

    const done = await postForm(
      '/login/verify',
      { token, next: '/edit/elm-park', display_name: 'Newbie' },
      local,
    );
    expect(done.status).toBe(303);
    expect(done.headers.get('location')).toBe('/edit/elm-park');
    const setCookie = done.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/^session=[\w-]{43}\.\d+;/);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');

    const user = await env.DB.prepare(
      "SELECT display_name, trust_level FROM users WHERE email = 'new@anytown.example'",
    ).first();
    expect(user).toEqual({ display_name: 'Newbie', trust_level: 'new' });
    const audit = await env.DB.prepare('SELECT action FROM audit_log').all();
    expect(audit.results).toEqual([{ action: 'account.signup' }]);

    const account = await get('/account', {
      ...local,
      visitor: { id: '', csrf: '', cookie: cookieFrom(done) },
    });
    expect(await account.text()).toContain(
      '<dd class="editor-links">Newbie <a href="/account/name">',
    );

    // A link works only once.
    const again = await postForm(
      '/login/verify',
      { token, next: '/', display_name: 'Newbie' },
      local,
    );
    expect(again.status).toBe(400);
    expect((await get(`${link.pathname}${link.search}`, local)).status).toBe(400);
  });

  it('signs in an existing account without asking for a name', async () => {
    await signedIn('trusted', { id: 'dot' });
    await postForm('/login', { email: 'dot@anytown.example', next: '/' }, local);
    const link = new URL(await latestLink());
    const verify = await (await get(`${link.pathname}${link.search}`, local)).text();
    expect(verify).toContain('<h1>Sign in</h1>');
    expect(verify).not.toContain('display_name');
    const done = await postForm(
      '/login/verify',
      { token: link.searchParams.get('token') ?? '', next: '/' },
      local,
    );
    expect(done.status).toBe(303);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first('n')).toBe(2);
  });

  it('uses a secure host-only cookie over HTTPS', async () => {
    const handler = createApp(testConfig, { mailer: () => ({ send: async () => {} }) });
    await signedIn('trusted', { id: 'dot' });
    const token = 'known-token';
    await new D1AccountRepository(env.DB).createSignInToken({
      tokenHash: await sha256Hex(token),
      email: 'dot@anytown.example',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      staleBefore: '2000-01-01T00:00:00.000Z',
    });
    const done = await postForm('/login/verify', { token, next: '/' }, { handler });
    expect(done.headers.get('set-cookie')).toMatch(
      /^__Host-session=[\w-]{43}\.\d+; Max-Age=\d+; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    );
  });

  it('refuses expired and unknown links', async () => {
    await new D1AccountRepository(env.DB).createSignInToken({
      tokenHash: await sha256Hex('old'),
      email: 'dot@anytown.example',
      createdAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-01-01T00:15:00.000Z',
      staleBefore: '2000-01-01T00:00:00.000Z',
    });
    for (const token of ['old', 'unknown', '']) {
      expect((await get(`/login/verify?token=${token}`)).status).toBe(400);
      const response = await postForm('/login/verify', { token, display_name: 'Someone' });
      expect(response.status).toBe(400);
      expect(await response.text()).toContain('This sign-in link doesn’t work');
    }
  });

  it('leads from a link that does not work to a new one, and then on inside the site', async () => {
    for (const [next, to] of [
      ['/edit/elm-park', '/login?next=%2Fedit%2Felm-park'],
      ['//evil.example', '/login?next=%2F'],
    ] as const)
      for (const response of [
        await get(`/login/verify?token=old&next=${encodeURIComponent(next)}`),
        await postForm('/login/verify', { token: 'old', next }),
      ])
        expect(await response.text()).toContain(`<a href="${to}">sign-in page</a>`);
  });

  it('refuses an address that cannot receive mail', async () => {
    const response = await postForm('/login', { email: 'not an address' }, local);
    expect(response.status).toBe(400);
    const html = await response.text();
    expect(html).toContain('Enter a full email address, such as name@example.com.');
    expect(html).toMatch(/<input id="f-email"[^>]* aria-invalid="true"/);
  });

  it('refuses a form posted from another site', async () => {
    const response = await postForm(
      '/login',
      { email: 'dot@anytown.example' },
      { ...local, originHeader: 'https://evil.example' },
    );
    expect(response.status).toBe(403);
    const nullOrigin = await postForm(
      '/login',
      { email: 'dot@anytown.example' },
      { ...local, originHeader: 'null' },
    );
    expect(nullOrigin.status).toBe(403);
    const noOrigin = await postForm(
      '/login',
      { email: 'dot@anytown.example' },
      { ...local, originHeader: null },
    );
    expect(noOrigin.status).toBe(403);
  });

  it.each([[undefined], ['null']])(
    'accepts a same-origin form whose browser sent Origin %s',
    async (origin) => {
      const headers = new Headers({
        'content-type': 'application/x-www-form-urlencoded',
        'sec-fetch-site': 'same-origin',
      });
      if (origin) headers.set('origin', origin);
      const request = new Request(`${LOCAL}/login`, {
        method: 'POST',
        headers,
        body: 'email=dot%40anytown.example',
      });
      const { call } = await import('./http.js');
      expect((await call(request, devBindings)).status).toBe(200);
    },
  );
});

describe('mail outside development', () => {
  it('turns sign-in off when the instance has no mailer', async () => {
    const response = await postForm('/login', { email: 'dot@anytown.example' });
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('can’t send email yet');
  });

  it('sends through the instance mailer, with links to the configured origin', async () => {
    const sent: MailMessage[] = [];
    const handler = createApp(testConfig, {
      mailer: () => ({ send: async (m) => void sent.push(m) }),
    });
    const response = await postForm(
      '/login',
      { email: 'dot@anytown.example' },
      { handler, origin: 'https://other-host.example' },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain('development mailbox');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe('dot@anytown.example');
    expect(sent[0]?.text).toContain(`${ORIGIN}/login/verify?token=`);
  });

  it('explains a failed send', async () => {
    const handler = createApp(testConfig, {
      mailer: () => ({
        send: async () => {
          throw new Error('provider down');
        },
      }),
    });
    const response = await postForm('/login', { email: 'dot@anytown.example' }, { handler });
    expect(response.status).toBe(502);
  });

  it('hides the development mailbox unless the server is local and in development', async () => {
    expect((await get('/login/dev-mailbox', { origin: LOCAL })).status).toBe(404);
    expect((await get('/login/dev-mailbox', { bindings: devBindings })).status).toBe(404);
    expect((await get('/login/dev-mailbox', local)).status).toBe(200);
  });
});

describe('sessions', () => {
  it('signs out, deletes the session and clears the cookie', async () => {
    const visitor = await signedIn();
    const response = await postForm('/logout', {}, { visitor });
    expect(response.status).toBe(303);
    expect(response.headers.get('set-cookie')).toMatch(/^__Host-session=; Max-Age=0/);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions').first('n')).toBe(0);
  });

  it('keeps the session when the sign-out form has the wrong token', async () => {
    const visitor = await signedIn();
    await postForm('/logout', { csrf: 'wrong' }, { visitor });
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions').first('n')).toBe(1);
    expect((await postForm('/logout', {})).status).toBe(303);
  });

  it('treats an expired session as signed out', async () => {
    const visitor = await signedIn();
    await env.DB.prepare("UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z'").run();
    const response = await get('/edit/elm-park', { visitor });
    expect(response.status).toBe(303);
  });

  it('clears expired sessions of the account at the next sign-in', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    await env.DB.prepare("UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z'").run();
    await new D1AccountRepository(env.DB).createSession({
      idHash: 'new',
      accountId: visitor.id,
      csrfToken: 'c',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 1000).toISOString(),
    });
    expect(await env.DB.prepare('SELECT id_hash FROM sessions').all()).toMatchObject({
      results: [{ id_hash: 'new' }],
    });
  });

  it('replaces the old session only together with the new one', async () => {
    const old = await signedIn('trusted', { id: 'dot' });
    const suspended = await signedIn('trusted', { id: 'ron' });
    await env.DB.prepare("UPDATE users SET status = 'suspended' WHERE id = 'ron'").run();
    const ids = async () => {
      const { results } = await env.DB.prepare('SELECT id_hash FROM sessions').all();
      return results.map((row) => row.id_hash);
    };
    const [oldId] = await ids();
    const replace = (accountId: string) =>
      new D1AccountRepository(env.DB).createSession({
        idHash: 'new',
        accountId,
        csrfToken: 'c',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        replacesIdHash: String(oldId),
      });
    expect(await replace(suspended.id)).toBe(false);
    expect(await ids()).toEqual([oldId]);
    expect(await replace(old.id)).toBe(true);
    expect(await ids()).toEqual(['new']);
  });
});

describe('isLocalHostname', () => {
  it.each([
    'localhost',
    'app.localhost',
    'mybox.local',
    '127.0.0.1',
    '10.1.2.3',
    '192.168.1.20',
    '172.16.0.1',
    '172.31.255.255',
    '[::1]',
  ])('treats %s as local', (host) => expect(isLocalHostname(host)).toBe(true));

  it.each([
    'anytown.example',
    '8.8.8.8',
    '172.32.0.1',
    '192.169.0.1',
    '1.2.3',
    '300.1.1.1',
    'localhost.evil.example',
    '127...',
    '10.0.0.',
    '127.0.0.1e0',
    '0x7f.0.0.1',
    '127.00.0.1',
  ])('treats %s as public', (host) => expect(isLocalHostname(host)).toBe(false));
});

describe('the routes that read the session', () => {
  it('let no cache keep any of their answers, redirects too', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    for (const [path, status, sender] of [
      ['/login', 303, visitor],
      ['/login', 200, null],
      ['/login/no-such-page', 404, null],
      ['/account', 303, null],
      ['/account/passkeys/x', 303, null],
      ['/account/name', 303, null],
      ['/account/edits', 303, null],
      ['/account/no-such-page', 404, visitor],
      ['/edit/elm-park', 303, null],
      ['/admin', 303, null],
      ['/admin/review', 303, null],
      ['/api/pages/no-such-page', 404, null],
    ] as const) {
      const response = await get(path, { visitor: sender });
      expect(response.status, path).toBe(status);
      expect(response.headers.get('cache-control'), path).toBe('no-store');
    }
    const signOut = await postForm('/logout', {}, { visitor });
    expect(signOut.status).toBe(303);
    expect(signOut.headers.get('cache-control')).toBe('no-store');
  });

  it('load it once, and refuse a post from another site', async () => {
    const visitor = await signedIn('trusted', { id: 'dot' });
    const findSession = vi.spyOn(D1AccountRepository.prototype, 'findSession');
    for (const path of ['/login', '/login/verify', '/logout', '/account', '/account/passkeys/x']) {
      findSession.mockClear();
      await get(path, { visitor });
      expect(findSession, path).toHaveBeenCalledOnce();
      findSession.mockClear();
      const response = await postForm(path, {}, { visitor, originHeader: 'https://evil.example' });
      expect(response.status, path).toBe(403);
      expect(findSession, path).not.toHaveBeenCalled();
    }
    // The page knows the session: it sends a signed-in visitor onward.
    expect((await get('/login', { visitor })).headers.get('location')).toBe('/account');
    findSession.mockRestore();
  });
});
