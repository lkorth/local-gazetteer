import { env } from 'cloudflare:workers';
import type { GazetteerConfig, GeoGateConfig } from '@local-gazetteer/core';
import { testConfig } from '@local-gazetteer/core/testing';
import { describe, expect, it, vi } from 'vitest';
import {
  D1AccountRepository,
  askQuestion,
  createApp,
  createWorker,
  submitRevision,
} from '../src/index.js';
import { sha256Hex } from '../src/accounts.js';
import { ORIGIN, admin, makeDeps, revision, source } from './helpers.js';
import type { Visitor } from './http.js';
import { call, signedIn } from './http.js';
import { uploaded } from './photo-helpers.js';

// The limits by location (decision 0028), with the location that Cloudflare would report.

const site = (geoGate: GeoGateConfig) => createWorker({ ...testConfig, geoGate });
const READ = site({ read: { countries: ['US'] } });
const EDIT = site({ edit: { regions: ['US-XX'], label: 'Anytown and nearby' } });
const INSIDE = 'US-XX';
const OUTSIDE = 'CA-ON';

interface Options {
  /** "US-XX", "US" with no region, "US-" with an empty one, "" for no country, or null for no `request.cf`. */
  from?: string | null;
  visitor?: Visitor | null;
  method?: string;
  form?: Record<string, string>;
  body?: BodyInit;
  headers?: Record<string, string>;
  bindings?: typeof env;
  origin?: string;
}

/** A request of a browser from somewhere. */
function visit(handler: ReturnType<typeof site>, path: string, options: Options = {}) {
  const { from = OUTSIDE, visitor, form, body, origin = ORIGIN } = options;
  const { method = form || body ? 'POST' : 'GET' } = options;
  const headers = new Headers({ accept: 'text/html,*/*' });
  if (visitor) headers.set('cookie', visitor.cookie);
  if (method !== 'GET' && method !== 'HEAD') headers.set('origin', origin);
  for (const [name, value] of Object.entries(options.headers ?? {})) headers.set(name, value);
  const [country, regionCode] = (from ?? '').split('-');
  const cf =
    from === null
      ? undefined
      : { ...(country && { country }), ...(regionCode !== undefined && { regionCode }) };
  const sent = form
    ? new URLSearchParams({ ...(visitor ? { csrf: visitor.csrf } : {}), ...form })
    : body;
  const request = new Request(`${origin}${path}`, {
    method,
    headers,
    redirect: 'manual',
    ...(sent === undefined ? {} : { body: sent }),
    ...(cf ? { cf } : {}),
  } as RequestInit);
  return call(request, options.bindings, handler);
}

/** Bindings that write down each time a route touches the database or the bucket. */
function watched() {
  const touched: string[] = [];
  const watch = <T extends object>(name: string, target: T) =>
    new Proxy(target, {
      get(object, key) {
        const value = Reflect.get(object, key) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          touched.push(`${name}.${String(key)}`);
          return (value as (...a: unknown[]) => unknown).apply(object, args);
        };
      },
    });
  const bindings = { ...env, DB: watch('DB', env.DB), CONTENT: watch('CONTENT', env.CONTENT) };
  return { bindings: bindings as typeof env, touched };
}

async function publish(slug: string, body = 'A quiet park.', config = testConfig) {
  const deps = makeDeps({ config, newId: () => crypto.randomUUID() });
  const result = await submitRevision(
    deps,
    revision(slug, source({ title: `Page ${slug}`, type: 'topic' }, body)),
  );
  if (!result.ok) throw new Error(result.errors.join(', '));
}

/** A new question about a page that is there. */
async function askedAbout(slug: string, config = testConfig): Promise<string> {
  const deps = makeDeps({ config, newId: () => crypto.randomUUID() });
  const details = { text: 'Who planted it?', type: 'missing', section: null } as const;
  const asked = await askQuestion(deps, slug, details, admin);
  if (asked.status !== 'stored') throw new Error(asked.status);
  return asked.id;
}

/** Every route of the app, with something in the place of each parameter. */
function routesOf(method: string, slug = 'elm-park'): string[] {
  const app = createApp({
    ...testConfig,
    map: { ...testConfig.map, basemap: { file: 'streets.pmtiles' } },
  });
  const values: Record<string, string> = {
    slug,
    entry: 'areas/old-town',
    kind: 'area',
  };
  const paths = app.routes
    .filter((route) => route.method === method)
    .map(({ path }) =>
      path
        .replace(/:file\{\[0-9a-f\][^}]*\}/, `${'a'.repeat(32)}-400.webp`)
        .replace(/:file\{[^}]*\}/, '400.webp')
        .replace(/:(\w+)(?:\{.*?\}(?=\/|$))?/g, (_, name: string) => values[name] ?? 'x1'),
    );
  // After the parameters, because the pattern of a slug has a star too.
  return [...new Set(paths)].filter((path) => !path.includes('*'));
}

it('knows the routes with a slug', () => {
  expect(routesOf('GET')).toEqual(
    expect.arrayContaining(['/edit/elm-park', '/edit/elm-park/history', '/api/pages/elm-park']),
  );
  expect(routesOf('POST')).toEqual(
    expect.arrayContaining(['/edit/elm-park', '/api/pages/elm-park/revisions']),
  );
});

describe('without a limit', () => {
  it.each([undefined, {}, { edit: { regions: ['US-XX'] } }])(
    'with %o, anyone reads, and nothing says that there are limits',
    async (geoGate) => {
      await publish('elm-park');
      const handler = createWorker({ ...testConfig, ...(geoGate && { geoGate }) });
      const response = await visit(handler, '/elm-park', { from: 'T1' });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
      expect(response.headers.has('x-robots-tag')).toBe(false);
      expect((await visit(handler, '/robots.txt')).status).toBe(404);
    },
  );
});

describe('the limit on reading', () => {
  /** What answers from anywhere. A route that shows content must never be here. */
  const OPEN = ['/api/health', '/login', '/login/verify', '/login/dev-mailbox'];
  const OTHERS = [
    '/',
    '/elm-park',
    '/areas',
    '/areas/old-town',
    '/areas/old-town/',
    '/types/park',
    '/tags',
    '/events',
    '/recent',
    '/offline',
    '/map/places.geojson',
    '/map/streets.pmtiles',
    `/media/${'a'.repeat(32)}`,
    '/no-such-page',
    '/api/no-such-thing',
    '/login-help',
    '/login/',
    '/login/no-such-page',
    '//login/x',
  ];
  const paths = [...new Set([...routesOf('GET'), ...OTHERS])];

  it('covers every route except the few that need no limit, before anything is read', async () => {
    await publish('elm-park');
    const { bindings, touched } = watched();
    const open: string[] = [];
    for (const path of paths) {
      const response = await visit(READ, path, { bindings });
      if (response.status !== 403) {
        open.push(path);
        touched.length = 0;
        continue;
      }
      expect(response.headers.get('cache-control'), path).toBe('no-store');
      expect(response.headers.has('location'), path).toBe(false);
      expect(touched, path).toEqual([]);
    }
    expect(open.sort()).toEqual([...OPEN].sort());
  });

  it('covers every form except signing in and out', async () => {
    const open: string[] = [];
    for (const path of [...routesOf('POST'), '/login/no-such-form', '/login/passkey/x']) {
      const response = await visit(READ, path, { form: { action: 'publish' } });
      if (!(await response.text()).includes('the area around Anytown')) open.push(path);
    }
    expect(open.sort()).toEqual(
      ['/login', '/login/verify', '/login/passkey', '/login/passkey/options', '/logout'].sort(),
    );
  });

  it.each(['HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS'])(
    'gives the same answer to %s for a page that exists and one that does not',
    async (method) => {
      await publish('elm-park');
      const answers: string[] = [];
      for (const path of ['/elm-park', '/no-such-page', '/elm-park/']) {
        const response = await visit(READ, path, { method });
        expect(response.status).toBe(403);
        answers.push(
          (await response.text()).replaceAll(encodeURIComponent(path), '').replaceAll(path, ''),
        );
      }
      expect(new Set(answers).size).toBe(1);
    },
  );

  it('says why, and leads back after a sign-in', async () => {
    const response = await visit(READ, '/elm-park?from=a%20friend');
    const html = await response.text();
    expect(html).toContain('You can’t read this site from here');
    expect(html).toContain('the area around Anytown');
    expect(html).toContain(`/login?next=${encodeURIComponent('/elm-park?from=a%20friend')}`);
  });

  it('answers a script with JSON, not with a page', async () => {
    for (const path of ['/api/pages/elm-park', '/search/suggest?q=elm']) {
      const response = await visit(READ, path, { headers: { accept: '*/*' } });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: 'not_from_here' });
    }
  });

  it.each<[string | null, number]>([
    ['US-XX', 200],
    ['US-ZZ', 200],
    ['US', 200],
    ['CA', 403],
    ['T1', 403],
    ['XX', 200],
    ['', 200],
    [null, 200],
  ])('from "%s": %i', async (from, status) => {
    await publish('elm-park');
    expect((await visit(READ, '/elm-park', { from })).status).toBe(status);
  });

  it('believes no header about the location', async () => {
    const headers = {
      'cf-ipcountry': 'US',
      'x-forwarded-for': '192.0.2.1',
      cookie: 'local-location=US',
    };
    expect((await visit(READ, '/elm-park', { headers })).status).toBe(403);
  });

  it('lets no shared cache keep what someone inside reads, and leaves the browser its copy', async () => {
    await publish('elm-park');
    for (const path of ['/elm-park', '/search?q=quiet', '/map/places.geojson', '/elm-park/']) {
      const control = (await visit(READ, path, { from: INSIDE })).headers.get('cache-control');
      expect(control, path).toMatch(/^private/);
      expect(control, path).not.toMatch(/public|no-store/);
    }
    const edge = await caches.default.match(`${ORIGIN}/elm-park`);
    expect(edge?.headers.get('cache-control')).toContain('public');
    expect((await visit(READ, '/api/health', { from: INSIDE })).headers.get('cache-control')).toBe(
      'no-store',
    );
  });

  it('looks at no cookie of someone inside', async () => {
    await publish('elm-park');
    const { bindings, touched } = watched();
    const visitor = await signedIn('new');
    const response = await visit(READ, '/elm-park', { from: INSIDE, visitor, bindings });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('private');
    expect(touched.filter((name) => name.startsWith('DB.'))).toEqual([]);
  });

  it.each(['new', 'trusted', 'moderator', 'admin'] as const)(
    'lets a signed-in %s account read from anywhere, and nothing keeps the answer',
    async (level) => {
      await publish('elm-park');
      const visitor = await signedIn(level);
      for (const path of [
        '/elm-park',
        '/search?q=quiet',
        '/map/places.geojson',
        '/api/pages/elm-park',
      ]) {
        const response = await visit(READ, path, { visitor });
        expect(response.status, path).toBe(200);
        expect(response.headers.get('cache-control'), path).toBe('no-store');
      }
      expect((await visit(READ, '/no-such-page', { visitor })).status).toBe(404);
      const moved = await visit(READ, '/elm-park/', { visitor });
      expect(moved.status).toBe(301);
      expect(moved.headers.get('cache-control')).toBe('no-store');
    },
  );

  it('refuses a suspended account, an old cookie and a made-up one', async () => {
    const suspended = await signedIn('trusted', { status: 'suspended' });
    const ended = await signedIn('new');
    await env.DB.exec("UPDATE sessions SET expires_at = '2026-01-01T00:00:00.000Z'");
    const madeUp = { ...ended, cookie: '__Host-session=x' };
    for (const visitor of [suspended, ended, madeUp])
      expect((await visit(READ, '/', { visitor })).status).toBe(403);
  });

  it('counts nobody as signed in while the database does not answer', async () => {
    const down = () => {
      throw new Error('D1_ERROR: no answer');
    };
    const bindings = { ...env, DB: { prepare: down, batch: down } as unknown as D1Database };
    const log = vi.spyOn(console, 'error').mockReturnValue();
    const visitor = await signedIn('new');
    expect((await visit(READ, '/', { visitor, bindings })).status).toBe(503);
    expect((await visit(READ, '/', { bindings })).status).toBe(403);
    log.mockRestore();
  });

  it('never keeps a refusal in the place of a page, and never refuses because of a kept page', async () => {
    await publish('kept-park', 'First.');
    const read = async (from: string) => visit(READ, '/kept-park', { from });
    expect((await read(OUTSIDE)).status).toBe(403);
    expect(await caches.default.match(`${ORIGIN}/kept-park`)).toBeUndefined();
    for (let i = 0; i < 2; i++) expect(await (await read(INSIDE)).text()).toContain('First.');
    expect(await caches.default.match(`${ORIGIN}/kept-park`)).toBeDefined();
    const refused = await read(OUTSIDE);
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain('First.');
    expect(await (await read(INSIDE)).text()).toContain('First.');
    // An ETag from an earlier visit is no way in either.
    const etag = (await read(INSIDE)).headers.get('etag')!;
    const headers = { 'if-none-match': etag };
    expect((await visit(READ, '/kept-park', { headers })).status).toBe(403);
    // A traveler's copy says `no-store`, and the one at the edge stays as it was.
    const visitor = await signedIn('new');
    expect((await visit(READ, '/kept-park', { visitor })).headers.get('cache-control')).toBe(
      'no-store',
    );
    expect((await read(INSIDE)).headers.get('cache-control')).toContain('private');
  });

  it('does not stand in the way of a publish, which renders and purges as before', async () => {
    const visitor = await signedIn('trusted');
    const form = { title: 'Far', type: 'topic', body: 'Written on a trip.', action: 'publish' };
    expect((await visit(READ, '/edit/far', { visitor, form })).status).toBe(303);
    expect(await (await visit(READ, '/far', { from: INSIDE })).text()).toContain(
      'Written on a trip.',
    );
    expect(await (await visit(READ, '/recent', { from: INSIDE })).text()).toContain('Far');
  });

  it('gives the editor back to someone whose session ended, without a word about the page', async () => {
    await publish('elm-park', 'A secret pond.');
    const { bindings, touched } = watched();
    const form = {
      csrf: 'old',
      title: 'Elm',
      type: 'topic',
      body: 'My long text',
      action: 'publish',
    };
    const response = await visit(READ, '/edit/elm-park', { form, bindings });
    const html = await response.text();
    expect(response.status).toBe(403);
    expect(html).toContain('My long text');
    expect(html).toContain('Sign in from another tab');
    expect(html).not.toContain('secret pond');
    expect(html).not.toContain('Page elm-park');
    expect(touched).toEqual([]);
    // Another site can't make the page show its own text.
    const foreign = await visit(READ, '/edit/elm-park', {
      form,
      headers: { origin: 'https://x.example' },
    });
    expect(await foreign.text()).not.toContain('My long text');
  });

  it('keeps a question for someone whose session ended, and says nothing about the page', async () => {
    await publish('elm-park', 'A secret pond.');
    const { bindings, touched } = watched();
    const form = { page: 'elm-park', text: 'Who dug it?', type: 'missing', csrf: 'old' };
    const path = '/account/questions/new';
    const response = await visit(READ, path, { form, bindings });
    const html = await response.text();
    expect(response.status).toBe(403);
    expect(html).toContain('name="text" value="Who dug it?"');
    expect(html).not.toContain('Page elm-park');
    expect(touched).toEqual([]);
    // After a sign-in in another tab, the same form comes back with a token that works.
    const visitor = await signedIn('new');
    const headers = { cookie: visitor.cookie };
    const again = await (await visit(READ, path, { form, headers })).text();
    expect(again).toContain('Who dug it?</textarea>');
    expect(again).toContain(`name="csrf" value="${visitor.csrf}"`);
  });

  it('gives an admin the reason back, and never repeats a search for an account', async () => {
    const reason = 'Asked for it in a long email';
    const form = { trust_level: 'trusted', reason, version: '1', csrf: 'old' };
    for (const action of ['role', 'status']) {
      const refused = await visit(READ, `/admin/accounts/u1/${action}`, { form });
      expect(refused.status).toBe(403);
      expect(await refused.text()).toContain(`name="reason" value="${reason}"`);
    }
    const search = await visit(READ, '/admin/accounts', { form: { q: 'rosa@anytown.example' } });
    expect(search.status).toBe(403);
    expect(await search.text()).not.toContain('rosa@anytown.example');
  });

  it('lets anyone sign in and out from anywhere', async () => {
    const visitor = await signedIn('new');
    expect((await visit(READ, '/login?next=%2Felm-park')).status).toBe(200);
    expect((await visit(READ, '/logout', { visitor, form: {} })).status).toBe(303);
    expect((await visit(READ, '/', { visitor })).status).toBe(403);
  });
});

describe('the limit on editing', () => {
  const edit = { title: 'Elm', type: 'topic', body: 'My long text', action: 'publish' };
  const revisions = async () =>
    env.DB.prepare('SELECT COUNT(*) AS n FROM revisions').first<number>('n');

  it('covers every form except the few that change no content', async () => {
    const open: string[] = [];
    for (const path of routesOf('POST')) {
      const visitor = await signedIn('new', { id: `u-${crypto.randomUUID()}` });
      const response = await visit(EDIT, path, { visitor, form: { action: 'publish' } });
      if (response.status !== 403 || !(await response.text()).includes('Anytown and nearby'))
        open.push(path);
    }
    expect(open.sort()).toEqual(
      [
        '/login',
        // Only a link that makes an account is refused. A test below has those.
        '/login/verify',
        '/login/passkey',
        '/login/passkey/options',
        '/logout',
        '/account/passkeys',
        '/account/passkeys/options',
        '/account/passkeys/x1/name',
        '/account/passkeys/x1/remove',
        '/account/passkey-offer',
        '/account/sign-out-others',
        '/report',
        '/account/photos/x1/delete',
        '/account/photos/x1/withdraw',
        '/account/questions/x1/withdraw',
        '/account/answers/x1/withdraw',
      ].sort(),
    );
  });

  it('takes a report from outside, with and without an account', async () => {
    await publish('elm');
    const form = { page: 'elm', reason: 'private', text: 'My garden is in the photo.' };
    expect(await (await visit(EDIT, '/report?page=elm')).text()).toContain('Report this page');
    expect((await visit(EDIT, '/report', { form })).status).toBe(303);
    const visitor = await signedIn('new');
    const again = { ...form, text: 'My garden is still in the photo.' };
    expect((await visit(EDIT, '/report', { visitor, form: again })).status).toBe(303);
    expect(await count('reports')).toBe(2);
    // Who can't read the site can't report either, and keeps the text.
    const refused = await visit(READ, '/report', { form: { ...form, text: 'One more.' } });
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain('One more.');
    expect(await count('reports')).toBe(2);
  });

  it('gives a refused edit back with its text, and stores nothing', async () => {
    const visitor = await signedIn('new');
    const response = await visit(EDIT, '/edit/elm', {
      visitor,
      form: { ...edit, edit_summary: 'Why' },
    });
    const html = await response.text();
    expect(response.status).toBe(403);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(html).toContain('This site takes changes only from Anytown and nearby');
    expect(html).toContain('My long text');
    expect(html).toContain('value="Why"');
    expect(html).toContain(`name="csrf" value="${visitor.csrf}"`);
    expect(await revisions()).toBe(0);
    // The same form works from inside.
    expect((await visit(EDIT, '/edit/elm', { visitor, form: edit, from: INSIDE })).status).toBe(
      200,
    );
    expect(await revisions()).toBe(1);
  });

  it('allows a preview, and nothing that only looks like one', async () => {
    await publish('elm');
    const visitor = await signedIn('new');
    const preview = { ...edit, action: 'preview' };
    const html = await (await visit(EDIT, '/edit/elm', { visitor, form: preview })).text();
    expect(html).toContain('Preview');
    expect(html).toContain('You can write and preview here, but you can’t publish.');
    const id = await env.DB.prepare('SELECT id FROM revisions').first<string>('id');
    const restore = `/edit/elm/revisions/${id}/restore`;
    const response = await visit(EDIT, restore, { visitor, form: { action: 'preview' } });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('Nothing has changed');
    // The route takes the last value of a name, and so does the limit.
    const twice = `csrf=${visitor.csrf}&title=E&type=topic&body=x&action=preview&action=publish`;
    const headers = { 'content-type': 'application/x-www-form-urlencoded' };
    expect((await visit(EDIT, '/edit/elm', { visitor, body: twice, headers })).status).toBe(403);
    expect(await revisions()).toBe(1);
  });

  it('answers the JSON API with JSON', async () => {
    const visitor = await signedIn('new');
    const response = await visit(EDIT, '/api/pages/elm/revisions', {
      visitor,
      body: JSON.stringify({
        source: source({ title: 'Elm', type: 'topic' }),
        baseRevisionId: null,
      }),
      headers: { 'content-type': 'application/json' },
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: 'not_from_here',
      message: expect.stringContaining('Anytown and nearby') as string,
    });
    expect(await revisions()).toBe(0);
  });

  it.each([
    ['trusted', undefined, 303],
    ['trusted', false, 403],
    ['moderator', false, 303],
    ['admin', false, 303],
  ] as const)(
    'a %s editor from outside, with trustedFromAnywhere %s: %i',
    async (level, trusted, status) => {
      const visitor = await signedIn(level);
      const handler = site({
        edit: {
          regions: ['US-XX'],
          ...(trusted === undefined ? {} : { trustedFromAnywhere: trusted }),
        },
      });
      expect((await visit(handler, '/edit/elm', { visitor, form: edit })).status).toBe(status);
      const html = await (await visit(handler, '/edit/oak', { visitor })).text();
      expect(html.includes('takes changes only from')).toBe(status === 403);
    },
  );

  it('says it before someone starts to write, only to those who are outside', async () => {
    await publish('elm');
    const visitor = await signedIn('new');
    const paths = [
      '/edit',
      '/edit/elm',
      '/account/name',
      '/account/photos/new',
      '/account/questions/new?page=elm',
      `/account/answers/new?question=${await askedAbout('elm')}`,
    ];
    for (const path of paths) {
      expect(await (await visit(EDIT, path, { visitor })).text(), path).toContain(
        'Anytown and nearby',
      );
      const inside = await visit(EDIT, path, { visitor, from: INSIDE });
      expect(await inside.text(), path).not.toContain('Anytown and nearby');
    }
    expect(await (await visit(EDIT, '/login')).text()).toContain(
      'New accounts are only for people in',
    );
    expect(await (await visit(EDIT, '/account', { visitor })).text()).not.toContain(
      'Anytown and nearby',
    );
  });

  it('says it on the form of a page called history, and not on the history of a page', async () => {
    await publish('elm');
    const visitor = await signedIn('new');
    const html = async (path: string) => (await visit(EDIT, path, { visitor })).text();
    expect(await html('/edit/history')).toContain('Anytown and nearby');
    expect(await html('/edit/elm/history')).not.toContain('Anytown and nearby');
  });

  it('counts someone as inside if Cloudflare knows only the country', async () => {
    const visitor = await signedIn('new');
    const response = await visit(EDIT, '/edit/elm', { visitor, form: edit, from: 'US-' });
    expect(response.status).toBe(200);
    expect(await revisions()).toBe(1);
  });

  it('gives the name and the words about a photo back', async () => {
    const visitor = await signedIn('new');
    const name = await visit(EDIT, '/account/name', {
      visitor,
      form: { display_name: 'Rosa Lind' },
    });
    expect(name.status).toBe(403);
    expect(await name.text()).toContain('value="Rosa Lind"');
    const form = new FormData();
    form.set('csrf', visitor.csrf);
    form.set('description', 'Two old elms');
    form.set('photo', new File([new Uint8Array(3000)], 'elm.jpg'));
    const encoded = new Response(form);
    const body = await encoded.arrayBuffer();
    const response = await visit(EDIT, '/account/photos/new', {
      visitor,
      body,
      headers: {
        'content-type': encoded.headers.get('content-type')!,
        'content-length': String(body.byteLength),
      },
    });
    const html = await response.text();
    expect(response.status).toBe(403);
    expect(html).toContain('Two old elms');
    expect(html).toContain('Choose the photo again');
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM photos').first('n')).toBe(0);
  });

  it('lets someone delete their own photo from anywhere', async () => {
    const visitor = await signedIn('new');
    const { id, version } = await uploaded(visitor);
    const form = { version: String(version) };
    const response = await visit(EDIT, `/account/photos/${id}/delete`, { visitor, form });
    expect(response.status).toBe(303);
  });

  it('takes a correction of a photo only from inside, and lets people withdraw it from anywhere', async () => {
    const reviewer = await signedIn('moderator');
    const visitor = await signedIn('new');
    const { id } = await uploaded(visitor);
    await visit(EDIT, `/admin/photos/${id}`, {
      visitor: reviewer,
      form: { version: '1', action: 'approve' },
    });
    const path = `/account/photos/${id}/correct`;
    expect(await (await visit(EDIT, path, { visitor })).text()).toContain('Anytown and nearby');
    const form = { version: '2', description: 'Two <old> elms', caption: '', maker: 'own' };
    const refused = await visit(EDIT, path, { visitor, form });
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain('name="description" value="Two &lt;old&gt; elms"');
    expect(await count('photo_corrections')).toBe(0);
    expect((await visit(EDIT, path, { visitor, form, from: INSIDE })).status).toBe(303);
    const correction = await env.DB.prepare('SELECT id FROM photo_corrections').first('id');
    const back = await visit(EDIT, `/account/photos/${id}/withdraw`, {
      visitor,
      form: { correction: String(correction) },
    });
    expect(back.status).toBe(303);
    expect(await count('photo_corrections')).toBe(0);
  });

  const question = { page: 'elm', text: 'Who planted <it>?', type: 'source', section: '' };
  const count = async (table: string) =>
    env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>('n');

  it('gives a question back in its form, stores nothing, and takes it from inside', async () => {
    await publish('elm');
    const visitor = await signedIn('new');
    const path = '/account/questions/new';
    const response = await visit(EDIT, path, { visitor, form: question });
    const html = await response.text();
    expect(response.status).toBe(403);
    expect(html).toContain('Your question isn’t saved, but your text is still here.');
    expect(html).toContain('Who planted &lt;it&gt;?</textarea>');
    expect(html).toMatch(/value="source" required checked/);
    // The reason is there once, and not in a notice too.
    expect(html.match(/This site takes changes only from/g)).toHaveLength(1);
    expect(await count('questions')).toBe(0);
    expect((await visit(EDIT, path, { visitor, form: question, from: INSIDE })).status).toBe(303);
    expect(await count('questions')).toBe(1);

    // Without a page there is no form to show, so the general one keeps the text.
    const lost = { ...question, page: 'no-such-page' };
    const general = await visit(EDIT, path, { visitor, form: lost });
    expect(general.status).toBe(403);
    expect(await general.text()).toContain('name="text" value="Who planted &lt;it&gt;?"');
  });

  it('lets someone withdraw their own question from anywhere', async () => {
    await publish('elm');
    const visitor = await signedIn('new');
    const path = '/account/questions/new';
    const asked = await visit(EDIT, path, { visitor, form: question, from: INSIDE });
    const own = asked.headers.get('location')!;
    const response = await visit(EDIT, `${own}/withdraw`, { visitor, form: {} });
    expect(response.status).toBe(303);
    const status = await env.DB.prepare('SELECT status FROM questions').first('status');
    expect(status).toBe('withdrawn');
  });

  it('gives an answer back in its form, stores nothing, and takes it from inside', async () => {
    await publish('elm');
    const id = await askedAbout('elm');
    const visitor = await signedIn('new');
    const path = '/account/answers/new';
    const form = { question: id, text: 'My uncle\n\nand <his> dog' };
    const response = await visit(EDIT, path, { visitor, form });
    const html = await response.text();
    expect(response.status).toBe(403);
    expect(html).toContain('Your answer isn’t saved, but your text is still here.');
    expect(html).toContain('My uncle\n\nand &lt;his&gt; dog</textarea>');
    expect(html.match(/This site takes changes only from/g)).toHaveLength(1);
    expect(await count('question_answers')).toBe(0);
    const sent = await visit(EDIT, path, { visitor, form, from: INSIDE });
    expect(sent.status).toBe(303);
    expect(await count('question_answers')).toBe(1);

    // They can take it back from anywhere.
    const own = sent.headers.get('location')!;
    expect((await visit(EDIT, `${own}/withdraw`, { visitor, form: {} })).status).toBe(303);
    const status = await env.DB.prepare('SELECT status FROM question_answers').first('status');
    expect(status).toBe('withdrawn');

    // A question that is gone has no form, so the general one keeps the text.
    const lost = await visit(EDIT, path, { visitor, form: { ...form, question: 'x' } });
    expect(lost.status).toBe(403);
    expect(await lost.text()).toContain('and &lt;his&gt; dog');
  });

  it('never repeats a form for an address that takes none', async () => {
    // Nothing checks the origin or the size of a request there.
    const headers = {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://x.example',
    };
    const response = await visit(EDIT, '/elm-park', { body: 'a=Their+words', headers });
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain('Their words');
  });

  it('leaves the words of a route for someone who is signed out', async () => {
    const response = await visit(EDIT, '/edit/elm', { form: edit });
    expect(response.status).toBe(401);
    expect(await response.text()).toContain('My long text');
  });

  it('does not limit reading', async () => {
    await publish('elm');
    expect((await visit(EDIT, '/elm')).headers.get('cache-control')).toContain('public');
    expect((await visit(EDIT, '/edit/elm/history')).status).toBe(200);
  });

  describe('new accounts', () => {
    async function link(email: string): Promise<string> {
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
    const accounts = () =>
      env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE email = 'rosa@anytown.example'").first(
        'n',
      );

    /** The answer to the sign-in form, and the addresses that got an email. */
    async function ask(email: string, from: string) {
      const sent: string[] = [];
      const handler = createWorker(
        { ...testConfig, geoGate: { edit: { regions: ['US-XX'], label: 'Anytown and nearby' } } },
        { mailer: () => ({ send: async ({ to }) => void sent.push(to) }) },
      );
      const response = await visit(handler, '/login', { form: { email, next: '/elm' }, from });
      return { sent, status: response.status, html: await response.text() };
    }

    it('get no link from outside, and the form says why', async () => {
      const { sent, status, html } = await ask('rosa@anytown.example', OUTSIDE);
      expect(sent).toEqual([]);
      expect(status).toBe(403);
      expect(html).toContain('There’s no account with the address rosa@anytown.example');
      expect(html).toContain('New accounts are only for people in Anytown and nearby');
      expect(html).toContain('value="rosa@anytown.example"');
      expect(html).toContain('name="next" value="/elm"');
    });

    it('do not keep someone with an account from getting a link outside', async () => {
      const { id } = await signedIn('new');
      const { sent, html } = await ask(`${id}@anytown.example`, OUTSIDE);
      expect(sent).toEqual([`${id}@anytown.example`]);
      expect(html).toContain('We sent a sign-in link to');
      expect(html).not.toContain('New accounts');
    });

    it('cannot be used to try many addresses', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 40 && !statuses.includes(429); i++)
        statuses.push((await ask(`rosa${i}@anytown.example`, OUTSIDE)).status);
      expect(statuses.at(-1)).toBe(429);
    });

    it('get a link from inside, as without a limit', async () => {
      const { sent, html } = await ask('rosa@anytown.example', INSIDE);
      expect(sent).toEqual(['rosa@anytown.example']);
      expect(html).toContain('We sent a sign-in link to');
      expect(html).not.toContain('New accounts');
    });

    it('are not promised on the form from outside', async () => {
      const promise = 'the link also creates your account';
      expect(await (await visit(EDIT, '/login')).text()).not.toContain(promise);
      expect(await (await visit(EDIT, '/login', { from: INSIDE })).text()).toContain(promise);
      expect(await (await visit(READ, '/login')).text()).toContain(promise);
    });

    it('come only from inside, and a refusal does not use up the link', async () => {
      const token = await link('rosa@anytown.example');
      const before = await visit(EDIT, `/login/verify?token=${token}`);
      expect(await before.text()).toContain(
        'New accounts are only for people in Anytown and nearby',
      );
      const form = { token, display_name: 'Rosa', next: '/elm' };
      const refused = await visit(EDIT, '/login/verify', { form });
      const html = await refused.text();
      expect(refused.status).toBe(403);
      expect(html).toContain('value="Rosa"');
      expect(html).toContain('name="next" value="/elm"');
      expect(refused.headers.has('set-cookie')).toBe(false);
      expect(await accounts()).toBe(0);
      // Leaving out the name is no way around it.
      expect((await visit(EDIT, '/login/verify', { form: { token } })).status).toBe(403);
      expect((await visit(EDIT, '/login/verify', { form, from: INSIDE })).status).toBe(303);
      expect(await accounts()).toBe(1);
    });

    it.each(['trusted', 'admin'] as const)(
      'come only from inside, also from a browser where a %s account is signed in',
      async (level) => {
        const visitor = await signedIn(level);
        const token = await link('rosa@anytown.example');
        const before = await visit(EDIT, `/login/verify?token=${token}`, { visitor });
        expect(await before.text()).toContain('New accounts are only for people in Anytown');
        const form = { token, display_name: 'Rosa' };
        expect((await visit(EDIT, '/login/verify', { visitor, form })).status).toBe(403);
        expect(await accounts()).toBe(0);
        const inside = await visit(EDIT, '/login/verify', { visitor, form, from: INSIDE });
        expect(inside.status).toBe(303);
        expect(await accounts()).toBe(1);
      },
    );

    it('do not get in the way of an account that exists', async () => {
      const { id } = await signedIn('new');
      const token = await link(`${id}@anytown.example`);
      const before = await visit(EDIT, `/login/verify?token=${token}`);
      expect(await before.text()).not.toContain('New accounts');
      expect((await visit(EDIT, '/login/verify', { form: { token } })).status).toBe(303);
    });

    it('are possible from anywhere without a limit on editing', async () => {
      const form = { token: await link('rosa@anytown.example'), display_name: 'Rosa' };
      expect((await visit(READ, '/login/verify', { form })).status).toBe(303);
      expect(await accounts()).toBe(1);
    });

    it('get no other answer for a link that does not work', async () => {
      const form = { token: 'used-up', display_name: 'Rosa' };
      expect((await visit(EDIT, '/login/verify', { form })).status).toBe(400);
    });
  });
});

// The one page with content that answers from outside (decision 0038).
describe('the privacy page', () => {
  const config: GazetteerConfig = {
    ...testConfig,
    site: { ...testConfig.site, privacyPage: { slug: 'privacy' } },
  };
  const withPage = (geoGate: GeoGateConfig) => createWorker({ ...config, geoGate });
  const LIMITED = withPage({ read: { countries: ['US'] } });
  const PATH = '/privacy';
  const TEXT = 'We keep your email address.';
  const write = (body = TEXT) => publish('privacy', body, config);
  const edge = (path: string) => caches.default.match(`${ORIGIN}${path}`);

  it.each([OUTSIDE, 'T1', INSIDE, ''])('opens for someone from "%s"', async (from) => {
    await write();
    const response = await visit(LIMITED, PATH, { from });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(TEXT);
    const head = await visit(LIMITED, PATH, { from, method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });

  it('stays closed without the setting', async () => {
    await write();
    expect((await visit(READ, PATH)).status).toBe(403);
  });

  it('opens no other route, and none that is about this page', async () => {
    await write();
    await publish('elm-park', 'A secret pond.', config);
    const paths = new Set([
      ...routesOf('GET', 'privacy'),
      ...routesOf('GET'),
      '/',
      '/elm-park',
      '/privacy-policy',
      '/privac',
      '/recent',
      '/offline',
      '/types',
      '/tags',
      '/events',
      '/areas',
      '/areas/privacy',
      '/tags/privacy',
      '/types/privacy',
      '/photos/privacy',
      '/privacy.html',
      '/privacy.json',
      '/html/privacy.html',
      '/search?q=email',
      '/search/suggest?q=email',
      '/sitemap.xml',
      '/map/places.geojson',
      '/privacy/history',
      '/edit/privacy/history',
      '/api/pages/privacy',
      '/edit/privacy',
      '/questions?about=privacy',
      `/?page=privacy`,
      '/elm-park?/privacy',
    ]);
    const open: string[] = [];
    for (const path of paths) {
      const response = await visit(LIMITED, path);
      if (response.status !== 403) open.push(path);
      // The refusal names the page, and says nothing that stands on it or on another one.
      else
        expect(await response.text(), path).not.toMatch(/We keep your|secret pond|Page elm-park/);
    }
    expect(open.sort()).toEqual(['/api/health', '/login', '/login/dev-mailbox', '/login/verify']);
  });

  it.each([
    '/privacy/',
    '/privacy//',
    '//privacy',
    '/Privacy',
    '/PRIVACY',
    '/%70rivacy',
    '/privac%79',
    '/privacy%2F',
    '/privacy%2f..%2felm-park',
    '/privacy%00',
    '/privacy%20',
    '/privacy;x',
    '/privacy.',
    '/privacy/x',
    '/privacy/..',
    '/privacy/../elm-park',
    '/privacy/%2e%2e/elm-park',
    '/privacy\\..\\elm-park',
    '/x/../privacy/elm-park',
  ])('refuses the spelling %s, with no redirect', async (path) => {
    await write();
    await publish('elm-park', 'A secret pond.', config);
    const { bindings, touched } = watched();
    const response = await visit(LIMITED, path, { bindings });
    expect(response.status).toBe(403);
    expect(response.headers.has('location')).toBe(false);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(touched).toEqual([]);
    expect(await response.text()).not.toMatch(/We keep your|secret pond/);
  });

  it.each(['/elm-park/../privacy', '/./privacy', '/elm-park/%2e%2e/privacy'])(
    'is what %s leads to, and the page in that address stays closed',
    async (path) => {
      await write();
      await publish('elm-park', 'A secret pond.', config);
      const response = await visit(LIMITED, path);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain(TEXT);
      expect(html).not.toContain('secret pond');
    },
  );

  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])('refuses %s', async (method) => {
    await write();
    const { bindings, touched } = watched();
    const response = await visit(LIMITED, PATH, { method, bindings });
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain(TEXT);
    expect(touched).toEqual([]);
  });

  it('ignores a query and every header that asks for another page', async () => {
    await write();
    await publish('elm-park', 'A secret pond.', config);
    const headers = {
      'x-original-url': '/elm-park',
      'x-rewrite-url': '/elm-park',
      'x-forwarded-path': '/elm-park',
      'x-http-method-override': 'POST',
    };
    for (const path of [`${PATH}?path=/elm-park`, `${PATH}?next=%2Felm-park&q=pond`, `${PATH}?`]) {
      const response = await visit(LIMITED, path, { headers });
      expect(response.status, path).toBe(200);
      const html = await response.text();
      expect(html, path).toContain(TEXT);
      expect(html, path).not.toContain('secret pond');
    }
    // The other way round, a header opens nothing.
    const closed = await visit(LIMITED, '/elm-park', { headers: { 'x-original-url': PATH } });
    expect(closed.status).toBe(403);
  });

  it('gives everyone the same answer, so any cache may keep it', async () => {
    await write();
    const visitor = await signedIn('admin');
    const answers = [];
    for (const options of [{}, { from: INSIDE }, { visitor }, { from: INSIDE, visitor }]) {
      const { bindings, touched } = watched();
      const response = await visit(LIMITED, PATH, { ...options, bindings });
      expect(touched.filter((name) => name.startsWith('DB.'))).toEqual([]);
      expect(response.headers.has('set-cookie')).toBe(false);
      answers.push([response.headers.get('cache-control'), await response.text()]);
    }
    expect(answers[0]?.[0]).toBe('public, max-age=0, must-revalidate');
    for (const answer of answers) expect(answer).toEqual(answers[0]);
  });

  it('puts only itself at the edge, and a refusal never takes its place there', async () => {
    await write();
    await publish('elm-park', 'A secret pond.', config);
    await caches.default.delete(`${ORIGIN}${PATH}`);
    await visit(LIMITED, '/elm-park');
    await visit(LIMITED, `${PATH}/`);
    await visit(LIMITED, PATH, { method: 'POST' });
    expect(await edge(PATH)).toBeUndefined();
    await visit(LIMITED, PATH);
    expect(await (await edge(PATH))?.text()).toContain(TEXT);
    expect(await edge('/elm-park')).toBeUndefined();
    // A page that someone inside brought to the edge stays closed.
    await visit(LIMITED, '/elm-park', { from: INSIDE });
    expect(await edge('/elm-park')).toBeDefined();
    expect((await visit(LIMITED, '/elm-park')).status).toBe(403);
    // An ETag works for this page and is no way into another one.
    const etag = (await visit(LIMITED, PATH)).headers.get('etag')!;
    const headers = { 'if-none-match': etag };
    expect((await visit(LIMITED, PATH, { headers })).status).toBe(304);
    expect((await visit(LIMITED, '/elm-park', { headers })).status).toBe(403);
  });

  it('shows a new version after an edit, also from outside', async () => {
    await write();
    await visit(LIMITED, PATH);
    const visitor = await signedIn('trusted');
    const { bindings } = watched();
    const page = await visit(LIMITED, '/edit/privacy', { visitor, bindings });
    const base = /name="base_revision_id" value="([^"]*)"/.exec(await page.text())?.[1] ?? '';
    const form = {
      title: 'Privacy',
      type: 'topic',
      body: 'We keep less now.',
      base_revision_id: base,
      action: 'publish',
    };
    expect((await visit(LIMITED, '/edit/privacy', { visitor, form })).status).toBe(303);
    expect(await (await visit(LIMITED, PATH)).text()).toContain('We keep less now.');
  });

  it('shows nothing of the pages that link to it, and none of the questions about it', async () => {
    await write();
    await publish('hidden-pond', 'See [[privacy]].', config);
    await askedAbout('privacy', config);
    const html = await (await visit(LIMITED, PATH)).text();
    expect(html).toContain(TEXT);
    expect(html).not.toMatch(/hidden-pond|Pages that link here|Who planted it|Open questions/);
    // Another page still has both.
    await publish('elm-park', 'A park.', config);
    await publish('pond', 'See [[elm-park]].', config);
    await askedAbout('elm-park', config);
    const other = await (await visit(LIMITED, '/elm-park', { from: INSIDE })).text();
    expect(other).toContain('Pages that link here');
    expect(other).toContain('Who planted it');
  });

  it('does not open its own photos', async () => {
    const photo = await uploaded(await signedIn('trusted', { id: 'u-photographer' }));
    await write(`${TEXT}\n\n![A house](/media/${photo.id})`);
    const html = await (await visit(LIMITED, PATH)).text();
    const files = [...new Set(html.match(/\/media\/[\w.-]+/g) ?? [])];
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect((await visit(LIMITED, file)).status, file).toBe(403);
  });

  it('needs no other answer of the Worker for its style and its scripts', async () => {
    await write();
    const html = await (await visit(LIMITED, PATH)).text();
    const loaded = [
      ...html.matchAll(/<(?:link rel="(?:stylesheet|icon|apple-touch-icon)"|script|img)[^>]*>/g),
    ].flatMap(([tag]) => /(?:href|src)="([^"]+)"/.exec(tag)?.[1] ?? []);
    expect(loaded.length).toBeGreaterThan(0);
    for (const file of loaded) expect(file).toMatch(/^\/(?:assets\/|favicon\.ico$)/);
  });

  it('that nobody has written answers 404 from outside, and opens nothing else', async () => {
    const { bindings, touched } = watched();
    const response = await visit(LIMITED, PATH, { bindings });
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(touched.filter((name) => name.startsWith('DB.'))).toEqual([]);
    expect((await visit(LIMITED, '/edit/privacy')).status).toBe(403);
    expect((await visit(LIMITED, '/no-such-page')).status).toBe(403);
  });

  it('is on the page that refuses a reader, and on the sign-in form outside', async () => {
    const link = `<a href="${PATH}">Privacy Policy</a>`;
    const refused = await (await visit(LIMITED, '/elm-park')).text();
    const main = refused.slice(refused.indexOf('<main'), refused.indexOf('</main>'));
    expect(main).toContain(link);
    const signIn = await visit(LIMITED, '/login');
    expect(signIn.status).toBe(200);
    expect(await signIn.text()).toContain(`href="${PATH}" target="_blank"`);
    expect(await (await visit(READ, '/elm-park')).text()).not.toContain(PATH);
  });

  it('tells search engines the same as every other page', async () => {
    await write();
    const robots = async (geoGate: GeoGateConfig, agent: string) =>
      (await visit(withPage(geoGate), PATH, { headers: { 'user-agent': agent } })).headers.get(
        'x-robots-tag',
      );
    const read = { countries: ['US'] };
    expect(await robots({ read }, 'Googlebot')).toBeNull();
    expect(await robots({ read, searchEngines: ['google'] }, 'Googlebot')).toBeNull();
    expect(await robots({ read, searchEngines: ['google'] }, 'Bingbot')).toBe('noindex');
    expect(await robots({ read, searchEngines: [] }, 'Googlebot')).toBe('noindex');
  });

  it('keeps the words for other crawlers out of the copy at the edge', async () => {
    await write();
    const handler = withPage({ read: { countries: ['US'] }, searchEngines: ['google'] });
    const as = (agent: string, more: { method?: string; etag?: string } = {}) =>
      visit(handler, PATH, {
        headers: { 'user-agent': agent, ...(more.etag && { 'if-none-match': more.etag }) },
        ...(more.method && { method: more.method }),
      });
    const other = await as('Bingbot');
    expect(other.headers.get('x-robots-tag')).toBe('noindex');
    const named = await as('Googlebot');
    expect(named.headers.has('x-robots-tag')).toBe(false);
    for (const { headers } of [other, named]) expect(headers.get('vary')).toBe('User-Agent');
    const etag = named.headers.get('etag')!;
    const head = await as('Googlebot', { method: 'HEAD', etag });
    expect([head.status, await head.text()]).toEqual([304, '']);
  });

  it('changes nothing without a limit on reading', async () => {
    await write();
    const handler = createWorker(config);
    const response = await visit(handler, PATH);
    expect(response.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
    expect((await visit(handler, `${PATH}/`)).status).toBe(301);
  });
});

describe('both limits', () => {
  const BOTH = site({ read: { countries: ['US'] }, edit: { regions: ['US-XX'] } });

  it('work on their own', async () => {
    await publish('elm');
    const visitor = await signedIn('new');
    const form = { title: 'Elm', type: 'topic', body: 'Text', action: 'publish' };
    const status = async (from: string, who: Visitor | null) => [
      (await visit(BOTH, '/elm', { from, visitor: who })).status,
      (await visit(BOTH, '/edit/oak', { from, visitor: who, form })).status,
    ];
    expect(await status('US-ZZ', visitor)).toEqual([200, 403]);
    expect(await status('CA-ON', visitor)).toEqual([200, 403]);
    expect(await status('CA-ON', null)).toEqual([403, 403]);
    expect(await status('US-ZZ', null)).toEqual([200, 401]);
    expect(await status('US-XX', visitor)).toEqual([200, 200]);
  });
});

describe('a location for local development', () => {
  const cookie = 'local-location=CA-ON';
  const local = 'http://localhost:8787';
  const dev = { ...env, LOCAL_DEV: 'true' };

  it('comes from a cookie, and without one everyone is inside', async () => {
    const at = (headers: Record<string, string>) =>
      visit(READ, '/login-help', { origin: local, bindings: dev, headers, from: OUTSIDE });
    expect((await at({ cookie })).status).toBe(403);
    expect((await at({ cookie: 'local-location=US' })).status).toBe(404);
    expect((await at({})).status).toBe(404);
  });

  it.each([
    ['on a public host, with LOCAL_DEV set by mistake', ORIGIN, dev],
    ['on a local host without LOCAL_DEV', local, env],
  ])('counts for nothing %s', async (_name, origin, bindings) => {
    const at = async (from: string, code: string) =>
      (
        await visit(READ, '/login-help', {
          origin,
          bindings,
          from,
          headers: { cookie: `local-location=${code}` },
        })
      ).status;
    expect(await at(OUTSIDE, 'US')).toBe(403);
    expect(await at(INSIDE, 'CA')).toBe(404);
  });
});
