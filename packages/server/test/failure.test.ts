import { env } from 'cloudflare:workers';
import { testConfig } from '@local-gazetteer/core/testing';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerFailure } from '../src/failure.js';
import {
  D1HiddenVersions,
  D1VocabularyRepository,
  answerQuestion,
  askQuestion,
  createWorker,
  submitRevision,
} from '../src/index.js';
import type { AppEnv } from '../src/session.js';
import { Authenticator } from './authenticator.js';
import { ORIGIN, makeDeps, revision, source } from './helpers.js';
import type { Visitor } from './http.js';
import { call, signedIn } from './http.js';
import { uploaded } from './photo-helpers.js';
import worker from './worker.js';

// What a person gets when the database or the storage does not answer.

const down = () => {
  throw new Error('D1_ERROR: no answer');
};
const NO_DATABASE = { ...env, DB: { prepare: down, batch: down } as unknown as D1Database };
/** The session can be read, and nothing after it. */
const ONLY_SESSIONS = {
  ...env,
  DB: {
    prepare: (sql: string) => (/SELECT[^]*FROM sessions/.test(sql) ? env.DB.prepare(sql) : down()),
    batch: down,
  } as unknown as D1Database,
};

/** A database that stops answering once it has made this change. */
function downAfter(change: RegExp): typeof env {
  let armed = false;
  let isDown = false;
  const prepare = (sql: string) => {
    if (isDown) down();
    armed ||= change.test(sql);
    return env.DB.prepare(sql);
  };
  const batch = async (statements: D1PreparedStatement[]) => {
    if (isDown) down();
    const results = await env.DB.batch(statements);
    isDown = armed;
    return results;
  };
  return { ...env, DB: { prepare, batch } as unknown as D1Database };
}

/** Everything that a form can change, to see if sending it twice does more than sending it once. */
async function everything(): Promise<string> {
  const tables = [
    'revisions',
    'pages',
    'vocabulary',
    'users',
    'added_accounts',
    'audit_log',
    'protected_pages',
    'photos',
    'photo_corrections',
    'questions',
    'question_edits',
    'question_answers',
    'reports',
    'external_links',
    'render_queue',
  ];
  const rows = await env.DB.batch(tables.map((t) => env.DB.prepare(`SELECT * FROM ${t}`)));
  return JSON.stringify(rows.map(({ results }) => results));
}

async function versionOf({ id }: Visitor): Promise<string> {
  const row = env.DB.prepare('SELECT version FROM users WHERE id = ?').bind(id);
  return String(await row.first('version'));
}

/** The hidden fields of the form that sends everything again, as a browser reads them. */
function hiddenFields(html: string): [string, string][] {
  const form = /<form class="form" method="post".*?<\/form>/s.exec(html)?.[0] ?? '';
  const decode = (text = '') =>
    text
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&');
  return [...form.matchAll(/<input type="hidden" name="([^"]*)" value="([^"]*)">/g)].map(
    ([, name, value]) => [decode(name), decode(value)],
  );
}

const PAGE = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

/** The site with a mail provider, which one of the forms needs. */
const WITH_MAIL = createWorker(testConfig, { mailer: () => ({ send: async () => {} }) });

/** A request as a browser sends it for a page. A form can hold a name more than once. */
function open(
  path: string,
  visitor: Visitor | null,
  form?: [string, string][],
  { bindings = NO_DATABASE, accept = PAGE, origin = ORIGIN, handler = worker } = {},
) {
  const headers = new Headers({ accept, origin });
  if (visitor) headers.set('cookie', visitor.cookie);
  const body = form && new URLSearchParams(form);
  return call(
    new Request(`${ORIGIN}${path}`, { headers, ...(body ? { method: 'POST', body } : {}) }),
    bindings,
    handler,
  );
}

const edit = (visitor: Visitor): [string, string][] => [
  ['csrf', visitor.csrf],
  ['base_revision_id', 'rev-park-1'],
  ['waiting_revision_id', 'rev-waits'],
  ['title', 'Elm Park'],
  ['type', 'place'],
  ['place_type', 'park'],
  ['other_place_type_1', 'restaurant'],
  ['area', 'old-town'],
  ['lat', '40'],
  ['lng', '-100'],
  ['tags', 'dogs'],
  ['summary', 'A <green> place.'],
  ['body', 'Words I do not want to lose.</textarea><script>'],
  ['edit_summary', 'More words'],
  [`answers_${'a'.repeat(32)}`, '1'],
  ['action', 'publish'],
];

async function expectErrorPage(response: Response, status: number): Promise<string> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toMatch(/^text\/html/);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('content-security-policy')).toContain(`script-src ${ORIGIN}/assets/`);
  expect(response.headers.get('set-cookie')).toBeNull();
  const html = await response.text();
  expect(html).not.toContain('D1_ERROR');
  return html;
}

describe('a database that does not answer', () => {
  it.each([
    '/account',
    '/account/passkey-offer?next=%2Fedit',
    '/edit',
    '/edit/elm-park',
    '/admin/review',
    '/admin/accounts',
    '/login',
  ])('gives a person at %s a page that says what to do', async (path) => {
    // Only a visitor with a session cookie needs the database here.
    const response = await open(path, await signedIn('admin'));
    const html = await expectErrorPage(response, 503);
    expect(html).toContain('<h1>This page can’t be shown right now</h1>');
    expect(html).toContain('load the page again');
    expect(log).toHaveBeenCalled();
  });

  it('keeps the title of a new page, also when only the search for the page fails', async () => {
    const visitor = await signedIn();
    const path = `/edit?title=${encodeURIComponent('Elm <Park>')}`;
    for (const [bindings, status] of [
      [NO_DATABASE, 503],
      [ONLY_SESSIONS, 500],
    ] as const) {
      const html = await expectErrorPage(
        await open(path, visitor, undefined, { bindings }),
        status,
      );
      expect(html).toContain('<h1>Add a page</h1>');
      expect(html).toContain('Your title is still here. Wait a minute, then press Continue again.');
      expect(html).toContain('value="Elm &lt;Park&gt;"');
      expect(html).not.toContain('aria-invalid');
    }
    expect(log.mock.calls.flat().map(String).join(' ')).not.toContain('Elm');
  });

  it('never counts a visitor as signed in, and shows nothing for one', async () => {
    const visitor = await signedIn('admin', { name: 'Dot the admin' });
    for (const path of ['/account', '/admin/accounts', '/admin/vocabulary']) {
      const html = await (await open(path, visitor)).text();
      expect(html).not.toContain('Dot the admin');
      expect(html).not.toContain(visitor.csrf);
      expect(html).not.toContain('Sign out');
    }
  });

  it('shows the editor again with the text of the author, ready to publish', async () => {
    const seeded = await submitRevision(
      makeDeps({ newId: () => 'rev-park-1' }),
      revision('elm-park', source({ title: 'Elm Park', type: 'place' }, 'Green.')),
    );
    expect(seeded.ok).toBe(true);
    const visitor = await signedIn();
    const html = await expectErrorPage(await open('/edit/elm-park', visitor, edit(visitor)), 503);
    expect(html).toContain('<h1>Edit “Elm Park”</h1>');
    expect(html).toContain('nothing was published. Your text is still here.');
    // Nobody could read the published page, so the form does not say what it would lose.
    expect(html).not.toContain('f-type-note');
    expect(html).toContain('Words I do not want to lose.&lt;/textarea&gt;&lt;script&gt;');
    expect(html).toContain('A &lt;green&gt; place.');
    expect(html).toContain('value="More words"');
    expect(html).toContain(`name="answers_${'a'.repeat(32)}" value="1"`);
    expect(html).toContain('<option value="park" selected>Park</option>');
    expect(html).toContain('<option value="restaurant" selected>Restaurant</option>');
    expect(html).toContain('<option value="old-town" selected>Old Town</option>');
    // The database would know, so the page must not say that something is new or not in use.
    expect(html).not.toMatch(/not in use|is new\./);
    expect(html).toContain(' data-unsaved');
    // With this token, the next press publishes, without another round.
    expect(html).toContain(`name="csrf" value="${visitor.csrf}"`);
    expect(html).toContain('name="base_revision_id" value="rev-park-1"');
    expect(html).toContain('name="waiting_revision_id" value="rev-waits"');
    const again = await open('/edit/elm-park', visitor, edit(visitor), { bindings: env });
    expect(again.status).toBe(303);
  });

  it('keeps the main photo, also on a site that takes no photos any more', async () => {
    const visitor = await signedIn();
    const photo = `/media/${'a1'.repeat(16)}`;
    const send = async (name: string, value: string) => {
      const bindings = { ...NO_DATABASE, IMAGES: undefined };
      const form: [string, string][] = [...edit(visitor), [name, value]];
      return expectErrorPage(await open('/edit/elm-park', visitor, form, { bindings }), 503);
    };
    expect(await send('main_photo', photo)).toContain(`value="${photo}" checked`);
    expect(await send('main_photo_address', 'the mill')).toMatch(
      /name="main_photo_address"[^>]* value="the mill"/,
    );
  });

  it('shows the editor of a new page and of a description again', async () => {
    const visitor = await signedIn();
    const fresh = edit(visitor).filter(([name]) => name !== 'base_revision_id');
    const created = await open('/edit/elm-park', visitor, fresh);
    expect(await expectErrorPage(created, 503)).toContain('<h1>Create “Elm Park”</h1>');

    const about = [
      ['title', 'Old Town'],
      ['base_revision_id', 'rev-1'],
      ['body', 'The oldest part.'],
    ] as [string, string][];
    const html = await expectErrorPage(await open('/edit/areas/old-town', visitor, about), 503);
    expect(html).toContain('This page describes Old Town');
    expect(html).toContain('The oldest part.');
    expect(html).not.toContain('name="place_type"');
  });

  it('keeps what any other form sent, and a button sends it again', async () => {
    const visitor = await signedIn('admin');
    const form: [string, string][] = [
      ['csrf', visitor.csrf],
      ['slug', 'park'],
      ['slug', 'bar'],
      ['reason', 'Line one\nand "two"'],
    ];
    const html = await expectErrorPage(
      await open('/admin/vocabulary/defaults', visitor, form),
      503,
    );
    expect(html).toContain('nothing has changed');
    expect(html).toContain('<form class="form" method="post" action="/admin/vocabulary/defaults">');
    expect(html).toContain('<input type="hidden" name="slug" value="park">');
    expect(html).toContain('<input type="hidden" name="slug" value="bar">');
    expect(html).toMatch(/name="reason" value="Line one\r?\nand &quot;two&quot;"/);
    expect(html).toContain('>Send the form again</button>');
  });

  it('gives back exactly what a form sent, so that sending it again does the same', async () => {
    const visitor = await signedIn('admin');
    const sam = await signedIn('trusted', { id: 'u-sam' });
    const reason = `Said "yes" & 'no'\r\n<b>then</b> &amp; more`;
    const role: [string, string][] = [
      ['csrf', visitor.csrf],
      ['version', await versionOf(sam)],
      ['trust_level', 'moderator'],
      ['reason', reason],
    ];
    const path = `/admin/accounts/${sam.id}/role`;
    const kept = hiddenFields(await (await open(path, visitor, role)).text());
    expect(kept).toEqual(role);
    expect((await open(path, visitor, kept, { bindings: env })).status).toBe(303);
    const log = await env.DB.prepare('SELECT detail FROM audit_log').first<{ detail: string }>();
    expect(JSON.parse(log!.detail)).toEqual({
      trustLevel: ['trusted', 'moderator'],
      reason: reason.replace('\r\n', '\n'),
    });

    const defaults: [string, string][] = [
      ['csrf', visitor.csrf],
      ['slug', 'bar'],
      ['slug', 'library'],
      ['slug', 'civic-and-community'],
    ];
    const again = hiddenFields(
      await (await open('/admin/vocabulary/defaults', visitor, defaults)).text(),
    );
    expect(again).toEqual(defaults);
    const added = await open('/admin/vocabulary/defaults', visitor, again, { bindings: env });
    expect(added.status).toBe(303);
    const { placeTypes } = await new D1VocabularyRepository(env.DB).load();
    expect(placeTypes.map((t) => t.slug)).toEqual(expect.arrayContaining(['bar', 'library']));
  });

  it('keeps no field of a form that can do harm when it is sent again', async () => {
    const visitor = await signedIn('admin');
    const forms: [string, [string, string], RegExp][] = [
      ['/login/verify', ['token', 'secret-token'], /ask for a new link/],
      ['/login', ['email', 'sam@anytown.example'], /ask for a link again/],
      ['/logout', ['next', 'some-value'], /still be signed in/],
      ['/admin/accounts', ['q', 'sam@anytown.example'], /search again/],
      ['/admin/vocabulary/move', ['move', 'down areas/old-town'], /Go back/],
      ['/admin/vocabulary/render', ['list', 'some-value'], /Go back/],
      ['/account/passkeys/p1/name', ['name', 'Phone of Sam'], /Go back/],
      ['/account/passkeys/p1/remove', ['any', 'some-value'], /Go back/],
      ['/account/sign-out-others', ['any', 'some-value'], /may still be signed in/],
      ['/account/passkey-offer', ['next', '/edit/elm-park'], /Nothing has changed\. Go back/],
    ];
    for (const [path, [name, value], advice] of forms) {
      const form: [string, string][] = [
        ['csrf', visitor.csrf],
        [name, value],
      ];
      for (const [bindings, status] of [
        [NO_DATABASE, 503],
        [ONLY_SESSIONS, 500],
      ] as const) {
        // These catch their own failures after the session.
        if (['/login', '/account/passkey-offer'].includes(path) && status === 500) continue;
        const html = await expectErrorPage(await open(path, visitor, form, { bindings }), status);
        expect(html, path).not.toContain(value);
        expect(html, path).not.toContain(visitor.csrf);
        expect(html, path).not.toContain('method="post"');
        expect(html, path).toMatch(advice);
        if (path === '/admin/accounts') expect(html).not.toMatch(/saved|changed/);
      }
    }
  });

  it('does not move an entry twice after a failure behind the change', async () => {
    const visitor = await signedIn('admin');
    const form: [string, string][] = [
      ['csrf', visitor.csrf],
      ['move', 'down areas/old-town'],
    ];
    const bindings = downAfter(/INSERT INTO audit_log/);
    const path = '/admin/vocabulary/move';
    const html = await expectErrorPage(await open(path, visitor, form, { bindings }), 500);
    const { areas } = await new D1VocabularyRepository(env.DB).load();
    expect(areas.map((a) => a.slug)).toEqual(['riverside', 'old-town']);
    expect(html).toContain('may be saved');
    expect(html).not.toContain('Send the form again');
  });

  it('offers to send only forms that change nothing the second time', async () => {
    const visitor = await signedIn('admin');
    const sam = await signedIn('trusted', { id: 'u-sam' });
    const deps = makeDeps({ newId: () => crypto.randomUUID() });
    const newcomer = {
      id: sam.id,
      trustLevel: 'new',
      publishedEditCount: 0,
      status: 'active',
    } as const;
    const publish = async (slug: string, body: string, waits = false) => {
      const text = source({ title: slug, type: 'topic' }, body);
      const result = await submitRevision(
        deps,
        revision(slug, text, waits ? { author: newcomer } : {}),
      );
      if (!result.ok) throw new Error(result.errors.join());
      return result.revisionId;
    };
    const photo = await uploaded(visitor);
    const own = await uploaded(visitor);
    // Each of these has a correction by a new account that waits.
    const newbie = await signedIn('new');
    const corrected = await Promise.all(
      [newbie, newbie, visitor].map(async (uploader) => {
        const about = await uploaded(uploader);
        await env.DB.batch([
          env.DB.prepare(
            "UPDATE photos SET status = 'published', published_at = 'a' WHERE id = ? AND status = 'waiting'",
          ).bind(about.id),
          env.DB.prepare(
            'INSERT INTO photo_corrections VALUES (?1, ?1, \'{"caption":"x"}\', \'a\')',
          ).bind(about.id),
        ]);
        return about.id;
      }),
    );
    const [toApprove, toReject, toWithdraw] = corrected;
    const first = await publish('oak', 'One.');
    const ask = async (text: string) => {
      const details = { text, type: 'missing', section: null } as const;
      const author = { ...newcomer, id: visitor.id, trustLevel: 'admin' } as const;
      const asked = await askQuestion(deps, 'oak', details, author);
      if (asked.status !== 'stored') throw new Error(asked.status);
      return asked.id;
    };
    const [question, ownQuestion] = [await ask('Who?'), await ask('When?')];
    const answer = async (text: string) => {
      const about = { id: question, pageSlug: 'oak' };
      const author = { ...newcomer, id: visitor.id, trustLevel: 'admin' } as const;
      const answered = await answerQuestion(deps, about, text, author);
      if (answered.status !== 'stored') throw new Error(answered.status);
      return answered.id;
    };
    const [reply, ownReply] = [await answer('Ann'), await answer('Bob')];
    const second = await publish('oak', 'Two.');
    const elm = await publish('elm', 'One.');
    const state = async (slug: string) =>
      (await new D1HiddenVersions(env.DB).versionsOf(slug)).token;
    const approved = await publish('ash', 'One.', true);
    const rejected = await publish('fir', 'One.', true);
    await env.DB.prepare(
      `INSERT INTO vocabulary (kind, slug, name, terms, position, status, created_at, updated_at)
       VALUES ('tag', 'cats', 'cats', '[]', 9, 'proposed', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO external_links (id, address, host, failures, problem, failing_since, checked_at)
       VALUES ('link-1', 'https://gone.example/', 'gone.example', 3, 'not-found', 1, 2)`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO reports (id, kind, target, reason, text, created_at)
       VALUES ('report-1', 'page', 'oak', 'wrong', 'It closed.', 'a')`,
    ).run();
    const vocabulary = new D1VocabularyRepository(env.DB);
    const version = async (kind: 'area' | 'place-type', slug: string) =>
      (await vocabulary.version({ kind, slug })) ?? '';

    type Fields = Record<string, string>;
    const forms: [string, Fields | (() => Promise<Fields>)][] = [
      [
        '/edit/elm',
        { base_revision_id: elm, title: 'elm', type: 'topic', body: 'New', action: 'publish' },
      ],
      ['/edit/yew', { title: 'yew', type: 'topic', body: 'New', action: 'publish' }],
      [`/edit/oak/revisions/${first}/restore`, { base_revision_id: second }],
      [`/admin/review/${approved}`, { action: 'approve' }],
      [`/admin/review/${rejected}`, { action: 'reject' }],
      ['/admin/accounts/new', { email: 'rosa@anytown.example', trust_level: 'trusted' }],
      [
        `/admin/accounts/${sam.id}/role`,
        async () => ({ version: await versionOf(sam), trust_level: 'moderator', reason: 'a' }),
      ],
      [
        `/admin/accounts/${sam.id}/status`,
        async () => ({ version: await versionOf(sam), status: 'suspended', reason: 'a' }),
      ],
      [`/admin/photos/${photo.id}`, { version: '1', action: 'hide', reason: 'a' }],
      [
        `/account/photos/${own.id}/correct`,
        { version: '1', description: 'New words', caption: '', maker: 'own' },
      ],
      [`/account/photos/${own.id}/delete`, { version: '2' }],
      [
        `/admin/photos/${toApprove}/correction`,
        { version: '1', correction: String(toApprove), action: 'approve' },
      ],
      [
        `/admin/photos/${toReject}/correction`,
        { version: '1', correction: String(toReject), action: 'reject', reason: 'a' },
      ],
      [`/account/photos/${toWithdraw}/withdraw`, { correction: String(toWithdraw) }],
      ['/account/questions/new', { page: 'oak', text: 'Why?', type: 'missing', section: '' }],
      ['/account/answers/new', { question, text: 'Ann and Bob' }],
      [`/admin/answers/${reply}`, { version: '1', action: 'hide', reason: 'a' }],
      [`/account/answers/${ownReply}/withdraw`, {}],
      [`/admin/questions/${question}`, { version: '1', action: 'hide', reason: 'a' }],
      [`/account/questions/${ownQuestion}/withdraw`, {}],
      ['/admin/protected/elm', { version: '', needs_approval: 'true', reason: 'a' }],
      [
        `/admin/versions/${first}`,
        async () => ({ action: 'hide', state: await state('oak'), version: first, reason: 'a' }),
      ],
      ['/admin/links', { works: 'link-1' }],
      ['/report', { page: 'oak', reason: 'spam', text: 'An ad.' }],
      ['/admin/reports', { report: 'report-1', action: 'fixed' }],
      ['/admin/reports', { report: 'report-1', action: 'reopen' }],
      ['/account/name', { display_name: 'Another Name' }],
      ['/admin/update-pages', { run: '' }],
      ['/admin/vocabulary/tags', { decide: 'approve cats' }],
      ['/admin/vocabulary/new/area', { name: 'North Side' }],
      ['/admin/vocabulary/defaults', { slug: 'bar' }],
      [
        '/admin/vocabulary/areas/old-town',
        { version: await version('area', 'old-town'), name: 'Older Town' },
      ],
      [
        '/admin/vocabulary/types/park/retire',
        { version: await version('place-type', 'park'), replacement: 'none!' },
      ],
    ];
    for (const [path, fields] of forms) {
      const all = typeof fields === 'function' ? await fields() : fields;
      const form = Object.entries({ csrf: visitor.csrf, ...all });
      const failed = await expectErrorPage(await open(path, visitor, form), 503);
      if (!/^\/edit\/\w+$/.test(path)) expect(failed, path).toContain('Send the form again');

      const before = await everything();
      // The error page tells someone who is signed out that nothing has changed.
      const working = { bindings: env, handler: WITH_MAIL };
      await open(path, null, form, working);
      expect(await everything(), path).toBe(before);
      const sent = await open(path, visitor, form, working);
      // Hiding a version answers with a page of its own.
      expect(sent.status, path).toBe(path.startsWith('/admin/versions/') ? 200 : 303);
      const once = await everything();
      expect(once, path).not.toBe(before);
      await open(path, visitor, form, working);
      expect(await everything(), path).toBe(once);
    }
  });

  it('gives a route that nobody thought about a page without the fields', async () => {
    const app = new Hono<AppEnv>();
    app.post('/admin/new-route', () => down());
    app.onError((error, c) => answerFailure(c, testConfig, error));
    const request = new Request(`${ORIGIN}/admin/new-route`, {
      method: 'POST',
      headers: { accept: PAGE, origin: ORIGIN },
      body: new URLSearchParams({ note: 'some-value' }),
    });
    const response = await app.fetch(request, env);
    expect(response.status).toBe(500);
    const html = await response.text();
    expect(html).toContain('may be saved');
    expect(html).not.toContain('some-value');
  });

  it('checks again where a form came from before it gives anything back', async () => {
    // Without the check that the app makes before these routes.
    const app = new Hono<AppEnv>();
    app.post('/edit/:slug{[a-z-]+}', () => down());
    app.post('/admin/review/:id', () => down());
    app.onError((error, c) => answerFailure(c, testConfig, error));
    for (const path of ['/edit/elm-park', '/admin/review/rev-1']) {
      const request = new Request(`${ORIGIN}${path}`, {
        method: 'POST',
        headers: { accept: PAGE, origin: 'https://evil.example' },
        body: new URLSearchParams({ body: 'some-value', action: 'approve' }),
      });
      const html = await (await app.fetch(request, env)).text();
      expect(html).not.toContain('some-value');
      expect(html).not.toContain('method="post"');
    }
  });

  it('says that nothing was published if a preview fails', async () => {
    const visitor = await signedIn();
    const form = edit(visitor).map(([name, value]): [string, string] =>
      name === 'action' ? [name, 'preview'] : [name, value],
    );
    for (const [bindings, status] of [
      [NO_DATABASE, 503],
      [ONLY_SESSIONS, 500],
    ] as const) {
      const response = await open('/edit/elm-park', visitor, form, { bindings });
      const html = await expectErrorPage(response, status);
      expect(html).toContain('the preview failed. Nothing was published.');
      expect(html).toContain('press Preview again');
      expect(html).not.toMatch(/may not have been published|press Publish again/);
      expect(html).toContain('Words I do not want to lose.');
    }
  });

  it('knows that a signed-out person published nothing', async () => {
    const form: [string, string][] = [
      ['csrf', 'old-token'],
      ['title', 'Elm Park'],
      ['body', 'Words I do not want to lose.'],
      ['action', 'publish'],
    ];
    const html = await expectErrorPage(await open('/edit/elm-park', null, form), 500);
    expect(html).toContain('nothing was published');
    expect(html).not.toContain('may not have been published');
    expect(html).toContain('Words I do not want to lose.');
  });

  it('still shows the pages for readers, also to someone who is signed in', async () => {
    const seeded = await submitRevision(
      makeDeps(),
      revision('elm-park', source({ title: 'Elm Park', type: 'place' }, 'Green.')),
    );
    expect(seeded.ok).toBe(true);
    const visitor = await signedIn();
    // The first request fills the cache, and the second one comes from it.
    for (const reader of [visitor, visitor, null]) {
      const response = await open('/elm-park', reader);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('Green.');
    }
    expect(log).not.toHaveBeenCalled();
  });

  it('answers HEAD like GET, without the page', async () => {
    const visitor = await signedIn();
    const headers = { accept: PAGE, cookie: visitor.cookie };
    const response = await call(
      new Request(`${ORIGIN}/account`, { method: 'HEAD', headers }),
      NO_DATABASE,
    );
    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toMatch(/^text\/html/);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toBe('');
  });

  it('does not say that nothing happened if the failure came later', async () => {
    const visitor = await signedIn();
    const later = { bindings: ONLY_SESSIONS };
    const html = await expectErrorPage(
      await open('/edit/elm-park', visitor, edit(visitor), later),
      500,
    );
    expect(html).toContain('may not have been published');
    expect(html).toContain('Words I do not want to lose.');
    const restore = '/edit/elm-park/revisions/rev-1/restore';
    const other = await open(restore, visitor, [['csrf', visitor.csrf]], later);
    expect(await expectErrorPage(other, 500)).toContain('may not be saved');
    expect(
      await expectErrorPage(await open('/edit/elm-park', visitor, undefined, later), 500),
    ).toContain('This page can’t be shown right now');
  });

  it('says how to get the text back if the form cannot be read', async () => {
    const visitor = await signedIn();
    const response = await call(
      new Request(`${ORIGIN}/edit/elm-park`, {
        method: 'POST',
        headers: {
          accept: PAGE,
          origin: ORIGIN,
          cookie: visitor.cookie,
          'content-type': 'multipart/form-data; boundary=x',
        },
        body: 'no form at all',
      }),
      NO_DATABASE,
    );
    expect(await expectErrorPage(response, 503)).toContain('Go back to the form');
  });

  it('refuses a form from another site before it reads anything', async () => {
    const visitor = await signedIn();
    const response = await open('/edit/elm-park', visitor, edit(visitor), {
      origin: 'https://evil.example',
    });
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain('Words');
  });

  it('answers the API and scripts with JSON', async () => {
    const visitor = await signedIn();
    for (const [path, accept] of [
      ['/api/pages/elm-park', PAGE],
      ['/api/pages/elm-park', 'application/json'],
      ['/account', '*/*'],
    ] as const) {
      const response = await open(path, visitor, undefined, { accept });
      expect(response.status).toBe(503);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({ error: 'unavailable' });
    }
    const later = await open('/api/pages/elm-park', visitor, undefined, {
      bindings: ONLY_SESSIONS,
    });
    expect(later.status).toBe(500);
    expect(await later.json()).toEqual({ error: 'internal_error' });
  });

  it('gives back no answer of a device, and never offers to send it again', async () => {
    const visitor = await signedIn();
    const device = await Authenticator.create();
    const challenge = 'c'.repeat(43);
    const added = await device.add({ challenge, rp: { id: 'anytown.example' }, user: { id: 'h' } });
    const signIn = await device.signIn({ challenge, rpId: 'anytown.example' });
    // With the cookie of the browser that asked for the challenge.
    const asked = { ...visitor, cookie: `${visitor.cookie}; __Host-passkey=${'t'.repeat(43)}` };
    for (const [path, credential, advice] of [
      ['/login/passkey', signIn, /not signed in with your passkey/],
      ['/account/passkeys', added, /look at the list.* before you add one again/],
    ] as const)
      for (const [bindings, status] of [
        [NO_DATABASE, 503],
        [ONLY_SESSIONS, 500],
      ] as const) {
        const form: [string, string][] = [
          ['csrf', visitor.csrf],
          ['credential', credential],
          ['name', 'Phone of Sam'],
        ];
        const html = await expectErrorPage(await open(path, asked, form, { bindings }), status);
        expect(html, path).toMatch(advice);
        expect(html, path).not.toContain('method="post"');
        for (const secret of [challenge, device.credentialId, 'credential', 'Phone of Sam'])
          expect(html, path).not.toContain(secret);
      }
  });

  it('gives the passkey script no challenge that is not stored', async () => {
    const visitor = await signedIn();
    const form: [string, string][] = [['csrf', visitor.csrf]];
    for (const [path, who, bindings] of [
      ['/login/passkey/options', null, NO_DATABASE],
      ['/login/passkey/options', visitor, NO_DATABASE],
      ['/account/passkeys/options', visitor, NO_DATABASE],
      ['/account/passkeys/options', visitor, ONLY_SESSIONS],
    ] as const) {
      const response = await open(path, who, form, { bindings, accept: '*/*' });
      expect(response.status, path).toBeGreaterThanOrEqual(500);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.text()).not.toContain('challenge');
    }
  });

  it('still answers if the error page fails too', async () => {
    const assets = {
      get fetch(): never {
        throw new Error('no assets');
      },
    };
    const bindings = { ...NO_DATABASE, ASSETS: assets as unknown as Fetcher };
    const response = await open('/account', await signedIn(), undefined, { bindings });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'unavailable' });
  });
});
